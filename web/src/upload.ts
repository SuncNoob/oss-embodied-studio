import { UPLOAD_PART_MAX, UPLOAD_PART_SIZE, UPLOAD_SIMPLE_MAX } from '../../shared/types';
import { ApiError, api } from './api';
import type { TaskContext } from './jobs';

export interface UploadItem {
  file: File;
  /** 相对路径，含文件名；上传文件夹时保留目录结构 */
  path: string;
}

const FILE_CONCURRENCY = 3;
const PART_CONCURRENCY = 3;
const RETRIES = 2;
const JUNK = /(^|\/)(\.DS_Store|Thumbs\.db|\._[^/]*)$/;

export function isJunk(path: string): boolean {
  return JUNK.test(path);
}

/** 目标前缀规整成 "a/b/" 的形式 */
export function normalizePrefix(input: string): string {
  const trimmed = input.trim().replace(/^\/+/, '').replace(/\/{2,}/g, '/');
  return trimmed && !trimmed.endsWith('/') ? `${trimmed}/` : trimmed;
}

async function pool<T>(items: T[], concurrency: number, worker: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const run = async () => {
    while (next < items.length) await worker(items[next++]!);
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, run));
}

/** 网络抖动或服务端 5xx 时重试；4xx（比如同名文件已存在）直接失败 */
async function withRetry<T>(signal: AbortSignal, action: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await action();
    } catch (err) {
      const retryable = !(err instanceof ApiError) || err.status >= 500;
      if (signal.aborted || !retryable || attempt >= RETRIES) throw err;
      await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
    }
  }
}

async function uploadOne(
  bucket: string,
  key: string,
  file: File,
  overwrite: boolean,
  signal: AbortSignal,
  onBytes: (bytes: number) => void,
): Promise<void> {
  if (file.size <= UPLOAD_SIMPLE_MAX) {
    await withRetry(signal, () => api.upload(bucket, key, file, overwrite, signal));
    onBytes(file.size);
    return;
  }
  const partSize = Math.max(UPLOAD_PART_SIZE, Math.ceil(file.size / 10_000));
  if (partSize > UPLOAD_PART_MAX) throw new Error('文件太大，超过了单文件上限');
  const uploadId = await api.uploadStart(bucket, key, overwrite, signal);
  try {
    const numbers = Array.from({ length: Math.ceil(file.size / partSize) }, (_, i) => i + 1);
    const parts: { number: number; etag: string }[] = [];
    await pool(numbers, PART_CONCURRENCY, async (n) => {
      const chunk = file.slice((n - 1) * partSize, n * partSize);
      const etag = await withRetry(signal, () => api.uploadPart(bucket, key, uploadId, n, chunk, signal));
      parts.push({ number: n, etag });
      onBytes(chunk.size);
    });
    await withRetry(signal, () => api.uploadComplete(bucket, key, uploadId, parts, overwrite, signal));
  } catch (err) {
    // 清掉已经传上去的分片，不然会一直占用存储
    await api.uploadAbort(bucket, key, uploadId).catch(() => undefined);
    throw err;
  }
}

export async function uploadAll(bucket: string, prefix: string, items: UploadItem[], overwrite: boolean, ctx: TaskContext): Promise<void> {
  const totalBytes = items.reduce((n, i) => n + i.file.size, 0);
  let sentBytes = 0;
  let finished = 0;
  const report = () => ctx.progress(finished, totalBytes > 0 ? (sentBytes / totalBytes) * 100 : (finished / items.length) * 100);
  await pool(items, FILE_CONCURRENCY, async (item) => {
    if (ctx.signal.aborted) return;
    const key = prefix + item.path;
    try {
      await uploadOne(bucket, key, item.file, overwrite, ctx.signal, (bytes) => {
        sentBytes += bytes;
        report();
      });
    } catch (err) {
      if (ctx.signal.aborted) return;
      ctx.fail(key, (err as Error).message);
    }
    finished++;
    report();
  });
}

interface FsEntry {
  isFile: boolean;
  isDirectory: boolean;
  fullPath: string;
  file?: (ok: (file: File) => void, fail: (err: unknown) => void) => void;
  createReader?: () => { readEntries: (ok: (entries: FsEntry[]) => void, fail: (err: unknown) => void) => void };
}

async function walk(entry: FsEntry, out: UploadItem[]): Promise<void> {
  if (entry.isFile && entry.file) {
    const file = await new Promise<File>((ok, fail) => entry.file!(ok, fail));
    out.push({ file, path: entry.fullPath.replace(/^\/+/, '') });
  } else if (entry.isDirectory && entry.createReader) {
    const reader = entry.createReader();
    // readEntries 每次只返回一批，要读到空为止
    for (;;) {
      const batch = await new Promise<FsEntry[]>((ok, fail) => reader.readEntries(ok, fail));
      if (batch.length === 0) break;
      for (const child of batch) await walk(child, out);
    }
  }
}

/** 取出拖进来的文件；拖的是文件夹时递归展开并保留相对路径 */
export async function collectDropped(data: DataTransfer): Promise<UploadItem[]> {
  // entry 必须在 drop 事件里同步取出，之后 DataTransfer 就失效了
  const entries = [...data.items]
    .map((item) => (item.kind === 'file' ? ((item as { webkitGetAsEntry?: () => FsEntry | null }).webkitGetAsEntry?.() ?? null) : null))
    .filter((e): e is FsEntry => e !== null);
  const fallback = [...data.files];
  const out: UploadItem[] = [];
  if (entries.length === 0) {
    for (const file of fallback) out.push({ file, path: file.name });
  } else {
    for (const entry of entries) await walk(entry, out);
  }
  return out.filter((i) => !isJunk(i.path));
}

export function fromInput(files: FileList): UploadItem[] {
  return [...files]
    .map((file) => ({ file, path: file.webkitRelativePath || file.name }))
    .filter((i) => !isJunk(i.path));
}
