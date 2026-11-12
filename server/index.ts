import { createHmac, timingSafeEqual } from 'node:crypto';
import { Readable } from 'node:stream';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { getCookie, setCookie } from 'hono/cookie';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { LINK_EXPIRY_MAX } from '../shared/delivery';
import { extOf } from '../shared/filters';
import type { SavedRule } from '../shared/rules';
import { UPLOAD_PART_MAX } from '../shared/types';
import type { EndpointMode, ListRequest, RenameRequest, TagApplyRequest } from '../shared/types';
import { config } from './config';
import { deliveryLinks, deliveryPageLink, getJob, startZip, listDeliveries, listJournal, startJob, startPublish, startRename, startUndo } from './jobs';
import {
  AppError,
  abortUpload,
  completeUpload,
  getStatus,
  listBuckets,
  listObjects,
  openObject,
  putObject,
  queryTags,
  saveCredentials,
  setMode,
  signLinks,
  startUpload,
  tagWorker,
  uploadPart,
  validateTagRequest,
} from './oss';
import { readJson, writeJson } from './store';

const MAX_BATCH = 50_000;
const SESSION_COOKIE = 'oes_session';
const sessionToken = config.password ? createHmac('sha256', config.password).update('oes-session').digest('hex') : '';

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

const app = new Hono();

app.onError((err, c) => {
  const e = err as { status?: number; code?: string; message?: string };
  const status = typeof e.status === 'number' && e.status >= 400 && e.status < 600 ? e.status : 500;
  if (!(err instanceof AppError) && status >= 500) console.error(err);
  return c.json({ error: { code: e.code ?? 'Error', message: e.message ?? '未知错误' } }, status as ContentfulStatusCode);
});

app.get('/api/session', (c) => {
  const authed = !config.password || safeEqual(getCookie(c, SESSION_COOKIE) ?? '', sessionToken);
  return c.json({ authRequired: Boolean(config.password), authed });
});

app.post('/api/login', async (c) => {
  const { password } = await c.req.json<{ password?: string }>();
  if (!config.password || !safeEqual(password ?? '', config.password)) {
    await new Promise((r) => setTimeout(r, 600));
    throw new AppError('密码不正确', 401, 'Unauthorized');
  }
  setCookie(c, SESSION_COOKIE, sessionToken, { httpOnly: true, sameSite: 'Strict', path: '/', maxAge: 60 * 60 * 24 * 30 });
  return c.json({ ok: true });
});

app.use('/api/*', async (c, next) => {
  if (config.password && !safeEqual(getCookie(c, SESSION_COOKIE) ?? '', sessionToken)) {
    throw new AppError('请先登录', 401, 'Unauthorized');
  }
  await next();
});

app.get('/api/status', async (c) => c.json(await getStatus()));

app.put('/api/endpoint', async (c) => {
  const { mode } = await c.req.json<{ mode: EndpointMode }>();
  if (mode !== 'auto' && mode !== 'public' && mode !== 'internal') throw new AppError('无效的 endpoint 模式');
  await setMode(mode);
  return c.json(await getStatus());
});

app.put('/api/credentials', async (c) => {
  await saveCredentials(await c.req.json());
  return c.json(await getStatus());
});

app.get('/api/buckets', async (c) => c.json({ buckets: await listBuckets() }));

app.post('/api/buckets/:bucket/list', async (c) => {
  const body = await c.req.json<ListRequest>();
  return c.json(await listObjects(c.req.param('bucket'), { ...body, prefix: body.prefix ?? '' }));
});

function requireKeys(keys: unknown): string[] {
  if (!Array.isArray(keys) || keys.length === 0 || keys.some((k) => typeof k !== 'string' || !k)) {
    throw new AppError('没有选择文件');
  }
  if (keys.length > MAX_BATCH) throw new AppError(`一次最多处理 ${MAX_BATCH} 个文件`);
  return keys as string[];
}

app.post('/api/buckets/:bucket/tags/query', async (c) => {
  const { keys } = await c.req.json<{ keys: string[] }>();
  return c.json(await queryTags(c.req.param('bucket'), requireKeys(keys).slice(0, 1000)));
});

app.post('/api/buckets/:bucket/tags/apply', async (c) => {
  const body = await c.req.json<TagApplyRequest>();
  const req: TagApplyRequest = {
    keys: requireKeys(body.keys),
    set: body.set ?? {},
    remove: body.remove ?? [],
    replace: Boolean(body.replace),
  };
  validateTagRequest(req);
  const worker = await tagWorker(c.req.param('bucket'), req);
  return c.json(startJob('tag', req.keys, 16, (k) => k, worker));
});

app.post('/api/buckets/:bucket/rename', async (c) => {
  const { items } = await c.req.json<RenameRequest>();
  if (!Array.isArray(items) || items.length === 0) throw new AppError('没有需要重命名的文件');
  if (items.length > MAX_BATCH) throw new AppError(`一次最多处理 ${MAX_BATCH} 个文件`);
  for (const i of items) {
    if (!i.from || !i.to || i.from === i.to || i.to.endsWith('/') || i.to.startsWith('/')) {
      throw new AppError(`无效的重命名：${i.from} → ${i.to}`);
    }
  }
  return c.json(await startRename(c.req.param('bucket'), items));
});

app.get('/api/jobs/:id', (c) => {
  const job = getJob(c.req.param('id'));
  if (!job) throw new AppError('任务不存在或已过期', 404, 'NotFound');
  return c.json(job);
});

/** 单个文件的签名下载链接，指向原文件，不复制 */
app.post('/api/buckets/:bucket/link', async (c) => {
  const { key, expires } = await c.req.json<{ key: string; expires: number }>();
  if (typeof key !== 'string' || !key || key.endsWith('/')) throw new AppError('无效的文件');
  if (!Number.isInteger(expires) || expires < 60 || expires > LINK_EXPIRY_MAX) throw new AppError('链接有效期无效');
  const [url] = await signLinks(c.req.param('bucket'), [key], expires);
  return c.json({ url });
});

app.post('/api/buckets/:bucket/publish', async (c) => {
  const { prefix, keys = [], folders = [] } = await c.req.json<{ prefix: string; keys?: unknown; folders?: unknown }>();
  const isList = (v: unknown): v is string[] => Array.isArray(v) && v.every((k) => typeof k === 'string' && k.length > 0);
  if (!isList(keys) || !isList(folders) || !folders.every((f) => f.endsWith('/'))) throw new AppError('选择的内容无效');
  if (keys.length + folders.length === 0) throw new AppError('没有选择文件');
  if (keys.length > MAX_BATCH) throw new AppError(`一次最多处理 ${MAX_BATCH} 个文件`);
  return c.json(await startPublish(c.req.param('bucket'), String(prefix ?? ''), keys, folders, MAX_BATCH));
});
app.get('/api/buckets/:bucket/deliveries', async (c) => c.json({ deliveries: await listDeliveries(c.req.param('bucket')) }));
app.post('/api/deliveries/:id/links', async (c) => {
  const { expires } = await c.req.json<{ expires: number }>();
  return c.json(await deliveryLinks(c.req.param('id'), Number(expires)));
});
app.post('/api/deliveries/:id/zip', async (c) => c.json(await startZip(c.req.param('id'))));
app.post('/api/deliveries/:id/page', async (c) => {
  const { expires } = await c.req.json<{ expires: number }>();
  return c.json({ url: await deliveryPageLink(c.req.param('id'), Number(expires)) });
});

app.get('/api/history', async (c) => c.json({ entries: await listJournal() }));
app.post('/api/history/:id/undo', async (c) => c.json(await startUndo(c.req.param('id'))));

app.get('/api/rules', async (c) => c.json({ rules: await readJson<SavedRule[]>('rules.json', []) }));
app.put('/api/rules', async (c) => {
  const { rules } = await c.req.json<{ rules: SavedRule[] }>();
  if (!Array.isArray(rules) || rules.length > 200) throw new AppError('规则列表无效');
  await writeJson('rules.json', rules);
  return c.json({ rules });
});

// 上传：小文件一次 PUT；大文件由浏览器切片，服务端逐片转发给 OSS 的分片上传，内存里同时只有正在转发的分片
const uploadBody = bodyLimit({
  maxSize: UPLOAD_PART_MAX,
  onError: () => {
    throw new AppError('单次请求的数据太大', 413, 'PayloadTooLarge');
  },
});

function requireQuery(c: { req: { query: (name: string) => string | undefined } }, name: string): string {
  const value = c.req.query(name);
  if (!value) throw new AppError(`缺少 ${name}`);
  return value;
}

app.put('/api/buckets/:bucket/upload', uploadBody, async (c) => {
  const body = Buffer.from(await c.req.arrayBuffer());
  await putObject(c.req.param('bucket'), requireQuery(c, 'key'), body, c.req.query('overwrite') === '1');
  return c.json({ ok: true });
});

app.post('/api/buckets/:bucket/upload/multipart', async (c) => {
  const { key, overwrite } = await c.req.json<{ key: string; overwrite?: boolean }>();
  return c.json({ uploadId: await startUpload(c.req.param('bucket'), key ?? '', Boolean(overwrite)) });
});

app.put('/api/buckets/:bucket/upload/part', uploadBody, async (c) => {
  const body = Buffer.from(await c.req.arrayBuffer());
  const etag = await uploadPart(
    c.req.param('bucket'),
    requireQuery(c, 'key'),
    requireQuery(c, 'uploadId'),
    Number(requireQuery(c, 'n')),
    body,
  );
  return c.json({ etag });
});

app.post('/api/buckets/:bucket/upload/complete', async (c) => {
  const { key, uploadId, parts, overwrite } = await c.req.json<{
    key: string;
    uploadId: string;
    parts: { number: number; etag: string }[];
    overwrite?: boolean;
  }>();
  if (!key || !uploadId || !Array.isArray(parts) || parts.length === 0) throw new AppError('分片信息不完整');
  await completeUpload(c.req.param('bucket'), key, uploadId, parts, Boolean(overwrite));
  return c.json({ ok: true });
});

app.post('/api/buckets/:bucket/upload/abort', async (c) => {
  const { key, uploadId } = await c.req.json<{ key: string; uploadId: string }>();
  if (!key || !uploadId) throw new AppError('缺少 key 或 uploadId');
  await abortUpload(c.req.param('bucket'), key, uploadId);
  return c.json({ ok: true });
});

const INLINE_TYPES: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  bmp: 'image/bmp',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  wav: 'audio/wav',
  mp3: 'audio/mpeg',
};

/** 预览和下载都经由服务端转发，浏览器不需要直连 OSS，所以内网 endpoint 下也能用 */
app.get('/api/buckets/:bucket/raw', async (c) => {
  const key = c.req.query('key');
  if (!key) throw new AppError('缺少 key');
  const download = c.req.query('download') === '1';
  const { stream, res } = await openObject(c.req.param('bucket'), key, c.req.header('range'));
  const headers = new Headers({
    // bucket 里的内容不可信：除了图片/音视频，一律按纯文本或附件返回，并禁止脚本执行
    'Content-Type': INLINE_TYPES[extOf(key)] ?? (download ? 'application/octet-stream' : 'text/plain; charset=utf-8'),
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "sandbox; default-src 'none'",
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'private, max-age=60',
  });
  for (const name of ['content-length', 'content-range', 'etag', 'last-modified']) {
    const value = res.headers[name];
    if (value) headers.set(name, value);
  }
  if (download) {
    const filename = encodeURIComponent(key.slice(key.lastIndexOf('/') + 1));
    headers.set('Content-Disposition', `attachment; filename*=UTF-8''${filename}`);
  }
  return new Response(Readable.toWeb(stream) as ReadableStream, { status: res.status, headers });
});

app.all('/api/*', (c) => c.json({ error: { code: 'NotFound', message: '接口不存在' } }, 404));

if (config.production) {
  app.use('/*', serveStatic({ root: './dist' }));
  app.get('*', serveStatic({ path: './dist/index.html' }));
}

serve({ fetch: app.fetch, hostname: config.host, port: config.port }, (info) => {
  console.log(`OSS Embodied Studio  http://${info.address}:${info.port}`);
  if (config.host !== '127.0.0.1' && config.host !== 'localhost' && !config.password) {
    console.warn('警告：服务监听在非本机地址且没有设置 APP_PASSWORD，任何能访问该端口的人都可以修改 bucket。');
  }
});
