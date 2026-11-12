import type { ListFilter, MatchMode, ObjectItem } from './types';

export function splitKey(key: string): { dir: string; name: string } {
  const i = key.lastIndexOf('/');
  return i < 0 ? { dir: '', name: key } : { dir: key.slice(0, i), name: key.slice(i + 1) };
}

export function extOf(name: string): string {
  const i = name.lastIndexOf('.');
  return i <= 0 ? '' : name.slice(i + 1).toLowerCase();
}

/** 把用户输入（逗号或换行分隔）拆成模式列表 */
export function parsePatterns(input: string, mode: MatchMode): string[] {
  const parts = mode === 'regex' ? input.split('\n') : input.split(/[\n,，]/);
  return parts.map((p) => p.trim()).filter(Boolean);
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function globToRegex(glob: string): RegExp {
  let out = '';
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i]!;
    if (ch === '*') {
      if (glob[i + 1] === '*') {
        out += '.*';
        i++;
        if (glob[i + 1] === '/') i++;
      } else {
        out += '[^/]*';
      }
    } else if (ch === '?') {
      out += '[^/]';
    } else if (ch === '[' && glob.indexOf(']', i + 2) > 0) {
      const end = glob.indexOf(']', i + 2);
      const body = glob.slice(i + 1, end).replace(/\\/g, '\\\\');
      out += `[${body.startsWith('!') ? `^${body.slice(1)}` : body}]`;
      i = end;
    } else {
      out += escapeRegex(ch);
    }
  }
  return new RegExp(`^${out}$`, 'i');
}

type Matcher = (value: string) => boolean;

function compileOne(pattern: string, mode: MatchMode): Matcher {
  if (mode === 'regex') {
    const re = new RegExp(pattern);
    return (v) => re.test(v);
  }
  if (mode === 'glob') {
    const re = globToRegex(pattern);
    return (v) => re.test(v);
  }
  const needle = pattern.toLowerCase();
  return (v) => v.toLowerCase().includes(needle);
}

function compileGroup(patterns: string[], mode: MatchMode): Matcher {
  const include: Matcher[] = [];
  const exclude: Matcher[] = [];
  for (const raw of patterns) {
    if (mode !== 'regex' && raw.startsWith('!') && raw.length > 1) exclude.push(compileOne(raw.slice(1), mode));
    else include.push(compileOne(raw, mode));
  }
  return (v) => {
    if (exclude.some((m) => m(v))) return false;
    return include.length === 0 || include.some((m) => m(v));
  };
}

/** 编译筛选条件；正则非法时抛出 SyntaxError */
export function compileFilter(filter: ListFilter | undefined): (obj: ObjectItem) => boolean {
  if (!filter) return () => true;
  const matchPath = compileGroup(filter.pathPatterns, filter.mode);
  const matchName = compileGroup(filter.namePatterns, filter.mode);
  const exts = new Set(filter.exts);
  const from = filter.from ? Date.parse(filter.from) : null;
  const to = filter.to ? Date.parse(filter.to) : null;
  return (obj) => {
    const { dir, name } = splitKey(obj.key);
    if (exts.size > 0 && !exts.has(extOf(name))) return false;
    if (!matchName(name) || !matchPath(dir)) return false;
    if (from !== null || to !== null) {
      const t = Date.parse(obj.lastModified);
      if (from !== null && t < from) return false;
      if (to !== null && t > to) return false;
    }
    return true;
  };
}

export function isFilterActive(filter: ListFilter): boolean {
  return (
    filter.pathPatterns.length > 0 ||
    filter.namePatterns.length > 0 ||
    filter.exts.length > 0 ||
    Boolean(filter.from) ||
    Boolean(filter.to)
  );
}
