import { randomUUID } from 'node:crypto';
import { GENERATED_DIR, LINK_EXPIRY_MAX, PublishError, foldersToList, normalizeDeliveryPrefix, planPublish, publishPairs } from '../shared/delivery';
import type { PublishItem } from '../shared/delivery';
import { renderDeliveryPage } from '../shared/delivery-page';
import { invalidKeyReason } from '../shared/rules';
import type { DeliveryLinks, DeliverySummary, JobState, JournalEntry } from '../shared/types';
import { AppError, cleanupDeliveryWorker, copyWorker, listAllKeys, pool, putGenerated, queryTags, renameWorker, signLinks } from './oss';
import { listJson, readJson, writeJson } from './store';
import { packZip } from './zip';

const jobs = new Map<string, JobState>();
/** 每个运行中任务的取消控制器；取消时 abort，让可中断的传输（如下载流）立即停下 */
const controllers = new Map<string, AbortController>();
const JOB_TTL_MS = 60 * 60 * 1000;
const MAX_ERRORS = 200;

export function getJob(id: string): JobState | undefined {
  return jobs.get(id);
}

/**
 * 请求取消一个任务。立即置标记让 pool 不再取新项、中断可中止的传输；
 * 正在进行的单项会自然结束，随后收尾（跳过 finish），并调用可选的 onCancel 清理已复制部分。
 * 幂等：重复调用、或对已结束任务调用都安全。
 */
export function cancelJob(id: string): JobState {
  const job = jobs.get(id);
  if (!job) throw new AppError('任务不存在或已过期', 404, 'NotFound');
  if (job.status === 'running' && !job.cancelRequested) {
    job.cancelRequested = true;
    controllers.get(id)?.abort();
  }
  return job;
}

function errorMessage(err: unknown): string {
  const e = err as { code?: string; message?: string };
  if (e.code === 'InvalidObjectState') return '归档类型的对象需要先解冻才能复制';
  if (e.code === 'AccessDenied') return `没有权限：${e.message ?? ''}`;
  return e.message || String(err);
}

/**
 * 启动一个后台任务并立刻返回；前端轮询进度。
 * worker 拿到 signal：可中断的传输（如下载流）应监听它，取消时立即释放。
 * 取消时 pool 不再取新项、finish 不执行（不会写交付记录/日志），改由 onCancel 清理已复制部分。
 */
export function startJob<T>(
  kind: JobState['kind'],
  items: T[],
  concurrency: number,
  keyOf: (item: T) => string,
  worker: (item: T, signal: AbortSignal) => Promise<void>,
  finish?: (job: JobState, succeeded: T[]) => Promise<void>,
  onCancel?: (job: JobState, succeeded: T[]) => Promise<void>,
): JobState {
  const job: JobState = { id: randomUUID(), kind, status: 'running', total: items.length, done: 0, failed: 0, errors: [] };
  jobs.set(job.id, job);
  const controller = new AbortController();
  controllers.set(job.id, controller);
  const succeeded: T[] = [];
  void pool(items, concurrency, async (item) => {
    try {
      await worker(item, controller.signal);
      succeeded.push(item);
    } catch (err) {
      job.failed++;
      if (job.errors.length < MAX_ERRORS) job.errors.push({ key: keyOf(item), message: errorMessage(err) });
    }
    job.done++;
  }, () => controller.signal.aborted)
    .then(async () => {
      if (controller.signal.aborted) {
        job.canceled = true;
        try {
          await onCancel?.(job, succeeded);
        } catch (err) {
          job.errors.push({ key: '', message: `清理失败：${errorMessage(err)}` });
        }
      } else {
        await finish?.(job, succeeded);
      }
    })
    .catch((err) => {
      job.errors.push({ key: '', message: errorMessage(err) });
    })
    .finally(() => {
      job.status = 'done';
      controllers.delete(job.id);
      setTimeout(() => jobs.delete(job.id), JOB_TTL_MS).unref();
    });
  return job;
}

/** 不按条目并发的任务（打包 zip）：run 自己推进 job.done，出错时整个任务算失败 */
function runJob(kind: JobState['kind'], total: number, run: (job: JobState) => Promise<void>): JobState {
  const job: JobState = { id: randomUUID(), kind, status: 'running', total, done: 0, failed: 0, errors: [] };
  jobs.set(job.id, job);
  void run(job)
    .catch((err) => {
      job.failed = Math.max(1, job.total - job.done);
      job.errors.push({ key: '', message: errorMessage(err) });
    })
    .finally(() => {
      job.status = 'done';
      setTimeout(() => jobs.delete(job.id), JOB_TTL_MS).unref();
    });
  return job;
}

interface Journal {
  id: string;
  bucket: string;
  at: string;
  undone: boolean;
  items: { from: string; to: string }[];
}

type Pair = { from: string; to: string };

export async function startRename(bucket: string, items: Pair[]): Promise<JobState> {
  const targets = new Set(items.map((i) => i.to));
  if (targets.size !== items.length) throw new AppError('多个文件映射到了同一个目标名');
  const rename = await renameWorker(bucket);
  return startJob(
    'rename',
    items,
    8,
    (i) => i.from,
    (i) => rename(i.from, i.to),
    async (job, succeeded) => {
      if (succeeded.length === 0) return;
      const journal: Journal = {
        id: `${Date.now()}-${job.id.slice(0, 8)}`,
        bucket,
        at: new Date().toISOString(),
        undone: false,
        items: succeeded,
      };
      await writeJson(`journal/${journal.id}.json`, journal);
      job.journalId = journal.id;
    },
  );
}

export async function listJournal(): Promise<JournalEntry[]> {
  const files = (await listJson('journal')).sort().reverse().slice(0, 30);
  const journals = await Promise.all(files.map((f) => readJson<Journal | null>(f, null)));
  return journals
    .filter((j): j is Journal => j !== null)
    .map((j) => ({ id: j.id, bucket: j.bucket, at: j.at, count: j.items.length, undone: j.undone, sample: j.items.slice(0, 3) }));
}

export async function startUndo(id: string): Promise<JobState> {
  if (!/^[\w-]+$/.test(id)) throw new AppError('无效的记录 ID');
  const name = `journal/${id}.json`;
  const journal = await readJson<Journal | null>(name, null);
  if (!journal) throw new AppError('没有找到这条重命名记录', 404, 'NotFound');
  if (journal.undone) throw new AppError('这次重命名已经撤销过了');
  const rename = await renameWorker(journal.bucket);
  return startJob(
    'undo',
    journal.items,
    8,
    (i) => i.to,
    (i) => rename(i.to, i.from),
    async (_job, succeeded) => {
      const restored = new Set(succeeded.map((i) => i.from));
      // 只保留没能恢复的条目，全部恢复后标记为已撤销
      const remaining = journal.items.filter((i) => !restored.has(i.from));
      await writeJson(name, { ...journal, items: remaining.length ? remaining : journal.items, undone: remaining.length === 0 });
    },
  );
}

interface Delivery {
  id: string;
  bucket: string;
  prefix: string;
  at: string;
  /** source 是复制前的原文件，早期的交付记录里没有 */
  files: { key: string; size: number; source?: string }[];
  zip?: { key: string; size: number; at: string };
}

const dirName = (prefix: string) => prefix.replace(/\/$/, '').split('/').pop()!;
const stamp = () => new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '');

/**
 * 复制到交付目录（原文件保留），成功的文件记成一次交付，之后可以随时重新生成下载链接。
 * 选中的文件夹在这里展开成其中的全部文件；每一项都可以另起名字。
 */
export async function startPublish(bucket: string, rawPrefix: string, items: PublishItem[], limit: number): Promise<JobState> {
  const prefix = normalizeDeliveryPrefix(rawPrefix);
  if (!prefix) throw new AppError('交付目录无效');
  const plan = planPublish(items);
  const contents = new Map<string, string[]>();
  let count = 0;
  for (const folder of foldersToList(plan)) {
    // 交付目录里生成的下载页和 zip 不再作为交付内容复制
    const keys = (await listAllKeys(bucket, folder, limit - count)).filter((key) => !GENERATED_DIR.test(key));
    contents.set(folder, keys);
    count += keys.length;
  }
  let pairs: Pair[];
  try {
    pairs = publishPairs(plan, prefix, contents);
  } catch (err) {
    if (err instanceof PublishError) throw new AppError(err.message);
    throw err;
  }
  if (pairs.length === 0) throw new AppError('没有要发布的文件');
  if (pairs.length > limit) throw new AppError(`一次最多发布 ${limit.toLocaleString()} 个文件`);
  for (const { to } of pairs) {
    const reason = invalidKeyReason(to);
    if (reason) throw new AppError(`${to}：${reason}`);
  }
  const copy = await copyWorker(bucket);
  const copied: Delivery['files'] = [];
  return startJob(
    'publish',
    pairs,
    8,
    (i) => i.from,
    async (i) => {
      copied.push({ key: i.to, size: await copy(i.from, i.to), source: i.from });
    },
    async (job) => {
      if (copied.length === 0) return;
      const delivery: Delivery = {
        id: `${Date.now()}-${job.id.slice(0, 8)}`,
        bucket,
        prefix,
        at: new Date().toISOString(),
        files: copied.sort((a, b) => (a.key < b.key ? -1 : 1)),
      };
      await writeJson(`deliveries/${delivery.id}.json`, delivery);
      job.deliveryId = delivery.id;
    },
    async (job) => {
      // 取消：删掉本次已复制到 delivery 的副本（只删 copied 记录的 to，不写交付记录、不碰源）
      if (copied.length === 0) return;
      const cleanup = await cleanupDeliveryWorker(bucket);
      await cleanup(copied.map((f) => f.key));
      job.errors.push({ key: '', message: `已取消：清理了 ${copied.length} 个已复制的交付副本，源数据未改动` });
    },
  );
}

export async function listDeliveries(bucket: string): Promise<DeliverySummary[]> {
  const files = (await listJson('deliveries')).sort().reverse();
  const all = await Promise.all(files.map((f) => readJson<Delivery | null>(f, null)));
  return all
    .filter((d): d is Delivery => d !== null && d.bucket === bucket)
    .slice(0, 50)
    .map((d) => ({
      id: d.id,
      bucket: d.bucket,
      prefix: d.prefix,
      at: d.at,
      count: d.files.length,
      size: d.files.reduce((n, f) => n + f.size, 0),
    }));
}

async function loadDelivery(id: string): Promise<Delivery> {
  if (!/^[\w-]+$/.test(id)) throw new AppError('无效的交付 ID');
  const delivery = await readJson<Delivery | null>(`deliveries/${id}.json`, null);
  if (!delivery) throw new AppError('没有找到这次交付', 404, 'NotFound');
  return delivery;
}

function checkExpires(expires: number): void {
  if (!Number.isInteger(expires) || expires < 60 || expires > LINK_EXPIRY_MAX) throw new AppError('链接有效期无效');
}

/** withTags：把每个文件现在的标签一起带上（每个文件一次请求），读取失败的文件不带 tags */
async function signDelivery(delivery: Delivery, expires: number, withTags: boolean): Promise<DeliveryLinks> {
  const keys = delivery.files.map((f) => f.key);
  const names = delivery.files.map((f) => f.key.slice(f.key.lastIndexOf('/') + 1));
  const tags = withTags ? (await queryTags(delivery.bucket, keys)).tags : {};
  if (delivery.zip) {
    keys.push(delivery.zip.key);
    names.push(`${dirName(delivery.prefix)}.zip`);
  }
  const urls = await signLinks(delivery.bucket, keys, expires, names);
  return {
    links: delivery.files.map((f, i) => ({ ...f, url: urls[i]!, ...(tags[f.key] ? { tags: tags[f.key] } : {}) })),
    zip: delivery.zip ? { size: delivery.zip.size, url: urls.at(-1)! } : null,
  };
}

export async function deliveryLinks(id: string, expires: number, withTags = false): Promise<DeliveryLinks> {
  checkExpires(expires);
  return signDelivery(await loadDelivery(id), expires, withTags);
}

/**
 * 总链接：把全部签名链接写进一个下载页存到交付目录，再给这个页面签一个同样有效期的链接。
 * 页面里同时带一份机器可读的清单（路径、大小、链接、标签、原文件）。
 * 每次生成一个新页面，之前发出去的总链接不受影响，各自到期失效。
 */
export async function deliveryPageLink(id: string, expires: number): Promise<string> {
  checkExpires(expires);
  const delivery = await loadDelivery(id);
  const { links, zip } = await signDelivery(delivery, expires, true);
  const name = dirName(delivery.prefix);
  const html = renderDeliveryPage(
    name,
    links.map((l) => ({ path: l.key.slice(delivery.prefix.length), size: l.size, url: l.url, source: l.source, tags: l.tags })),
    new Date(Date.now() + expires * 1000).toISOString(),
    zip ?? undefined,
  );
  const key = `${delivery.prefix}_download/${stamp()}.html`;
  await putGenerated(delivery.bucket, key, html, 'text/html; charset=utf-8');
  const [url] = await signLinks(delivery.bucket, [key], expires, [`${name}.html`]);
  return url!;
}

const packing = new Set<string>();

/** 把一次交付打成一个 zip 存到交付目录，保留目录结构。每次交付只打包一次 */
export async function startZip(id: string): Promise<JobState> {
  const delivery = await loadDelivery(id);
  if (delivery.zip) throw new AppError('这次交付已经打包过了');
  if (packing.has(id)) throw new AppError('正在打包');
  packing.add(id);
  const zipKey = `${delivery.prefix}_download/${stamp()}.zip`;
  const files = delivery.files.map((f) => ({ ...f, name: f.key.slice(delivery.prefix.length) }));
  return runJob('zip', files.length, async (job) => {
    try {
      const size = await packZip(delivery.bucket, zipKey, files, () => job.done++);
      // 重新读一遍再写，只补上 zip 字段
      const latest = await loadDelivery(id);
      await writeJson(`deliveries/${id}.json`, { ...latest, zip: { key: zipKey, size, at: new Date().toISOString() } });
      job.deliveryId = id;
    } finally {
      packing.delete(id);
    }
  });
}
