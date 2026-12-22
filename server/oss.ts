import net from 'node:net';
import { Readable } from 'node:stream';
import OSS from 'ali-oss';
import { compileFilter } from '../shared/filters';
import { invalidKeyReason } from '../shared/rules';
import { validateTagValue } from '../shared/tag-schema';
import { MAX_TAGS } from '../shared/types';
import type {
  BucketInfo,
  EndpointMode,
  ListRequest,
  ListResponse,
  ObjectItem,
  ProbeResult,
  StatusResponse,
  TagApplyRequest,
  Tags,
} from '../shared/types';
import { config } from './config';
import { demoClient } from './demo';
import { readJson, writeJson } from './store';

/** ali-oss 的类型定义缺了标签等接口，这里只声明用到的部分 */
export interface OssClient {
  listBuckets(query: Record<string, unknown>): Promise<{
    buckets: { name: string; region: string; creationDate: string; storageClass: string }[] | null;
    isTruncated: boolean;
    nextMarker: string | null;
  }>;
  listV2(query: Record<string, unknown>): Promise<{
    objects: { name: string; lastModified: string; size: number; storageClass: string }[];
    prefixes: string[] | null;
    isTruncated: boolean;
    nextContinuationToken: string | null;
  }>;
  head(key: string): Promise<{ res: { headers: Record<string, string> } }>;
  signatureUrlV4(
    method: string,
    expires: number,
    request: { headers?: Record<string, string>; queries?: Record<string, string> },
    objectName: string,
  ): Promise<string>;
  getObjectTagging(key: string): Promise<{ tag: Tags }>;
  putObjectTagging(key: string, tag: Tags): Promise<unknown>;
  deleteObjectTagging(key: string): Promise<unknown>;
  copy(to: string, from: string, bucket: string, options?: Record<string, unknown>): Promise<unknown>;
  multipartUploadCopy(
    to: string,
    source: { sourceKey: string; sourceBucketName: string },
    options?: Record<string, unknown>,
  ): Promise<unknown>;
  delete(key: string): Promise<unknown>;
  put(key: string, body: Buffer, options?: Record<string, unknown>): Promise<unknown>;
  initMultipartUpload(key: string, options?: Record<string, unknown>): Promise<{ uploadId: string }>;
  _uploadPart(
    key: string,
    uploadId: string,
    partNumber: number,
    data: { stream: Readable; size: number },
  ): Promise<{ etag: string }>;
  completeMultipartUpload(
    key: string,
    uploadId: string,
    parts: { number: number; etag: string }[],
    options?: Record<string, unknown>,
  ): Promise<unknown>;
  abortMultipartUpload(key: string, uploadId: string): Promise<unknown>;
  getStream(
    key: string,
    options?: Record<string, unknown>,
  ): Promise<{ stream: Readable; res: { status: number; headers: Record<string, string> } }>;
}

export class AppError extends Error {
  constructor(
    message: string,
    public status = 400,
    public code = 'BadRequest',
  ) {
    super(message);
  }
}

const SINGLE_COPY_LIMIT = 1024 ** 3;
// 内网不可达时每次探测都要等到超时，所以结果缓存得久一些；切换 endpoint 模式时会清掉
const PROBE_TTL_MS = 10 * 60_000;
const BUCKET_TTL_MS = 60_000;

interface Credentials {
  accessKeyId: string;
  accessKeySecret: string;
  stsToken?: string;
  /** 列举 bucket 时使用的地域，也是 OSS_BUCKETS 未写地域时的默认值 */
  region: string;
}

let mode: EndpointMode = config.defaultMode;
/** 页面里保存的 AccessKey 优先于 .env */
let creds: Credentials = {
  accessKeyId: config.accessKeyId,
  accessKeySecret: config.accessKeySecret,
  stsToken: config.stsToken,
  region: config.region,
};
const CREDENTIALS_FILE = 'credentials.json';

const ready = Promise.all([
  readJson<{ mode?: EndpointMode }>('settings.json', {}).then((saved) => {
    if (saved.mode) mode = saved.mode;
  }),
  readJson<Partial<Credentials> | null>(CREDENTIALS_FILE, null).then((saved) => {
    if (saved?.accessKeyId && saved.accessKeySecret) {
      creds = { accessKeyId: saved.accessKeyId, accessKeySecret: saved.accessKeySecret, region: saved.region || config.region };
    }
  }),
]);

function isConfigured(): boolean {
  return config.demo || Boolean(creds.accessKeyId && creds.accessKeySecret);
}

export function publicHost(region: string): string {
  return `${region}.aliyuncs.com`;
}

export function internalHost(region: string): string {
  return `${region}-internal.aliyuncs.com`;
}

function probeHost(host: string, timeoutMs = 800): Promise<ProbeResult> {
  return new Promise((resolve) => {
    const started = performance.now();
    const socket = net.connect({ host, port: 443 });
    const finish = (ok: boolean) => {
      socket.destroy();
      resolve({ host, ok, ms: ok ? Math.round(performance.now() - started) : null });
    };
    socket.setTimeout(timeoutMs, () => finish(false));
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
  });
}

const internalProbes = new Map<string, { at: number; result: Promise<ProbeResult> }>();

function probeInternal(region: string): Promise<ProbeResult> {
  const cached = internalProbes.get(region);
  if (cached && Date.now() - cached.at < PROBE_TTL_MS) return cached.result;
  const result = probeHost(internalHost(region));
  internalProbes.set(region, { at: Date.now(), result });
  return result;
}

async function effectiveMode(region: string): Promise<'public' | 'internal' | 'custom'> {
  await ready;
  if (config.customEndpoint) return 'custom';
  if (mode !== 'auto') return mode;
  return (await probeInternal(region)).ok ? 'internal' : 'public';
}

async function endpointHost(region: string): Promise<string> {
  const effective = await effectiveMode(region);
  if (effective === 'custom') return config.customEndpoint!.replace(/^https?:\/\//, '');
  return effective === 'internal' ? internalHost(region) : publicHost(region);
}

const clients = new Map<string, OssClient>();

function newClient(using: Credentials, region: string, effective: string, bucket?: string): OssClient {
  return new OSS({
    accessKeyId: using.accessKeyId,
    accessKeySecret: using.accessKeySecret,
    stsToken: using.stsToken,
    region,
    bucket,
    endpoint: config.customEndpoint ?? undefined,
    internal: effective === 'internal',
    secure: true,
    authorizationV4: true,
    timeout: 60_000,
  }) as unknown as OssClient;
}

async function createClient(region: string, bucket?: string, purpose = ''): Promise<OssClient> {
  if (config.demo) return demoClient(bucket);
  await ready;
  if (!isConfigured()) throw new AppError('还没有配置 OSS AccessKey', 503, 'NotConfigured');
  const effective = await effectiveMode(region);
  const cacheKey = `${effective}|${region}|${bucket ?? ''}|${purpose}`;
  let client = clients.get(cacheKey);
  if (!client) {
    client = newClient(creds, region, effective, bucket);
    clients.set(cacheKey, client);
  }
  return client;
}

let bucketCache: { at: number; buckets: Promise<BucketInfo[]> } | null = null;

function invalidate(): void {
  clients.clear();
  internalProbes.clear();
  bucketCache = null;
}

async function loadBuckets(): Promise<BucketInfo[]> {
  const found: Omit<BucketInfo, 'endpoint'>[] = [];
  if (config.buckets.length > 0) {
    for (const b of config.buckets) found.push({ name: b.name, region: b.region ?? creds.region });
  } else {
    const client = await createClient(creds.region);
    let marker: string | null = null;
    do {
      const page = await client.listBuckets({ 'max-keys': 1000, ...(marker ? { marker } : {}) });
      for (const b of page.buckets ?? []) {
        found.push({ name: b.name, region: b.region, storageClass: b.storageClass, createdAt: b.creationDate });
      }
      marker = page.isTruncated ? page.nextMarker : null;
    } while (marker);
  }
  return Promise.all(found.map(async (b) => ({ ...b, endpoint: await endpointHost(b.region) })));
}

export function listBuckets(): Promise<BucketInfo[]> {
  if (!bucketCache || Date.now() - bucketCache.at > BUCKET_TTL_MS) {
    const buckets = loadBuckets();
    bucketCache = { at: Date.now(), buckets };
    buckets.catch(() => {
      if (bucketCache?.buckets === buckets) bucketCache = null;
    });
  }
  return bucketCache.buckets;
}

async function bucketClient(bucket: string): Promise<OssClient> {
  const info = (await listBuckets()).find((b) => b.name === bucket);
  if (!info) throw new AppError(`没有找到 bucket：${bucket}`, 404, 'NoSuchBucket');
  return createClient(info.region, bucket);
}

export async function getStatus(): Promise<StatusResponse> {
  await ready;
  const region = creds.region;
  const probes = config.customEndpoint
    ? null
    : await Promise.all([probeHost(publicHost(region)), probeHost(internalHost(region))]).then(
        ([pub, internal]) => ({ public: pub, internal }),
      );
  return {
    configured: isConfigured(),
    mode,
    effective: await effectiveMode(region),
    customEndpoint: config.customEndpoint,
    region,
    accessKeyHint: config.demo ? '演示数据' : isConfigured() ? `…${creds.accessKeyId.slice(-4)}` : null,
    probes,
  };
}

export async function setMode(next: EndpointMode): Promise<void> {
  await ready;
  mode = next;
  invalidate();
  await writeJson('settings.json', { mode });
}

function credentialError(err: unknown): AppError {
  const e = err as { code?: string; message?: string };
  if (e.code === 'InvalidAccessKeyId') return new AppError('AccessKey ID 不存在或已被禁用', 400, e.code);
  if (e.code === 'SignatureDoesNotMatch') return new AppError('AccessKey Secret 不正确', 400, e.code);
  if (e.code === 'AccessDenied') {
    return new AppError(
      config.buckets.length > 0 ? 'AccessKey 有效，但没有读取这个 bucket 的权限' : 'AccessKey 有效，但没有列举 bucket 的权限（可以在 .env 里用 OSS_BUCKETS 指定）',
      400,
      e.code,
    );
  }
  return new AppError(`无法连接 OSS：${e.message ?? '未知错误'}`, 502, e.code ?? 'ConnectFailed');
}

/** 先用新的 AccessKey 实际请求一次，成功才保存，避免存进去一把用不了的钥匙 */
export async function saveCredentials(input: { accessKeyId?: unknown; accessKeySecret?: unknown; region?: unknown }): Promise<void> {
  if (config.demo) throw new AppError('演示模式不使用 AccessKey');
  await ready;
  const accessKeyId = String(input.accessKeyId ?? '').trim();
  let accessKeySecret = String(input.accessKeySecret ?? '').trim();
  const rawRegion = String(input.region ?? '').trim().toLowerCase();
  const region = rawRegion ? (rawRegion.startsWith('oss-') ? rawRegion : `oss-${rawRegion}`) : creds.region;
  if (!/^[A-Za-z0-9]{8,64}$/.test(accessKeyId)) throw new AppError('AccessKey ID 格式不正确');
  // 只改地域时不必重新输入 Secret
  if (!accessKeySecret && accessKeyId === creds.accessKeyId) accessKeySecret = creds.accessKeySecret;
  if (!accessKeySecret) throw new AppError('请填写 AccessKey Secret');
  if (!/^oss-[a-z0-9]+(-[a-z0-9]+)+$/.test(region)) throw new AppError('地域格式不正确，例如 oss-cn-beijing');

  const next: Credentials = { accessKeyId, accessKeySecret, region };
  const target = config.buckets[0];
  const checkRegion = target?.region ?? region;
  const client = newClient(next, checkRegion, await effectiveMode(checkRegion), target?.name);
  try {
    if (target) await client.listV2({ 'max-keys': 1 });
    else await client.listBuckets({ 'max-keys': 1 });
  } catch (err) {
    throw credentialError(err);
  }
  await writeJson(CREDENTIALS_FILE, next, 0o600);
  creds = next;
  invalidate();
}

const LIST_PAGE = 1000;
const MAX_PAGES_PER_CALL = 10;

export async function listObjects(bucket: string, req: ListRequest): Promise<ListResponse> {
  const client = await bucketClient(bucket);
  let match: (obj: ObjectItem) => boolean;
  try {
    match = compileFilter(req.filter);
  } catch (err) {
    throw new AppError(`筛选的正则表达式无效：${(err as Error).message}`);
  }
  const limit = Math.min(Math.max(req.limit ?? 500, 1), 5000);
  const objects: ObjectItem[] = [];
  const folders: string[] = [];
  let token = req.token || null;
  let scanned = 0;

  for (let page = 0; page < MAX_PAGES_PER_CALL; page++) {
    const result = await client.listV2({
      // 空值参数不能带上：V4 签名里空值的规范化方式和 SDK 发出的请求不一致，会报 SignatureDoesNotMatch
      ...(req.prefix ? { prefix: req.prefix } : {}),
      'max-keys': LIST_PAGE,
      ...(req.recursive ? {} : { delimiter: '/' }),
      ...(token ? { 'continuation-token': token } : {}),
    });
    folders.push(...(result.prefixes ?? []));
    for (const o of result.objects) {
      scanned++;
      if (o.name.endsWith('/')) continue; // 控制台创建的"目录"占位对象
      const item: ObjectItem = {
        key: o.name,
        size: o.size,
        lastModified: o.lastModified,
        storageClass: o.storageClass,
      };
      if (match(item)) objects.push(item);
    }
    token = result.isTruncated ? result.nextContinuationToken : null;
    if (!token || objects.length >= limit) break;
  }
  return { objects, folders, nextToken: token, scanned };
}

export async function pool<T>(
  items: T[],
  concurrency: number,
  worker: (item: T) => Promise<void>,
  shouldStop?: () => boolean,
): Promise<void> {
  let next = 0;
  const run = async () => {
    while (next < items.length) {
      if (shouldStop?.()) return;
      await worker(items[next++]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, run));
}

/**
 * 批量读取标签。单个对象读取失败会重试两次，仍然失败的放进 failed 返回，不让整批失败；
 * 列表之后被改名或删除的对象当作没有标签。
 */
export async function queryTags(bucket: string, keys: string[]): Promise<{ tags: Record<string, Tags>; failed: string[] }> {
  const client = await bucketClient(bucket);
  const tags: Record<string, Tags> = {};
  const failed: string[] = [];
  await pool(keys, 24, async (key) => {
    for (let attempt = 0; ; attempt++) {
      try {
        tags[key] = (await client.getObjectTagging(key)).tag;
        return;
      } catch (err) {
        if (isNotFound(err)) {
          tags[key] = {};
          return;
        }
        if (attempt >= 2) {
          failed.push(key);
          return;
        }
        await new Promise((r) => setTimeout(r, 300 * (attempt + 1)));
      }
    }
  });
  return { tags, failed };
}

export function validateTagRequest(req: TagApplyRequest): void {
  const entries = Object.entries(req.set);
  if (entries.length > MAX_TAGS) throw new AppError(`每个对象最多 ${MAX_TAGS} 个标签`);
  for (const [k, v] of entries) {
    const problem = typeof v === 'string' ? validateTagValue(k, v) : '标签值必须是字符串';
    if (problem) throw new AppError(`${k}：${problem}`);
  }
}

export async function tagWorker(bucket: string, req: TagApplyRequest): Promise<(key: string) => Promise<void>> {
  const client = await bucketClient(bucket);
  return async (key) => {
    let next: Tags = req.set;
    if (!req.replace) {
      next = { ...(await client.getObjectTagging(key)).tag, ...req.set };
      for (const k of req.remove) delete next[k];
    }
    const count = Object.keys(next).length;
    if (count > MAX_TAGS) throw new AppError(`合并后有 ${count} 个标签，超过 ${MAX_TAGS} 个的上限`);
    if (count === 0) await client.deleteObjectTagging(key);
    else await client.putObjectTagging(key, next);
  };
}

function isNotFound(err: unknown): boolean {
  const e = err as { status?: number; code?: string };
  return e.status === 404 || e.code === 'NoSuchKey';
}

/** 复制一个对象，目标已存在时拒绝。超过 1 GB 走分片复制，并补上标签（分片复制不会带过去）。返回大小 */
async function copyObject(client: OssClient, bucket: string, from: string, to: string): Promise<number> {
  try {
    await client.head(to);
    throw new AppError('目标已存在', 409, 'TargetExists');
  } catch (err) {
    if (!isNotFound(err)) throw err;
  }
  const size = Number((await client.head(from)).res.headers['content-length']);
  if (size > SINGLE_COPY_LIMIT) {
    const { tag } = await client.getObjectTagging(from);
    await client.multipartUploadCopy(to, { sourceKey: from, sourceBucketName: bucket }, { parallel: 4, timeout: 300_000 });
    if (Object.keys(tag).length > 0) await client.putObjectTagging(to, tag);
  } else {
    await client.copy(to, from, bucket, { timeout: 300_000 });
  }
  return size;
}

/** OSS 没有原地重命名：复制到新 key，成功后再删除源对象 */
export async function renameWorker(bucket: string): Promise<(from: string, to: string) => Promise<void>> {
  const client = await bucketClient(bucket);
  return async (from, to) => {
    await copyObject(client, bucket, from, to);
    await client.delete(from);
  };
}

export async function copyWorker(bucket: string): Promise<(from: string, to: string) => Promise<number>> {
  const client = await bucketClient(bucket);
  return (from, to) => copyObject(client, bucket, from, to);
}

/**
 * 交付取消时清理已复制的副本：只删 delivery/ 下的对象，绝不碰源目录。
 * 传入的 key 必须落在 delivery/<池>/<项目>/ 之下，否则拒绝（双保险，防止误删）。
 */
export async function cleanupDeliveryWorker(bucket: string): Promise<(keys: string[]) => Promise<void>> {
  const client = await bucketClient(bucket);
  return async (keys) => {
    for (const key of keys) {
      if (!/^delivery\/[^/]+\/[^/]+\/.+/.test(key)) throw new AppError(`拒绝清理非交付路径：${key}`);
      await client.delete(key);
    }
  };
}

/** 列出前缀下的全部文件（不含目录占位对象）；超过 limit 个时报错，避免一次交付失控 */
export async function listAllKeys(bucket: string, prefix: string, limit: number): Promise<string[]> {
  const client = await bucketClient(bucket);
  const keys: string[] = [];
  let token: string | null = null;
  do {
    const page = await client.listV2({ prefix, 'max-keys': 1000, ...(token ? { 'continuation-token': token } : {}) });
    for (const o of page.objects ?? []) if (!o.name.endsWith('/')) keys.push(o.name);
    if (keys.length > limit) throw new AppError(`文件夹里的文件超过 ${limit.toLocaleString()} 个，请分批发布`);
    token = page.isTruncated ? page.nextContinuationToken : null;
  } while (token);
  return keys;
}

/**
 * 给交付对象生成签名下载链接。链接给外部的人用，所以始终签公网 endpoint，与当前的内网/公网模式无关。
 * 签名在本地计算，不请求 OSS。
 */
export async function signLinks(bucket: string, keys: string[], expires: number, filenames?: string[]): Promise<string[]> {
  await ready;
  const info = (await listBuckets()).find((b) => b.name === bucket);
  if (!info) throw new AppError(`没有找到 bucket：${bucket}`, 404, 'NoSuchBucket');
  const client = config.demo ? demoClient(bucket) : newClient(creds, info.region, config.customEndpoint ? 'custom' : 'public', bucket);
  return Promise.all(
    keys.map((key, i) => {
      const name = filenames?.[i] ?? key.slice(key.lastIndexOf('/') + 1);
      const disposition = `attachment; filename*=UTF-8''${encodeURIComponent(name)}`;
      return client.signatureUrlV4('GET', expires, { queries: { 'response-content-disposition': disposition } }, key);
    }),
  );
}

export async function openObject(bucket: string, key: string, range?: string) {
  const client = await bucketClient(bucket);
  return client.getStream(key, range ? { headers: { Range: range } } : {});
}

function checkUploadKey(key: string): void {
  const problem = invalidKeyReason(key);
  if (problem || key.startsWith('/')) throw new AppError(`无效的文件路径：${problem ?? key}`);
}

/** 不允许覆盖时让 OSS 自己原子地拒绝，而不是先查再写 */
function writeOptions(overwrite: boolean): Record<string, unknown> {
  return overwrite ? {} : { headers: { 'x-oss-forbid-overwrite': 'true' } };
}

async function rejectExisting<T>(action: Promise<T>): Promise<T> {
  try {
    return await action;
  } catch (err) {
    if ((err as { code?: string }).code === 'FileAlreadyExists') throw new AppError('同名文件已存在', 409, 'FileAlreadyExists');
    throw err;
  }
}

/** 打包时每个分片 64 MB：内存里只攒一个分片，最大约 640 GB */
const STREAM_PART_SIZE = 64 * 1024 * 1024;

/** 把一个流分片上传成对象，返回总字节数。流出错时放弃上传并清掉已传的分片 */
export async function uploadStream(bucket: string, key: string, source: AsyncIterable<Buffer>, contentType: string): Promise<number> {
  const client = await bucketClient(bucket);
  const { uploadId } = await client.initMultipartUpload(key, { headers: { 'Content-Type': contentType } });
  const parts: { number: number; etag: string }[] = [];
  let chunks: Buffer[] = [];
  let buffered = 0;
  let total = 0;
  const flush = async () => {
    const body = Buffer.concat(chunks);
    chunks = [];
    buffered = 0;
    const number = parts.length + 1;
    if (number > 10_000) throw new AppError('文件太大，超过 OSS 分片数上限');
    const { etag } = await client._uploadPart(key, uploadId, number, { stream: Readable.from([body]), size: body.length });
    parts.push({ number, etag });
  };
  try {
    for await (const chunk of source) {
      chunks.push(chunk);
      buffered += chunk.length;
      total += chunk.length;
      if (buffered >= STREAM_PART_SIZE) await flush();
    }
    if (buffered > 0 || parts.length === 0) await flush();
    await client.completeMultipartUpload(key, uploadId, parts);
    return total;
  } catch (err) {
    await abortUpload(bucket, key, uploadId).catch(() => {});
    throw err;
  }
}

/** 写入应用自己生成的文件（交付下载页），不经过上传的 key 检查 */
export async function putGenerated(bucket: string, key: string, body: string, contentType: string): Promise<void> {
  const client = await bucketClient(bucket);
  await client.put(key, Buffer.from(body), { headers: { 'Content-Type': contentType } });
}

export async function putObject(bucket: string, key: string, body: Buffer, overwrite: boolean): Promise<void> {
  checkUploadKey(key);
  const client = await bucketClient(bucket);
  await rejectExisting(client.put(key, body, writeOptions(overwrite)));
}

export async function startUpload(bucket: string, key: string, overwrite: boolean): Promise<string> {
  checkUploadKey(key);
  const client = await bucketClient(bucket);
  return (await rejectExisting(client.initMultipartUpload(key, writeOptions(overwrite)))).uploadId;
}

export async function uploadPart(bucket: string, key: string, uploadId: string, partNumber: number, body: Buffer): Promise<string> {
  if (!Number.isInteger(partNumber) || partNumber < 1 || partNumber > 10_000) throw new AppError('无效的分片序号');
  const client = await bucketClient(bucket);
  return (await client._uploadPart(key, uploadId, partNumber, { stream: Readable.from([body]), size: body.length })).etag;
}

export async function completeUpload(
  bucket: string,
  key: string,
  uploadId: string,
  parts: { number: number; etag: string }[],
  overwrite: boolean,
): Promise<void> {
  const client = await bucketClient(bucket);
  await rejectExisting(client.completeMultipartUpload(key, uploadId, parts, writeOptions(overwrite)));
}

/** 放弃分片上传并清掉已传的分片，否则它们会一直占用存储 */
export async function abortUpload(bucket: string, key: string, uploadId: string): Promise<void> {
  const info = (await listBuckets()).find((b) => b.name === bucket);
  if (!info) throw new AppError(`没有找到 bucket：${bucket}`, 404, 'NoSuchBucket');
  // SDK 的 abort 会给整个 client 打上取消标记，影响同一个 client 上正在进行的分片复制，所以单独用一个 client
  const client = await createClient(info.region, bucket, 'abort');
  await client.abortMultipartUpload(key, uploadId);
}
