import type { Tags } from './types';

/** 选中它表示"没有这个标签"。OSS 标签值不允许控制字符，所以不会和真实值冲突 */
export const MISSING = '\u0000';

/** 每个键选中的值：同一个键内是"或"，不同键之间是"且" */
export type TagFilter = Record<string, string[]>;

export interface TagQuery {
  filter: TagFilter;
  /** 只要完全没有标签的文件 */
  untagged: boolean;
}

export const EMPTY_TAG_QUERY: TagQuery = { filter: {}, untagged: false };

export function isTagQueryActive(q: TagQuery): boolean {
  return q.untagged || Object.values(q.filter).some((v) => v.length > 0);
}

function keyMatches(tags: Tags, key: string, values: string[]): boolean {
  const v = tags[key];
  return values.some((x) => (x === MISSING ? v === undefined : v === x));
}

export function matchTags(tags: Tags, q: TagQuery): boolean {
  if (q.untagged && Object.keys(tags).length > 0) return false;
  for (const [key, values] of Object.entries(q.filter)) {
    if (values.length > 0 && !keyMatches(tags, key, values)) return false;
  }
  return true;
}

/** 切换一个键的某个值；值列表为空时去掉这个键 */
export function toggleTagValue(q: TagQuery, key: string, value: string): TagQuery {
  const current = q.filter[key] ?? [];
  const next = current.includes(value) ? current.filter((v) => v !== value) : [...current, value];
  const filter = { ...q.filter };
  if (next.length > 0) filter[key] = next;
  else delete filter[key];
  return { ...q, filter };
}

export interface FacetValue {
  value: string;
  count: number;
}

export interface Facet {
  key: string;
  /** 参与统计的文件数（满足其它键的条件） */
  scope: number;
  values: FacetValue[];
  /** 没有这个键的文件数 */
  missing: number;
}

export interface Facets {
  facets: Facet[];
  /** 满足全部标签条件、而且完全没有标签的文件数 */
  untagged: number;
  /** 满足全部标签条件的文件数 */
  matched: number;
}

const collator = new Intl.Collator('zh-CN', { numeric: true });

/**
 * 标签分布。每个键的计数只看"满足其它键条件"的文件，这样在同一个键里多选时，
 * 其余的值仍然显示各自有多少，不会因为已经选了一个而变成 0。
 * 键按 order 里的顺序在前、其余按名称排序；值按名称排序。顺序不随计数变化，加载过程中不会跳动。
 */
export function buildFacets(all: Tags[], q: TagQuery, order: string[] = []): Facets {
  const active = Object.entries(q.filter).filter(([, v]) => v.length > 0);
  const counts = new Map<string, { scope: number; values: Map<string, number> }>();
  const bucketFor = (key: string) => {
    let b = counts.get(key);
    if (!b) counts.set(key, (b = { scope: 0, values: new Map() }));
    return b;
  };
  for (const [key] of active) bucketFor(key);

  let untagged = 0;
  let matched = 0;
  // 先统计有哪些键，再按行累加
  for (const tags of all) for (const key of Object.keys(tags)) bucketFor(key);
  const keys = [...counts.keys()];

  for (const tags of all) {
    if (q.untagged && Object.keys(tags).length > 0) continue;
    let failed: string | null = null;
    let failures = 0;
    for (const [key, values] of active) {
      if (!keyMatches(tags, key, values)) {
        failures++;
        failed = key;
        if (failures > 1) break;
      }
    }
    if (failures > 1) continue;
    if (failures === 0) {
      matched++;
      if (Object.keys(tags).length === 0) untagged++;
      for (const key of keys) addRow(bucketFor(key), tags[key]);
    } else {
      // 只差这一个键的条件：只计入这个键的分布
      addRow(bucketFor(failed!), tags[failed!]);
    }
  }

  const rank = (k: string) => {
    const i = order.indexOf(k);
    return i < 0 ? order.length : i;
  };
  const facets = keys
    .sort((a, b) => rank(a) - rank(b) || collator.compare(a, b))
    .map((key) => {
      const b = counts.get(key)!;
      const values = [...b.values].map(([value, count]) => ({ value, count })).sort((x, y) => collator.compare(x.value, y.value));
      const present = values.reduce((n, v) => n + v.count, 0);
      return { key, scope: b.scope, values, missing: b.scope - present };
    });
  return { facets, untagged, matched };
}

function addRow(b: { scope: number; values: Map<string, number> }, value: string | undefined): void {
  b.scope++;
  if (value !== undefined) b.values.set(value, (b.values.get(value) ?? 0) + 1);
}
