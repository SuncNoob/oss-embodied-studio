import { describe, expect, it } from 'vitest';
import { EMPTY_TAG_QUERY, MISSING, buildFacets, matchTags, toggleTagValue } from './tag-filter';
import type { TagQuery } from './tag-filter';
import type { Tags } from './types';

const rows: Tags[] = [
  { task: 'pick', scene: 'kitchen' },
  { task: 'pick', scene: 'office' },
  { task: 'pour', scene: 'kitchen' },
  { scene: 'kitchen' },
  {},
];

describe('tag filter', () => {
  it('ORs values within a key and ANDs across keys', () => {
    const q: TagQuery = { filter: { task: ['pick', 'pour'], scene: ['kitchen'] }, untagged: false };
    expect(rows.filter((r) => matchTags(r, q))).toEqual([rows[0], rows[2]]);
  });

  it('matches a missing key and untagged files', () => {
    expect(rows.filter((r) => matchTags(r, { filter: { task: [MISSING] }, untagged: false }))).toEqual([rows[3], rows[4]]);
    expect(rows.filter((r) => matchTags(r, { ...EMPTY_TAG_QUERY, untagged: true }))).toEqual([rows[4]]);
  });

  it('toggles values and drops empty keys', () => {
    const q = toggleTagValue(EMPTY_TAG_QUERY, 'task', 'pick');
    expect(q.filter).toEqual({ task: ['pick'] });
    expect(toggleTagValue(q, 'task', 'pick').filter).toEqual({});
  });
});

describe('facets', () => {
  it('counts every file when nothing is selected', () => {
    const { facets, matched, untagged } = buildFacets(rows, EMPTY_TAG_QUERY, ['task']);
    expect(facets.map((f) => f.key)).toEqual(['task', 'scene']);
    expect(facets[0]).toEqual({ key: 'task', scope: 5, values: [{ value: 'pick', count: 2 }, { value: 'pour', count: 1 }], missing: 2 });
    expect(matched).toBe(5);
    expect(untagged).toBe(1);
  });

  it('keeps sibling values countable while a key is selected', () => {
    const q = toggleTagValue(EMPTY_TAG_QUERY, 'task', 'pick');
    const { facets, matched } = buildFacets(rows, q);
    const task = facets.find((f) => f.key === 'task')!;
    const scene = facets.find((f) => f.key === 'scene')!;
    // task 的分布不受 task 自己的选择影响
    expect(task.values).toEqual([{ value: 'pick', count: 2 }, { value: 'pour', count: 1 }]);
    // scene 只统计 task=pick 的文件
    expect(scene.values).toEqual([{ value: 'kitchen', count: 1 }, { value: 'office', count: 1 }]);
    expect(matched).toBe(2);
  });

  it('keeps a selected key visible even with no loaded matches', () => {
    const { facets } = buildFacets([], toggleTagValue(EMPTY_TAG_QUERY, 'robot', 'ur5e'));
    expect(facets.map((f) => f.key)).toEqual(['robot']);
  });
});
