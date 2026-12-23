import { createWriteStream } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { Readable } from 'node:stream';
import { GENERATED_DIR, normalizeDeliveryPrefix } from '../shared/delivery';
import type { JobState, PullKeyItem, PullPlan, PullPlanFile } from '../shared/types';
import { config } from './config';
import { startJob } from './jobs';
import { AppError, listObjects, openObject } from './oss';

/** 一次最多下载的文件数，与页面上批量操作的上限一致 */
const PULL_LIMIT = 50_000;
/** 同时下载的文件数 */
const PULL_CONCURRENCY = 3;
/** listObjects 单次调用的对象数上限 */
const LIST_PAGE = 5000;

/** Windows 文件名里不允许的字符（控制字符另算） */
const ILLEGAL_CHARS = /[<>:"|?*]/;
/** 会被替换成 _ 的字符：Windows 不允许的字符加控制字符（NUL 在入口单独拒绝） */
const REPLACE_CHARS = /[<>:"|?*\x01-\x1f\x7f]/g;
/** Windows 保留设备名，带扩展名（CON.txt）也算 */
const RESERVED_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i;

/** 依赖注入：测试里换掉 OSS 访问和落盘根目录，不碰真实凭据和网络 */
export interface PullDeps {
  /** 落盘根目录；默认 config.localDownloadRoot */
  root?: string;
  /** 列出前缀下的全部文件（key 含前缀）；默认用 listObjects 分页递归列举 */
  lister?: (bucket: string, prefix: string) => Promise<{ key: string; size: number }[]>;
  /** 打开一个对象的读取流；默认 openObject */
  downloader?: (bucket: string, key: string) => Promise<{ stream: Readable }>;
}

/** 校验用户填写的本地子目录，返回逐段数组；空值表示直接放在根目录 */
function parseSub(sub: string): string[] {
  const value = sub.trim();
  if (!value) return [];
  if (/[\x00-\x1f\x7f]/.test(value)) throw new AppError('子目录里有控制字符', 400, 'InvalidPath');
  if (value.includes('\\')) throw new AppError('子目录请用 / 分隔', 400, 'InvalidPath');
  if (value.startsWith('/') || /^[a-zA-Z]:/.test(value)) throw new AppError('子目录必须是相对路径', 400, 'InvalidPath');
  const parts = value.split('/').filter((p) => p && p !== '.');
  if (parts.some((p) => p === '..')) throw new AppError('子目录里不能用 ..', 400, 'InvalidPath');
  for (const p of parts) {
    if (ILLEGAL_CHARS.test(p)) throw new AppError(`子目录里的 ${p} 含 Windows 不允许的字符 < > : " | ? *`, 400, 'InvalidPath');
    if (RESERVED_NAME.test(p)) throw new AppError(`子目录里的 ${p} 是 Windows 保留名`, 400, 'InvalidPath');
  }
  return parts;
}

/** OSS key 去掉前缀后的相对路径 → 安全的本地路径段：危险形态直接拒绝，其余按 Windows 规则安全化 */
function safeRelSegments(rel: string, key: string): string[] {
  if (rel.includes('\x00')) throw new AppError(`${key}：对象路径里有 NUL 字符`, 400, 'InvalidPath');
  if (rel.startsWith('/') || rel.startsWith('\\') || /^[a-zA-Z]:/.test(rel)) {
    throw new AppError(`${key}：对象路径里有绝对路径 / 盘符片段`, 400, 'InvalidPath');
  }
  const parts = rel.split(/[\\/]/).filter((p) => p && p !== '.');
  if (parts.some((p) => p === '..')) throw new AppError(`${key}：对象路径里有 .. 片段`, 400, 'InvalidPath');
  return parts.map(sanitizeSegment);
}

/** 一段文件名 / 目录名：非法字符换成 _，去掉结尾的点和空格（Windows 会静默丢掉它们，避免撞名），保留名加前缀 */
function sanitizeSegment(seg: string): string {
  let name = seg.replace(REPLACE_CHARS, '_').replace(/[. ]+$/, '');
  if (!name) name = '_';
  if (RESERVED_NAME.test(name)) name = `_${name}`;
  return name;
}

/** path.resolve + 前缀比较：目标必须在根目录之内（目录监狱的最后一道防线） */
function insideRoot(target: string, root: string): boolean {
  return target === root || target.startsWith(root + path.sep);
}

/** 默认列举：listObjects 每次最多 5000 个对象，用 nextToken 翻页拿全前缀下的文件 */
async function defaultLister(bucket: string, prefix: string): Promise<{ key: string; size: number }[]> {
  const files: { key: string; size: number }[] = [];
  let token: string | null = null;
  do {
    const page = await listObjects(bucket, { prefix, recursive: true, limit: LIST_PAGE, ...(token ? { token } : {}) });
    for (const o of page.objects) files.push({ key: o.key, size: o.size });
    if (files.length > PULL_LIMIT) throw new AppError(`目录里的文件超过 ${PULL_LIMIT.toLocaleString()} 个，请分批下载`);
    token = page.nextToken;
  } while (token);
  return files;
}

/** 选中文件模式：直接用前端传入的 key/size 构造待下载列表，不列举整个前缀 */
function selectedFiles(prefix: string, items: PullKeyItem[]): { key: string; size: number }[] {
  if (items.length > PULL_LIMIT) throw new AppError(`一次最多下载 ${PULL_LIMIT.toLocaleString()} 个文件`);
  const seen = new Set<string>();
  const files: { key: string; size: number }[] = [];
  for (const item of items) {
    if (!item || typeof item.key !== 'string' || !item.key.trim()) throw new AppError('选中的文件路径无效', 400, 'InvalidKey');
    if (typeof item.size !== 'number' || !Number.isFinite(item.size) || item.size < 0) {
      throw new AppError(`${item.key}：文件大小无效`, 400, 'InvalidSize');
    }
    const key = item.key;
    if (GENERATED_DIR.test(key)) continue;
    if (prefix && !key.startsWith(prefix)) throw new AppError(`${key}：不在当前目录 ${prefix} 下`, 400, 'InvalidKey');
    if (seen.has(key)) continue;
    seen.add(key);
    files.push({ key, size: item.size });
  }
  return files;
}

/**
 * 「下载到本机」的只读预演：列出前缀下的全部文件（排除 `_download/` 生成的下载页和 zip），
 * 或按传入的 items 只算选中文件；算出每个文件的本地相对路径和总大小，不下载、不改动 OSS。
 */
export async function planLocalPull(
  bucket: string,
  rawPrefix: string,
  sub = '',
  deps: PullDeps = {},
  items?: PullKeyItem[],
): Promise<PullPlan> {
  const root = path.resolve(deps.root ?? config.localDownloadRoot);
  const trimmed = rawPrefix.trim();
  const prefix = trimmed === '' ? '' : normalizeDeliveryPrefix(trimmed);
  if (prefix === null) throw new AppError('OSS 前缀无效：不能以 / 开头，也不能含 . 或 .. 段', 400, 'InvalidPrefix');
  const target = path.resolve(root, ...parseSub(sub));
  if (!insideRoot(target, root)) throw new AppError('目标目录超出了下载根目录', 400, 'InvalidPath');

  const lister = deps.lister ?? defaultLister;
  const listed = items ? selectedFiles(prefix, items) : (await lister(bucket, prefix)).filter((f) => !GENERATED_DIR.test(f.key));
  if (listed.length > PULL_LIMIT) throw new AppError(`目录里的文件超过 ${PULL_LIMIT.toLocaleString()} 个，请分批下载`);

  const files: PullPlanFile[] = [];
  const owner = new Map<string, string>();
  let totalBytes = 0;
  for (const f of listed) {
    if (prefix && !f.key.startsWith(prefix)) continue; // 注入的 lister 可能不精确，统一再筛一次
    const parts = safeRelSegments(f.key.slice(prefix.length), f.key);
    const rel = parts.join('/');
    const other = owner.get(rel);
    if (other !== undefined) throw new AppError(`${other} 和 ${f.key} 会写成同一个本地文件`, 400, 'PathConflict');
    owner.set(rel, f.key);
    files.push({ key: f.key, rel, size: f.size });
    totalBytes += f.size;
  }
  return { root, target, files, totalBytes };
}

/**
 * 把一个对象写进 target：先写 target.part，写完原子改名成正式文件（不会留下一半的正式文件）；
 * 本地已存在且字节大小相同则跳过。失败或取消时清掉自己的 .part 再抛出，不影响其它文件。
 * 返回是否跳过。signal 中止时中断传输流并清理 .part。
 */
async function saveObject(
  target: string,
  file: { key: string; size: number },
  open: () => Promise<{ stream: Readable }>,
  signal?: AbortSignal,
): Promise<boolean> {
  try {
    if ((await stat(target)).size === file.size) return true;
  } catch {
    // 目标还不存在，正常继续下载
  }
  const part = `${target}.part`;
  try {
    await mkdir(path.dirname(part), { recursive: true });
    const { stream } = await open();
    await pipeline(stream, createWriteStream(part), signal ? { signal } : undefined);
    await rename(part, target);
    return false;
  } catch (err) {
    await rm(part, { force: true }).catch(() => {});
    throw err;
  }
}

/**
 * 开始下载：后台任务逐个流式落盘（并发 3），进度走现有的 GET /api/jobs/:id。
 * 每个文件完成后更新 done / bytesDone / skipped；单个文件失败记入 failed 与 errors，其它文件继续。
 */
export async function startLocalPull(
  bucket: string,
  rawPrefix: string,
  sub = '',
  deps: PullDeps = {},
  items?: PullKeyItem[],
): Promise<JobState> {
  const plan = await planLocalPull(bucket, rawPrefix, sub, deps, items);
  if (plan.files.length === 0) throw new AppError('没有要下载的文件');
  const download = deps.downloader ?? ((b: string, k: string) => openObject(b, k));
  const targets = new Map<string, string>();
  for (const f of plan.files) {
    const target = path.join(plan.target, f.rel);
    if (!insideRoot(target, plan.root)) throw new AppError(`${f.key}：目标路径超出了下载根目录`, 400, 'InvalidPath');
    targets.set(f.key, target);
  }
  // startJob 在同一个同步栈里返回；worker 里第一行就会 await，轮到它继续时 ref.job 一定已赋值
  const ref: { job?: JobState } = {};
  const job = startJob(
    'pull',
    plan.files,
    PULL_CONCURRENCY,
    (f) => f.key,
    async (f, signal) => {
      const skipped = await saveObject(targets.get(f.key)!, f, () => download(bucket, f.key), signal);
      const current = ref.job!;
      current.bytesDone = (current.bytesDone ?? 0) + f.size;
      if (skipped) current.skipped = (current.skipped ?? 0) + 1;
    },
    undefined,
    async (j) => {
      // 取消：清掉本次目标残留的 .part 临时文件；已完成的正式文件保留（那是用户要的数据）
      let cleared = 0;
      for (const target of targets.values()) {
        if (await rm(`${target}.part`, { force: true }).then(() => true, () => false)) cleared++;
      }
      j.errors.push({ key: '', message: `已取消：清理了 ${cleared} 个未完成的临时文件，已下载完成的文件保留` });
    },
  );
  ref.job = job;
  job.bytesTotal = plan.totalBytes;
  job.bytesDone = 0;
  job.skipped = 0;
  return job;
}
