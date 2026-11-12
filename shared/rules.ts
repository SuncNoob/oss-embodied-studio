import { splitKey } from './filters';
import type { Tags } from './types';

export type RenameScope = 'name' | 'path';

export type RenameRule =
  | { type: 'clean'; style: 'snake' | 'kebab'; scope: RenameScope }
  | { type: 'template'; template: string; scope: RenameScope }
  | { type: 'regex'; pattern: string; flags: string; replacement: string; scope: RenameScope };

export interface SavedRule {
  id: string;
  name: string;
  description?: string;
  builtin?: boolean;
  rule: RenameRule;
}

export interface RenameInput {
  key: string;
  lastModified: string;
  size: number;
  tags?: Tags;
}

export interface RenamePlanItem {
  from: string;
  to: string;
  status: 'ok' | 'unchanged' | 'invalid' | 'conflict';
  reason?: string;
}

export interface PlanOptions {
  seqStart?: number;
  /** bucket 里已知存在的 key，用来发现"目标已存在" */
  existingKeys?: Iterable<string>;
  /** 日期占位符按 UTC 格式化（默认按本地时区） */
  utc?: boolean;
}

export class RuleError extends Error {}

export const BUILTIN_RULES: SavedRule[] = [
  {
    id: 'builtin:snake',
    name: 'snake_case 清洗',
    description: '小写，空格和符号统一成下划线，扩展名小写',
    builtin: true,
    rule: { type: 'clean', style: 'snake', scope: 'name' },
  },
  {
    id: 'builtin:kebab',
    name: 'kebab-case 清洗',
    description: '小写，空格和符号统一成连字符',
    builtin: true,
    rule: { type: 'clean', style: 'kebab', scope: 'name' },
  },
  {
    id: 'builtin:episode',
    name: 'Episode 序号',
    description: '每个目录内按自然顺序编号，同名不同扩展名的文件共用序号',
    builtin: true,
    rule: { type: 'template', template: 'episode_{seq:6}{ext}', scope: 'name' },
  },
  {
    id: 'builtin:date',
    name: '日期前缀',
    description: '修改日期 + 清洗后的原文件名',
    builtin: true,
    rule: { type: 'template', template: '{date:YYYYMMDD}_{stem|snake}{ext}', scope: 'name' },
  },
  {
    id: 'builtin:parent-seq',
    name: '目录名 + 序号',
    description: '用所在目录名做前缀',
    builtin: true,
    rule: { type: 'template', template: '{parent|snake}_{seq:4}{ext}', scope: 'name' },
  },
  {
    id: 'builtin:dataset',
    name: '具身数据集结构',
    description: '按 task / robot 标签和日期归档到子目录',
    builtin: true,
    rule: {
      type: 'template',
      template: '{tag:task=untagged|snake}/{tag:robot=unknown|snake}/{date:YYYYMMDD}/episode_{seq:6}{ext}',
      scope: 'name',
    },
  },
  {
    id: 'builtin:strip',
    name: '去掉空格和括号（正则）',
    description: '空白、中英文括号替换为下划线',
    builtin: true,
    rule: { type: 'regex', pattern: '[\\s()（）\\[\\]【】]+', flags: 'g', replacement: '_', scope: 'name' },
  },
];

export const TEMPLATE_TOKENS: { token: string; label: string }[] = [
  { token: '{stem}', label: '文件名（不含扩展名）' },
  { token: '{ext}', label: '扩展名（含点，小写）' },
  { token: '{parent}', label: '所在目录名' },
  { token: '{dir}', label: '完整目录路径' },
  { token: '{seq:6}', label: '序号，补零到 6 位' },
  { token: '{date:YYYYMMDD}', label: '修改时间' },
  { token: '{tag:task=unknown}', label: '标签值，缺失时用默认值' },
  { token: '|snake', label: '后缀过滤器：snake / kebab / lower / upper' },
];

const DOUBLE_EXT = /\.tar\.(gz|bz2|xz|zst)$/i;

export function splitName(name: string): { stem: string; ext: string } {
  const double = DOUBLE_EXT.exec(name);
  if (double && double.index > 0) return { stem: name.slice(0, double.index), ext: double[0].toLowerCase() };
  const i = name.lastIndexOf('.');
  if (i <= 0) return { stem: name, ext: '' };
  return { stem: name.slice(0, i), ext: name.slice(i).toLowerCase() };
}

export function toCase(input: string, sep: '_' | '-'): string {
  return input
    .normalize('NFKC')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .toLowerCase()
    .replace(/ +/g, sep);
}

const FILTERS: Record<string, (s: string) => string> = {
  snake: (s) => toCase(s, '_'),
  kebab: (s) => toCase(s, '-'),
  lower: (s) => s.toLowerCase(),
  upper: (s) => s.toUpperCase(),
};

function pad(n: number, width: number): string {
  return String(n).padStart(width, '0');
}

export function formatDate(iso: string, format: string, utc = false): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const parts: Record<string, string> = utc
    ? {
        YYYY: pad(d.getUTCFullYear(), 4),
        MM: pad(d.getUTCMonth() + 1, 2),
        DD: pad(d.getUTCDate(), 2),
        HH: pad(d.getUTCHours(), 2),
        mm: pad(d.getUTCMinutes(), 2),
        ss: pad(d.getUTCSeconds(), 2),
      }
    : {
        YYYY: pad(d.getFullYear(), 4),
        MM: pad(d.getMonth() + 1, 2),
        DD: pad(d.getDate(), 2),
        HH: pad(d.getHours(), 2),
        mm: pad(d.getMinutes(), 2),
        ss: pad(d.getSeconds(), 2),
      };
  return format.replace(/YYYY|MM|DD|HH|mm|ss/g, (t) => parts[t]!);
}

const TOKEN = /\{([a-z]+)(?::([^{}=|]*))?(?:=([^{}|]*))?((?:\|[a-z]+)*)\}/g;
const SEQ_MARK = '\u0000';
const SEQ_PLACEHOLDER = /\u0000(\d+)\u0000/g;

function renderTemplate(template: string, item: RenameInput, utc: boolean): string {
  const { dir, name } = splitKey(item.key);
  const { stem, ext } = splitName(name);
  return template.replace(TOKEN, (_m, token: string, arg: string | undefined, fallback: string | undefined, filters: string) => {
    let value: string;
    switch (token) {
      case 'stem':
        value = stem;
        break;
      case 'ext':
        value = ext;
        break;
      case 'name':
        value = name;
        break;
      case 'dir':
        value = dir;
        break;
      case 'parent':
        value = dir.slice(dir.lastIndexOf('/') + 1);
        break;
      case 'size':
        value = String(item.size);
        break;
      case 'date':
        value = formatDate(item.lastModified, arg || 'YYYYMMDD', utc);
        break;
      case 'tag':
        if (!arg) throw new RuleError('{tag} 需要写成 {tag:键名}');
        value = item.tags?.[arg] ?? '';
        break;
      case 'seq': {
        const width = arg ? Number(arg) : 4;
        if (!Number.isInteger(width) || width < 1 || width > 12) throw new RuleError('{seq:N} 的位数要在 1 到 12 之间');
        return `${SEQ_MARK}${width}${SEQ_MARK}`;
      }
      default:
        throw new RuleError(`未知占位符 {${token}}`);
    }
    if (!value && fallback !== undefined) value = fallback;
    for (const f of filters.split('|').filter(Boolean)) {
      const fn = FILTERS[f];
      if (!fn) throw new RuleError(`未知过滤器 |${f}`);
      value = fn(value);
    }
    return value;
  });
}

function cleanName(name: string, sep: '_' | '-'): string {
  const { stem, ext } = splitName(name);
  const cleaned = toCase(stem, sep);
  return cleaned ? cleaned + ext : '';
}

function joinKey(dir: string, name: string): string {
  return dir ? `${dir}/${name}` : name;
}

function normalizeKey(key: string): string {
  return key.replace(/\/{2,}/g, '/').replace(/^\/+/, '');
}

export function invalidKeyReason(key: string): string | null {
  if (!key || key.endsWith('/')) return '文件名为空';
  if (key.split('/').some((seg) => seg === '.' || seg === '..')) return '路径不能包含 . 或 ..';
  if (/[\r\n]/.test(key)) return '不能包含换行';
  if (new TextEncoder().encode(key).length > 1023) return '超过 OSS 的 1023 字节上限';
  return null;
}

const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

/** 把模板里的序号占位符替换成数字：按目标目录分组，同目录同名（不同扩展名）共用一个序号 */
function assignSequences(items: RenameInput[], rendered: string[], seqStart: number): string[] {
  const groups = new Map<string, number[]>();
  rendered.forEach((target, i) => {
    if (!target.includes(SEQ_MARK)) return;
    const dir = splitKey(target).dir;
    const list = groups.get(dir);
    if (list) list.push(i);
    else groups.set(dir, [i]);
  });
  const out = [...rendered];
  for (const indexes of groups.values()) {
    indexes.sort((a, b) => collator.compare(items[a]!.key, items[b]!.key));
    const seqByEpisode = new Map<string, number>();
    for (const i of indexes) {
      const { dir, name } = splitKey(items[i]!.key);
      const episode = `${dir}/${splitName(name).stem}`;
      let seq = seqByEpisode.get(episode);
      if (seq === undefined) {
        seq = seqStart + seqByEpisode.size;
        seqByEpisode.set(episode, seq);
      }
      const n = seq;
      out[i] = rendered[i]!.replace(SEQ_PLACEHOLDER, (_m, width: string) => pad(n, Number(width)));
    }
  }
  return out;
}

/** 根据规则算出每个文件的新 key。规则本身有问题（正则非法、未知占位符）时抛出 RuleError */
export function planRename(items: RenameInput[], rule: RenameRule, options: PlanOptions = {}): RenamePlanItem[] {
  const seqStart = options.seqStart ?? 1;
  let targets: string[];

  if (rule.type === 'clean') {
    const sep = rule.style === 'snake' ? '_' : '-';
    targets = items.map((item) => {
      const { dir, name } = splitKey(item.key);
      const cleanedDir =
        rule.scope === 'path'
          ? dir
              .split('/')
              .map((seg) => toCase(seg, sep) || seg)
              .join('/')
          : dir;
      const cleaned = cleanName(name, sep);
      return cleaned ? joinKey(cleanedDir, cleaned) : '';
    });
  } else if (rule.type === 'regex') {
    let re: RegExp;
    try {
      re = new RegExp(rule.pattern, rule.flags);
    } catch (err) {
      throw new RuleError(`正则表达式无效：${(err as Error).message}`);
    }
    if (!rule.pattern) throw new RuleError('请输入正则表达式');
    targets = items.map((item) => {
      if (rule.scope === 'path') return item.key.replace(re, rule.replacement);
      const { dir, name } = splitKey(item.key);
      const next = name.replace(re, rule.replacement);
      return next ? joinKey(dir, next) : '';
    });
  } else {
    if (!rule.template.trim()) throw new RuleError('请输入命名模板');
    const rendered = items.map((item) => {
      const out = renderTemplate(rule.template, item, options.utc ?? false);
      if (rule.scope === 'path' || !out) return out;
      return joinKey(splitKey(item.key).dir, out);
    });
    targets = assignSequences(items, rendered, seqStart);
  }

  const plan: RenamePlanItem[] = items.map((item, i) => {
    const to = normalizeKey(targets[i]!);
    const reason = invalidKeyReason(to);
    if (reason) return { from: item.key, to, status: 'invalid', reason };
    if (to === item.key) return { from: item.key, to, status: 'unchanged' };
    return { from: item.key, to, status: 'ok' };
  });

  const existing = new Set(options.existingKeys ?? []);
  const targetCount = new Map<string, number>();
  for (const p of plan) {
    if (p.status === 'ok') targetCount.set(p.to, (targetCount.get(p.to) ?? 0) + 1);
  }
  for (const p of plan) {
    if (p.status !== 'ok') continue;
    if ((targetCount.get(p.to) ?? 0) > 1) {
      p.status = 'conflict';
      p.reason = '多个文件会得到同一个名字';
    } else if (existing.has(p.to)) {
      p.status = 'conflict';
      p.reason = '目标已存在';
    }
  }
  return plan;
}
