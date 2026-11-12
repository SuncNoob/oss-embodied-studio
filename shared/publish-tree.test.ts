import { describe, expect, it } from 'vitest';
import { planPublish, publishPairs } from './delivery';
import { buildTree, resolveTree, toggleInclude } from './publish-tree';
import type { TreeState } from './publish-tree';

const keys = ['raw/d1/cam/1.mp4', 'raw/d1/cam/2.mp4', 'raw/d1/imu/1.csv', 'raw/d1/notes.txt'];
const contents = new Map([['raw/d1/', keys.map((key) => ({ key, size: 10 }))]]);
const tree = buildTree(
  [
    { source: 'raw/d1/', size: 0 },
    { source: 'raw/top.txt', size: 5 },
  ],
  contents,
);
const EMPTY: TreeState = { renames: {}, include: {} };

/** 对话框提交的 items 经过服务端同样的两步后，实际复制的清单 */
function published(state: TreeState): Record<string, string> {
  const { items } = resolveTree(tree, state);
  const pairs = publishPairs(planPublish(items), 'out/', new Map([['raw/d1/', keys]]));
  return Object.fromEntries(pairs.map((p) => [p.from, p.to]));
}

describe('publish tree', () => {
  it('lists folders first and keeps every level', () => {
    const [d1, top] = tree;
    expect(d1!.name).toBe('d1');
    expect(d1!.children.map((c) => c.name)).toEqual(['cam', 'imu', 'notes.txt']);
    expect(d1!.children[0]!.children.map((c) => [c.source, c.depth])).toEqual([
      ['raw/d1/cam/1.mp4', 2],
      ['raw/d1/cam/2.mp4', 2],
    ]);
    expect(top!.name).toBe('top.txt');
  });

  it('selects everything by default and submits only the selected roots', () => {
    const { items, files, size, rows } = resolveTree(tree, EMPTY);
    expect(items).toEqual([
      { source: 'raw/d1/', target: 'd1' },
      { source: 'raw/top.txt', target: 'top.txt' },
    ]);
    expect([files, size]).toEqual([5, 45]);
    expect([...rows.values()].every((r) => r.check === 'on' && !r.changed && !r.problem)).toBe(true);
    expect(published(EMPTY)).toEqual({
      'raw/d1/cam/1.mp4': 'out/d1/cam/1.mp4',
      'raw/d1/cam/2.mp4': 'out/d1/cam/2.mp4',
      'raw/d1/imu/1.csv': 'out/d1/imu/1.csv',
      'raw/d1/notes.txt': 'out/d1/notes.txt',
      'raw/top.txt': 'out/top.txt',
    });
  });

  it('renames a folder, a sub-folder and a file inside it', () => {
    const state: TreeState = { renames: { 'raw/d1/': 'kitchen', 'raw/d1/cam/': 'video', 'raw/d1/cam/2.mp4': 'second.mp4' }, include: {} };
    expect(resolveTree(tree, state).rows.get('raw/d1/cam/2.mp4')!.target).toBe('kitchen/video/second.mp4');
    expect(published(state)).toEqual({
      'raw/d1/cam/1.mp4': 'out/kitchen/video/1.mp4',
      'raw/d1/cam/2.mp4': 'out/kitchen/video/second.mp4',
      'raw/d1/imu/1.csv': 'out/kitchen/imu/1.csv',
      'raw/d1/notes.txt': 'out/kitchen/notes.txt',
      'raw/top.txt': 'out/top.txt',
    });
  });

  it('leaves out unchecked rows and shows the folder as partly selected', () => {
    let state = toggleInclude(EMPTY, 'raw/d1/imu/', false);
    state = toggleInclude(state, 'raw/d1/cam/1.mp4', false);
    const { rows, files } = resolveTree(tree, state);
    expect(files).toBe(3);
    expect([rows.get('raw/d1/')!.check, rows.get('raw/d1/imu/')!.check, rows.get('raw/d1/cam/')!.check]).toEqual(['mixed', 'off', 'mixed']);
    expect(Object.keys(published(state)).sort()).toEqual(['raw/d1/cam/2.mp4', 'raw/d1/notes.txt', 'raw/top.txt']);
  });

  it('publishes only what is re-checked inside an unchecked folder', () => {
    let state = toggleInclude(EMPTY, 'raw/d1/', false);
    state = toggleInclude(state, 'raw/top.txt', false);
    expect(resolveTree(tree, state).items).toEqual([]);
    state = toggleInclude(state, 'raw/d1/cam/', true);
    state = { ...state, renames: { 'raw/d1/cam/': 'video' } };
    expect(published(state)).toEqual({ 'raw/d1/cam/1.mp4': 'out/d1/video/1.mp4', 'raw/d1/cam/2.mp4': 'out/d1/video/2.mp4' });
    // 重新勾选整个文件夹时，里面各行的记录清掉
    expect(toggleInclude(state, 'raw/d1/', true).include).toEqual({ 'raw/d1/': true, 'raw/top.txt': false });
  });

  it('flags invalid names and files that end up with the same name', () => {
    const bad = resolveTree(tree, { renames: { 'raw/d1/cam/': '..', 'raw/d1/notes.txt': 'imu/1.csv' }, include: {} });
    expect(bad.rows.get('raw/d1/cam/')!.problem).toBe('名字无效');
    expect(bad.rows.get('raw/d1/notes.txt')!.problem).toBe('和另一个文件重名');
    expect(bad.rows.get('raw/d1/imu/1.csv')!.problem).toBe('和另一个文件重名');
    // 没勾选的行名字无效不算问题
    const off = resolveTree(tree, { renames: { 'raw/d1/cam/': '..' }, include: { 'raw/d1/cam/': false } });
    expect([...off.rows.values()].some((r) => r.problem)).toBe(false);
  });
});
