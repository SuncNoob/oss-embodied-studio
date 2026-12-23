import { createHmac, timingSafeEqual } from 'node:crypto';
import { Readable } from 'node:stream';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import type { Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { getCookie, setCookie } from 'hono/cookie';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { LINK_EXPIRY_MAX } from '../shared/delivery';
import type { PublishItem } from '../shared/delivery';
import { buildPlan } from './assemble';
import { buildRenamePlan } from './rename';
import { BUILTIN_PROFILES, getProfile, listProfiles, validateProfile } from '../shared/profiles';
import { extOf } from '../shared/filters';
import { BUILTIN_RULES, RuleError, invalidKeyReason, planRename } from '../shared/rules';
import type { RenameRule, SavedRule } from '../shared/rules';
import { MISSING, matchTags } from '../shared/tag-filter';
import type { TagQuery } from '../shared/tag-filter';
import { TAG_SCHEMA } from '../shared/tag-schema';
import { MAX_TAGS, UPLOAD_PART_MAX } from '../shared/types';
import type { EndpointMode, ListRequest, ListResponse, RenameRequest, TagApplyRequest } from '../shared/types';
import { config } from './config';
import { renderGuide } from './guide';
import { cancelJob, deliveryLinks, deliveryPageLink, getJob, startZip, listDeliveries, listJournal, startJob, startPublish, startRename, startUndo } from './jobs';
import { planLocalPull, startLocalPull } from './local-pull';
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
const JOB_WAIT_MAX = 60;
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

/** 浏览器用登录后的 cookie；脚本和 AI 用 Authorization: Bearer <APP_PASSWORD> */
function isAuthed(c: Context): boolean {
  if (!config.password) return true;
  if (safeEqual(getCookie(c, SESSION_COOKIE) ?? '', sessionToken)) return true;
  const header = c.req.header('authorization') ?? '';
  return header.startsWith('Bearer ') && safeEqual(header.slice(7).trim(), config.password);
}

// 接口说明不需要登录就能读：里面没有数据，调用方要先看它才知道怎么认证
const guide = (c: Context) =>
  c.text(renderGuide({ base: new URL(c.req.url).origin, authRequired: Boolean(config.password), maxBatch: MAX_BATCH }), 200, {
    'Content-Type': 'text/markdown; charset=utf-8',
  });
app.get('/api/guide', guide);
app.get('/llms.txt', guide);

app.get('/api/session', (c) => c.json({ authRequired: Boolean(config.password), authed: isAuthed(c), demo: config.demo }));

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
  if (!isAuthed(c)) throw new AppError('请先登录。脚本请带上 Authorization: Bearer <APP_PASSWORD>，接口说明见 GET /api/guide', 401, 'Unauthorized');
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

/** 接口里的标签条件：{ 键: [值, …] }，null 表示没有这个键 */
function parseTagQuery(body: Pick<ListRequest, 'tags' | 'untagged'>): TagQuery | null {
  const filter: TagQuery['filter'] = {};
  for (const [key, values] of Object.entries(body.tags ?? {})) {
    if (!Array.isArray(values) || values.some((v) => v !== null && typeof v !== 'string')) {
      throw new AppError(`tags.${key} 要写成值的数组，null 表示没有这个标签`);
    }
    if (values.length > 0) filter[key] = values.map((v) => v ?? MISSING);
  }
  const query = { filter, untagged: Boolean(body.untagged) };
  return query.untagged || Object.keys(filter).length > 0 ? query : null;
}

/** 列文件；要标签或按标签筛选时，再逐个读这一页文件的标签 */
async function listWithTags(bucket: string, body: ListRequest): Promise<ListResponse> {
  const query = parseTagQuery(body);
  const res = await listObjects(bucket, { ...body, prefix: body.prefix ?? '' });
  if (!body.withTags && !query) return res;
  const { tags, failed } = await queryTags(
    bucket,
    res.objects.map((o) => o.key),
  );
  const objects = res.objects.flatMap((o) => {
    const own = tags[o.key];
    if (query && !(own && matchTags(own, query))) return [];
    return [{ ...o, tags: own }];
  });
  return { ...res, objects, tagsFailed: failed };
}

app.post('/api/buckets/:bucket/list', async (c) => c.json(await listWithTags(c.req.param('bucket'), await c.req.json<ListRequest>())));

app.get('/api/tag-schema', (c) => c.json({ maxTagsPerObject: MAX_TAGS, tags: TAG_SCHEMA }));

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

function parseRule(input: unknown): RenameRule {
  const r = (input ?? {}) as Record<string, unknown>;
  const text = (name: string) => (typeof r[name] === 'string' ? (r[name] as string) : '');
  const scope = r.scope === 'path' ? 'path' : 'name';
  if (r.type === 'clean') return { type: 'clean', style: r.style === 'kebab' ? 'kebab' : 'snake', scope };
  if (r.type === 'template') return { type: 'template', template: text('template'), scope };
  if (r.type === 'regex') return { type: 'regex', pattern: text('pattern'), flags: text('flags'), replacement: text('replacement'), scope };
  throw new AppError('rule.type 只能是 clean、template 或 regex');
}

/** 预览按规则改名的结果，不改动任何文件。把结果里 status 为 ok 的条目交给 /rename 执行 */
app.post('/api/buckets/:bucket/rename/plan', async (c) => {
  const bucket = c.req.param('bucket');
  const body = await c.req.json<ListRequest & { rule?: unknown; ruleId?: string; seqStart?: number }>();
  let rule: RenameRule;
  if (body.ruleId) {
    const saved = [...BUILTIN_RULES, ...(await readJson<SavedRule[]>('rules.json', []))].find((r) => r.id === body.ruleId);
    if (!saved) throw new AppError(`没有这个规则：${body.ruleId}`, 404, 'NotFound');
    rule = saved.rule;
  } else {
    rule = parseRule(body.rule);
  }
  const needsTags = rule.type === 'template' && rule.template.includes('{tag:');
  const listed = await listWithTags(bucket, { ...body, withTags: needsTags || body.withTags });
  if (needsTags && listed.tagsFailed?.length) throw new AppError(`有 ${listed.tagsFailed.length} 个文件的标签没读到，请重试`, 502, 'TagsUnavailable');
  try {
    const plan = planRename(listed.objects, rule, {
      seqStart: Number.isInteger(body.seqStart) ? body.seqStart : 1,
      existingKeys: listed.objects.map((o) => o.key),
    });
    const summary = { ok: 0, unchanged: 0, invalid: 0, conflict: 0 };
    for (const p of plan) summary[p.status]++;
    return c.json({ plan, summary, nextToken: listed.nextToken });
  } catch (err) {
    if (err instanceof RuleError) throw new AppError(err.message);
    throw err;
  }
});

app.post('/api/buckets/:bucket/rename', async (c) => {
  const { items } = await c.req.json<RenameRequest>();
  if (!Array.isArray(items) || items.length === 0) throw new AppError('没有需要重命名的文件');
  if (items.length > MAX_BATCH) throw new AppError(`一次最多处理 ${MAX_BATCH} 个文件`);
  for (const i of items) {
    if (typeof i?.from !== 'string' || typeof i.to !== 'string' || !i.from || i.from === i.to || i.to.startsWith('/')) {
      throw new AppError(`无效的重命名：${i?.from} → ${i?.to}`);
    }
    const reason = invalidKeyReason(i.to);
    if (reason) throw new AppError(`${i.to}：${reason}`);
  }
  return c.json(await startRename(c.req.param('bucket'), items));
});

/** 任务进度。wait=秒数 时等到任务结束或超时再返回，脚本不用自己反复轮询 */
app.get('/api/jobs/:id', async (c) => {
  const job = getJob(c.req.param('id'));
  if (!job) throw new AppError('任务不存在或已过期', 404, 'NotFound');
  const deadline = Date.now() + Math.min(Math.max(Number(c.req.query('wait')) || 0, 0), JOB_WAIT_MAX) * 1000;
  while (job.status === 'running' && Date.now() < deadline) await new Promise((r) => setTimeout(r, 200));
  return c.json(job);
});

/** 取消任务：停止取新项、中断可中止的传输，并清理已复制部分（交付副本 / 下载临时文件） */
app.post('/api/jobs/:id/cancel', async (c) => c.json(cancelJob(c.req.param('id'))));

/** 单个文件的签名下载链接，指向原文件，不复制 */
app.post('/api/buckets/:bucket/link', async (c) => {
  const { key, expires } = await c.req.json<{ key: string; expires: number }>();
  if (typeof key !== 'string' || !key || key.endsWith('/')) throw new AppError('无效的文件');
  if (!Number.isInteger(expires) || expires < 60 || expires > LINK_EXPIRY_MAX) throw new AppError('链接有效期无效');
  const [url] = await signLinks(c.req.param('bucket'), [key], expires);
  return c.json({ url });
});

app.post('/api/buckets/:bucket/publish', async (c) => {
  const { prefix, items } = await c.req.json<{ prefix: string; items?: unknown }>();
  const valid = (i: unknown): i is PublishItem => {
    const item = i as Partial<PublishItem> | null;
    return (
      typeof item?.source === 'string' &&
      item.source.length > 0 &&
      (item.target === undefined || typeof item.target === 'string') &&
      (item.exclude === undefined || typeof item.exclude === 'boolean')
    );
  };
  if (!Array.isArray(items) || !items.every(valid)) throw new AppError('items 要写成 [{ source, target?, exclude? }]');
  if (items.length === 0) throw new AppError('没有选择文件');
  if (items.length > MAX_BATCH) throw new AppError(`一次最多处理 ${MAX_BATCH} 个文件`);
  return c.json(await startPublish(c.req.param('bucket'), String(prefix ?? ''), items, MAX_BATCH));
});
app.get('/api/buckets/:bucket/deliveries', async (c) => c.json({ deliveries: await listDeliveries(c.req.param('bucket')) }));
app.post('/api/deliveries/:id/links', async (c) => {
  const { expires, tags } = await c.req.json<{ expires: number; tags?: boolean }>();
  return c.json(await deliveryLinks(c.req.param('id'), Number(expires), Boolean(tags)));
});
app.post('/api/deliveries/:id/zip', async (c) => c.json(await startZip(c.req.param('id'))));
app.post('/api/deliveries/:id/page', async (c) => {
  const { expires } = await c.req.json<{ expires: number }>();
  return c.json({ url: await deliveryPageLink(c.req.param('id'), Number(expires)) });
});

/** 「下载到本机」的请求体：OSS 前缀 + 本地子目录（可选） */
function parsePullBody(body: { prefix?: unknown; sub?: unknown; items?: unknown }): {
  prefix: string;
  sub: string;
  items?: { key: string; size: number }[];
} {
  if (typeof body.prefix !== 'string') throw new AppError('prefix 要是字符串');
  if (body.sub !== undefined && typeof body.sub !== 'string') throw new AppError('sub 要是字符串');
  let items: { key: string; size: number }[] | undefined;
  if (body.items !== undefined) {
    if (!Array.isArray(body.items)) throw new AppError('items 要是数组');
    items = body.items.map((it: unknown) => {
      if (!it || typeof it !== 'object') throw new AppError('选中的文件项无效');
      const o = it as { key?: unknown; size?: unknown };
      if (typeof o.key !== 'string' || typeof o.size !== 'number') throw new AppError('选中的文件项需要 key 和 size');
      return { key: o.key, size: o.size };
    });
  }
  return { prefix: body.prefix, sub: body.sub ?? '', items };
}

/** 只读预演：列出会下载的文件和总大小，不改动 OSS */
app.post('/api/buckets/:bucket/pull-local/plan', async (c) => {
  const { prefix, sub, items } = parsePullBody(await c.req.json());
  return c.json(await planLocalPull(c.req.param('bucket'), prefix, sub, {}, items));
});

/** 开始下载到运行本服务的机器；进度用 GET /api/jobs/:id 查 */
app.post('/api/buckets/:bucket/pull-local', async (c) => {
  const { prefix, sub, items } = parsePullBody(await c.req.json());
  const job = await startLocalPull(c.req.param('bucket'), prefix, sub, {}, items);
  return c.json({ jobId: job.id });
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

/** 读取一个 OSS 对象的文本（meta / manifest），供组装规则使用 */
async function readObjectText(bucket: string, key: string): Promise<string> {
  const { stream } = await openObject(bucket, key);
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString('utf8');
}

interface AssemblePlanRequest {
  sitePrefix: string;
  deliveryRoot: string;
  windowS?: number;
  gapLimitS?: number;
}

/**
 * 只读生成组装+改名清单：TS 移植 skill 的站点扫描 → 腕带配对 → 会话归一 → 命名。
 * 不建目录、不 copy、不删源；把清单交人核对后再用既有 /publish 执行。
 */
app.post('/api/buckets/:bucket/assemble-plan', async (c) => {
  const bucket = c.req.param('bucket');
  const body = await c.req.json<AssemblePlanRequest>();
  const sitePrefix = body.sitePrefix ?? '';
  if (!sitePrefix) throw new AppError('缺少 sitePrefix（站点根前缀）');
  if (!body.deliveryRoot) throw new AppError('缺少 deliveryRoot（交付根，形如 delivery/<池>/<项目>/）');

  // 站点前缀下全量列举（组装需要一次拿全，不能分页丢对象）
  const listed = await listObjects(bucket, { prefix: sitePrefix, recursive: true, limit: MAX_BATCH });
  const objects = listed.objects.map((o) => ({ key: o.key, size: o.size, lastModified: o.lastModified }));
  // buildPlan 是同步纯函数：先一次性预热所有 meta/manifest 文本，再用缓存回调计算。
  const textCache = new Map<string, string>();
  const readText = async (key: string): Promise<void> => {
    if (!textCache.has(key)) textCache.set(key, await readObjectText(bucket, key));
  };
  const needRead = objects
    .filter((o) => /(^|\/)(meta_[^/]*\.json|_manifest\.json)$/i.test(o.key))
    .map((o) => o.key);
  await Promise.all(needRead.map((key) => readText(key).catch(() => textCache.set(key, ''))));

  const final = buildPlan({
    objects,
    sitePrefix,
    deliveryRoot: body.deliveryRoot,
    readMeta: (key) => textCache.get(key) ?? '',
    readManifest: (key) => textCache.get(key) ?? '',
    windowS: body.windowS,
    gapLimitS: body.gapLimitS,
  });
  return c.json({
    plan: final.plan,
    sessions: final.sessions.map((s) => ({
      session: s.session, device: s.device, branch: s.branch,
      items: s.items.length, blocking: s.blocking, warnings: s.warnings, notes: s.notes,
      pairDetail: s.pairDetail,
    })),
    orphans: final.orphans,
    warnings: final.warnings,
    notes: final.notes,
    blocking: final.blocking,
  });
});

/** 只读列出可用交付规则包（profile 注册表） */
app.get('/api/profiles', (c) => c.json({ profiles: listProfiles(BUILTIN_PROFILES) }));

/** 读取单个规则包全文；不存在报 404 */
app.get('/api/profiles/:id/:ver', (c) => {
  const profile = getProfile(BUILTIN_PROFILES, c.req.param('id'), c.req.param('ver'));
  if (!profile) throw new AppError(`规则包不存在：${c.req.param('id')}@${c.req.param('ver')}`);
  const errors = validateProfile(profile);
  if (errors.length) throw new AppError(`规则包校验失败：${errors.join('；')}`);
  return c.json({ profile });
});

interface RenamePlanRequest {
  profileId?: string;
  sessionPrefix: string;
  deliveryPrefix: string;
}

/**
 * 只读生成规范改名清单（rename 档：Orbbec 双目纯 ego，不配对）。
 * 不建目录、不 copy、不删源；清单交人核对后再用既有 /publish 执行。
 */
app.post('/api/buckets/:bucket/rename-plan', async (c) => {
  const bucket = c.req.param('bucket');
  const body = await c.req.json<RenamePlanRequest>();
  if (!body.sessionPrefix) throw new AppError('缺少 sessionPrefix（会话目录前缀）');
  if (!body.deliveryPrefix) throw new AppError('缺少 deliveryPrefix（交付根，形如 delivery/<池>/<项目>/）');
  if (body.profileId) {
    const profile = getProfile(BUILTIN_PROFILES, body.profileId);
    if (!profile) throw new AppError(`规则包不存在：${body.profileId}`);
    if (profile.mode !== 'rename') throw new AppError(`规则包 ${body.profileId} 不是 rename 档（mode=${profile.mode}）`);
  }
  const listed = await listObjects(bucket, { prefix: body.sessionPrefix, recursive: true, limit: MAX_BATCH });
  const objects = listed.objects.map((o) => ({ key: o.key, size: o.size, lastModified: o.lastModified }));
  const built = buildRenamePlan({
    objects,
    sessionPrefix: body.sessionPrefix,
    deliveryPrefix: body.deliveryPrefix,
  });
  return c.json({
    plan: built.plan,
    result: {
      blocking: built.result.blocking,
      warnings: built.result.warnings,
      notes: built.result.notes,
      renames: built.result.renames,
      extras: built.result.extras,
      files: Object.keys(built.result.mapping).length,
    },
  });
});

app.all('/api/*', (c) => c.json({ error: { code: 'NotFound', message: '接口不存在，接口说明见 GET /api/guide' } }, 404));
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
