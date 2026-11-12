/** OSS V4 签名链接最长有效 7 天 */
export const LINK_EXPIRY_MAX = 7 * 24 * 3600;
export const LINK_EXPIRY_OPTIONS = [
  { seconds: 3600, label: '1 小时' },
  { seconds: 24 * 3600, label: '1 天' },
  { seconds: LINK_EXPIRY_MAX, label: '7 天' },
] as const;

/** 规范成 `a/b/` 的形式；空、以 / 开头或含 . / .. 段时返回 null */
export function normalizeDeliveryPrefix(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed || trimmed.startsWith('/')) return null;
  const parts = trimmed.split('/').filter(Boolean);
  if (parts.length === 0 || parts.some((p) => p === '.' || p === '..')) return null;
  return `${parts.join('/')}/`;
}

/** 所有 key 共同的目录前缀（以 / 结尾，可能为空） */
export function commonDir(keys: string[]): string {
  if (keys.length === 0) return '';
  let dir = keys[0]!.slice(0, keys[0]!.lastIndexOf('/') + 1);
  for (const key of keys) {
    while (dir && !key.startsWith(dir)) dir = dir.slice(0, dir.slice(0, -1).lastIndexOf('/') + 1);
  }
  return dir;
}

/** 要发布的一项：一个文件，或一个文件夹（包含其中全部文件） */
export interface PublishItem {
  /** 文件的 key，或以 / 结尾的文件夹 */
  source: string;
  /** 在交付目录里的相对路径，文件夹不带结尾的 /。不填就保留去掉共同目录后的原路径 */
  target?: string;
}

export interface PublishPlanItem {
  source: string;
  /** 最终的相对路径；有 problem 时是没通过检查的原始输入 */
  target: string;
  /** 不改名时的相对路径 */
  original: string;
  problem?: string;
}

/**
 * 交付时要去掉的共同目录。文件夹按它自己的路径参与计算，
 * 所以只选一个文件夹 `raw/a/` 时去掉的是 `raw/`，交付目录里仍然有 `a/`。
 */
export function deliveryBase(sources: string[]): string {
  return commonDir(sources.map((s) => s.replace(/\/$/, '')));
}

/** 规范成 `a/b/c`；空、以 / 开头、含 . 或 .. 段、含换行，或者放进保留的 `_download/` 时返回 null */
export function normalizeTarget(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed || trimmed.startsWith('/') || /[\r\n]/.test(trimmed)) return null;
  const parts = trimmed.split('/').filter(Boolean);
  if (parts.length === 0 || parts.some((p) => p === '.' || p === '..') || parts[0] === '_download') return null;
  return parts.join('/');
}

/**
 * 每个选中项在交付目录里的相对路径。两个文件得到同一个路径时标成有问题；
 * 文件夹展开后才知道会不会重名，由服务端在发布前检查。
 */
export function planPublish(items: PublishItem[]): PublishPlanItem[] {
  const base = deliveryBase(items.map((i) => i.source));
  const plan = items.map((item): PublishPlanItem => {
    const original = item.source.slice(base.length).replace(/\/$/, '');
    const raw = item.target ?? original;
    const target = normalizeTarget(raw);
    return target === null ? { source: item.source, target: raw, original, problem: '路径无效' } : { source: item.source, target, original };
  });
  const files = new Map<string, number>();
  for (const p of plan) if (!p.problem && !p.source.endsWith('/')) files.set(p.target, (files.get(p.target) ?? 0) + 1);
  for (const p of plan) if (!p.problem && !p.source.endsWith('/') && files.get(p.target)! > 1) p.problem = '和另一个文件重名';
  return plan;
}

export class PublishError extends Error {}

/**
 * 展开成"从哪复制到哪"的清单。contents 是每个选中文件夹里的全部文件。
 * 两个不同的源得到同一个目标时抛出 PublishError；同一个文件被选中两次（单独选了，又在选中的文件夹里）只复制一次。
 */
export function publishPairs(plan: PublishPlanItem[], prefix: string, contents: Map<string, string[]>): { from: string; to: string }[] {
  const sourceOf = new Map<string, string>();
  const add = (from: string, to: string) => {
    const other = sourceOf.get(to);
    if (other !== undefined && other !== from) throw new PublishError(`${other} 和 ${from} 都会发布成 ${to}`);
    sourceOf.set(to, from);
  };
  for (const p of plan) {
    if (p.problem) throw new PublishError(`${p.source}：${p.problem}`);
    if (!p.source.endsWith('/')) add(p.source, prefix + p.target);
    else for (const key of contents.get(p.source) ?? []) add(key, `${prefix}${p.target}/${key.slice(p.source.length)}`);
  }
  return [...sourceOf].map(([to, from]) => ({ from, to }));
}

export function defaultDeliveryPrefix(now = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `delivery/${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}/`;
}
