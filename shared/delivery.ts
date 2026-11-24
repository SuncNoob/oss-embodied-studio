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
  /**
   * 在交付目录里的相对路径，文件夹不带结尾的 /。
   * 不填时：在另一个选中的文件夹里面，就跟着那个文件夹走；否则保留去掉共同目录后的原路径。
   */
  target?: string;
  /** 不发布这一项（用来从选中的文件夹里去掉某个文件或子文件夹） */
  exclude?: boolean;
}

export interface PublishPlanItem {
  source: string;
  /** 最终的相对路径；有 problem 时是没通过检查的原始输入 */
  target: string;
  /** 不改名时的相对路径 */
  original: string;
  exclude?: boolean;
  problem?: string;
}

/** 交付目录里生成的下载页和 zip 放在这里，不作为交付内容 */
export const GENERATED_DIR = /(^|\/)_download\//;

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

/** 组装清单里的一个批次：会话名 + 该会话的源→相对目标 */
export interface AssembleBatchLike {
  session: string;
  items: { source: string; target: string }[];
}

/**
 * 把组装清单的每一项补上会话子目录，得到发布时相对交付根的路径。
 * 规则层按 `交付根 + 会话名/ + target` 算交付 key；清单里的 target 只是会话内相对路径
 * （各会话都有 `ego/ego_meta.json`），发布时必须带会话名，否则多个会话会撞到同一个交付 key。
 */
export function assemblePublishItems(batches: AssembleBatchLike[]): { source: string; target: string }[] {
  return batches.flatMap((batch) => {
    const dir = normalizeTarget(batch.session);
    return batch.items.map((item) => ({
      source: item.source,
      target: dir ? `${dir}/${item.target}` : item.target,
    }));
  });
}

/** 包含它的各级文件夹，最近的在前：`a/b/c.mp4` → `a/b/`、`a/` */
function ancestorFolders(source: string): string[] {
  const out: string[] = [];
  for (let i = source.lastIndexOf('/', source.length - 2); i >= 0; i = source.lastIndexOf('/', i - 1)) out.push(source.slice(0, i + 1));
  return out;
}

/**
 * 每一项在交付目录里的相对路径。两个文件得到同一个路径时标成有问题；
 * 文件夹展开后才知道会不会重名，由服务端在发布前检查。
 */
export function planPublish(items: PublishItem[]): PublishPlanItem[] {
  const base = deliveryBase(items.map((i) => i.source));
  const bySource = new Map(items.map((i) => [i.source, i]));
  const original = (source: string) => source.slice(base.length).replace(/\/$/, '');
  const targets = new Map<string, string | null>();
  /** null：这一项自己写的路径无效 */
  const targetOf = (item: PublishItem): string | null => {
    const known = targets.get(item.source);
    if (known !== undefined) return known;
    let target: string | null;
    if (item.target !== undefined) {
      target = normalizeTarget(item.target);
    } else {
      const parent = ancestorFolders(item.source)
        .map((folder) => bySource.get(folder))
        .find((p) => p && !p.exclude);
      const up = parent ? targetOf(parent) : null;
      target = parent && up !== null ? `${up}/${item.source.slice(parent.source.length).replace(/\/$/, '')}` : original(item.source);
    }
    targets.set(item.source, target);
    return target;
  };
  const plan = items.map((item): PublishPlanItem => {
    const result = { source: item.source, original: original(item.source) };
    if (item.exclude) return { ...result, target: result.original, exclude: true };
    const target = targetOf(item);
    return target === null ? { ...result, target: item.target ?? '', problem: '路径无效' } : { ...result, target };
  });
  const isFile = (p: PublishPlanItem) => !p.problem && !p.exclude && !p.source.endsWith('/');
  const files = new Map<string, number>();
  for (const p of plan) if (isFile(p)) files.set(p.target, (files.get(p.target) ?? 0) + 1);
  for (const p of plan) if (isFile(p) && files.get(p.target)! > 1) p.problem = '和另一个文件重名';
  return plan;
}

/** 需要列出内容的文件夹：不在别的选中文件夹里面的那些，里面的项都从它的内容里来 */
export function foldersToList(plan: PublishPlanItem[]): string[] {
  const folders = new Set(plan.filter((p) => p.source.endsWith('/')).map((p) => p.source));
  return [...folders].filter((folder) => !ancestorFolders(folder).some((a) => folders.has(a)));
}

export class PublishError extends Error {}

/**
 * 展开成"从哪复制到哪"的清单。contents 是 foldersToList 里每个文件夹的全部文件。
 * 每个文件由包含它的最具体的一项决定：自己那一项，否则最近的上级文件夹；那一项是 exclude 就不发布。
 * 两个不同的源得到同一个目标时抛出 PublishError。
 */
export function publishPairs(plan: PublishPlanItem[], prefix: string, contents: Map<string, string[]>): { from: string; to: string }[] {
  const items = new Map<string, PublishPlanItem>();
  for (const p of plan) {
    if (p.problem) throw new PublishError(`${p.source}：${p.problem}`);
    items.set(p.source, p);
  }
  const sourceOf = new Map<string, string>();
  const place = (key: string) => {
    const own = items.get(key);
    const item =
      own ??
      ancestorFolders(key)
        .map((folder) => items.get(folder))
        .find(Boolean);
    if (!item || item.exclude) return;
    const to = own ? prefix + item.target : `${prefix}${item.target}/${key.slice(item.source.length)}`;
    const other = sourceOf.get(to);
    if (other !== undefined && other !== key) throw new PublishError(`${other} 和 ${key} 都会发布成 ${to}`);
    sourceOf.set(to, key);
  };
  for (const p of plan) {
    if (!p.source.endsWith('/')) place(p.source);
    else for (const key of contents.get(p.source) ?? []) place(key);
  }
  return [...sourceOf].map(([to, from]) => ({ from, to }));
}

export function defaultDeliveryPrefix(now = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `delivery/${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}/`;
}
