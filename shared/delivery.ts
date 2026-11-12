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

/**
 * 交付时要去掉的共同目录。选中的文件夹按它自己的路径参与计算，
 * 所以只选一个文件夹 `raw/a/` 时去掉的是 `raw/`，交付目录里仍然有 `a/`。
 */
export function deliveryBase(files: string[], folders: string[]): string {
  return commonDir([...files, ...folders.map((f) => f.replace(/\/$/, ''))]);
}

/** 去掉共同目录后放进交付目录，保留其余的目录结构，所以不会重名 */
export function deliveryTargets(keys: string[], prefix: string, base = commonDir(keys)): { from: string; to: string }[] {
  return keys.map((from) => ({ from, to: prefix + from.slice(base.length) }));
}

export function defaultDeliveryPrefix(now = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `delivery/${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}/`;
}
