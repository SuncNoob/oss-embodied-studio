import { describe, expect, it } from 'vitest';
import { renderDeliveryPage } from './delivery-page';
import { GENERATED_DIR, PublishError, commonDir, deliveryBase, foldersToList, normalizeDeliveryPrefix, planPublish, publishPairs } from './delivery';
import { compileFilter, globToRegex, parsePatterns } from './filters';
import { BUILTIN_RULES, RuleError, planRename, splitName, toCase } from './rules';
import type { RenameInput, RenameRule } from './rules';
import type { ListFilter, ObjectItem } from './types';

const at = '2026-11-05T08:30:00.000Z';
const input = (key: string, tags?: Record<string, string>): RenameInput => ({ key, lastModified: at, size: 1, tags });
const targets = (items: RenameInput[], rule: RenameRule, existing?: string[]) =>
  planRename(items, rule, { utc: true, existingKeys: existing }).map((p) => p.to);

describe('toCase / splitName', () => {
  it('normalizes mixed names', () => {
    expect(toCase('PickCup Demo-01 (final)', '_')).toBe('pick_cup_demo_01_final');
    expect(toCase('HDF5Loader v2', '-')).toBe('hdf5-loader-v2');
    expect(toCase('抓取 杯子', '_')).toBe('抓取_杯子');
  });
  it('keeps double extensions together', () => {
    expect(splitName('run.tar.gz')).toEqual({ stem: 'run', ext: '.tar.gz' });
    expect(splitName('.hidden')).toEqual({ stem: '.hidden', ext: '' });
    expect(splitName('A.MP4')).toEqual({ stem: 'A', ext: '.mp4' });
  });
});

describe('planRename', () => {
  it('cleans file names and leaves directories alone', () => {
    expect(targets([input('Raw Data/Pick Cup (1).MP4')], { type: 'clean', style: 'snake', scope: 'name' })).toEqual([
      'Raw Data/pick_cup_1.mp4',
    ]);
    expect(targets([input('Raw Data/Pick Cup (1).MP4')], { type: 'clean', style: 'kebab', scope: 'path' })).toEqual([
      'raw-data/pick-cup-1.mp4',
    ]);
  });

  it('numbers per directory in natural order and shares a number across extensions', () => {
    const items = [
      input('a/take10.mp4'),
      input('a/take2.mp4'),
      input('a/take2.json'),
      input('b/x.hdf5'),
    ];
    expect(targets(items, { type: 'template', template: 'episode_{seq:6}{ext}', scope: 'name' })).toEqual([
      'a/episode_000002.mp4',
      'a/episode_000001.mp4',
      'a/episode_000001.json',
      'b/episode_000001.hdf5',
    ]);
  });

  it('renders dates, tags, defaults and filters', () => {
    const rule = BUILTIN_RULES.find((r) => r.id === 'builtin:dataset')!.rule;
    expect(
      targets([input('in/a.mp4', { task: 'Pick Cup', robot: 'franka' }), input('in/b.mp4')], rule),
    ).toEqual(['in/pick_cup/franka/20261105/episode_000001.mp4', 'in/untagged/unknown/20261105/episode_000001.mp4']);
  });

  it('applies regex replacement to the name or the whole path', () => {
    expect(
      targets([input('d/demo (3).bag')], {
        type: 'regex',
        pattern: '^.*?(\\d+)\\)?(\\.\\w+)$',
        flags: '',
        replacement: 'ep_$1$2',
        scope: 'name',
      }),
    ).toEqual(['d/ep_3.bag']);
    expect(
      targets([input('raw/x.bag')], { type: 'regex', pattern: '^raw/', flags: '', replacement: 'clean/', scope: 'path' }),
    ).toEqual(['clean/x.bag']);
  });

  it('flags duplicates, existing targets, unchanged and invalid results', () => {
    const plan = planRename(
      [input('a/One.txt'), input('a/one.TXT'), input('a/ok.txt'), input('a/Two.txt'), input('a/!!!.txt')],
      { type: 'clean', style: 'snake', scope: 'name' },
      { existingKeys: ['a/two.txt'] },
    );
    expect(plan.map((p) => p.status)).toEqual(['conflict', 'conflict', 'unchanged', 'conflict', 'invalid']);
    expect(plan[3]!.reason).toBe('目标已存在');
  });

  it('rejects broken rules', () => {
    expect(() => planRename([input('a')], { type: 'regex', pattern: '(', flags: '', replacement: '', scope: 'name' })).toThrow(
      RuleError,
    );
    expect(() => planRename([input('a')], { type: 'template', template: '{nope}', scope: 'name' })).toThrow(RuleError);
  });
});

describe('filters', () => {
  const obj = (key: string, lastModified = at): ObjectItem => ({ key, size: 1, lastModified });
  const base: ListFilter = { pathPatterns: [], namePatterns: [], mode: 'glob', exts: [] };

  it('splits batch patterns', () => {
    expect(parsePatterns('a*, b?\n!c', 'glob')).toEqual(['a*', 'b?', '!c']);
    expect(parsePatterns('a,b\nc', 'regex')).toEqual(['a,b', 'c']);
  });

  it('matches globs against names and directories', () => {
    expect(globToRegex('**/cam_*').test('raw/day1/cam_left')).toBe(true);
    expect(globToRegex('**/2026-11-0[45]').test('teleop/2026-11-04')).toBe(true);
    expect(globToRegex('**/2026-11-0[!45]').test('teleop/2026-11-04')).toBe(false);
    const match = compileFilter({ ...base, pathPatterns: ['raw/**'], namePatterns: ['*.mp4', '!*_tmp.mp4'] });
    expect(match(obj('raw/day1/a.mp4'))).toBe(true);
    expect(match(obj('raw/day1/a_tmp.mp4'))).toBe(false);
    expect(match(obj('clean/a.mp4'))).toBe(false);
  });

  it('filters by extension and time range', () => {
    const match = compileFilter({ ...base, exts: ['hdf5'], from: '2026-11-01T00:00:00Z', to: '2026-11-30T00:00:00Z' });
    expect(match(obj('a.HDF5'))).toBe(true);
    expect(match(obj('a.hdf5', '2026-10-01T00:00:00Z'))).toBe(false);
    expect(match(obj('a.mp4'))).toBe(false);
  });
});

describe('delivery', () => {
  it('normalizes the delivery prefix', () => {
    expect(normalizeDeliveryPrefix(' delivery//batch-1 ')).toBe('delivery/batch-1/');
    expect(normalizeDeliveryPrefix('/abs')).toBeNull();
    expect(normalizeDeliveryPrefix('a/../b')).toBeNull();
    expect(normalizeDeliveryPrefix('  ')).toBeNull();
  });

  it('keeps structure below the common directory', () => {
    expect(commonDir(['raw/a/x.mp4', 'raw/a/y.mp4'])).toBe('raw/a/');
    expect(commonDir(['raw/a/x.mp4', 'raw/ab/y.mp4'])).toBe('raw/');
    expect(commonDir(['x.mp4', 'raw/y.mp4'])).toBe('');
    expect(planPublish([{ source: 'raw/d1/k/a.mp4' }, { source: 'raw/d2/o/b.mp4' }]).map((p) => p.target)).toEqual(['d1/k/a.mp4', 'd2/o/b.mp4']);
  });

  it('keeps the name of a selected folder', () => {
    expect(deliveryBase(['raw/2026-11-07/warehouse/'])).toBe('raw/2026-11-07/');
    expect(deliveryBase(['raw/a/x.mp4', 'raw/a/sub/'])).toBe('raw/a/');
    const plan = planPublish([{ source: 'raw/a/w/' }]);
    expect(plan).toEqual([{ source: 'raw/a/w/', target: 'w', original: 'w' }]);
    expect(publishPairs(plan, 'delivery/b/', new Map([['raw/a/w/', ['raw/a/w/t/1.mp4']]]))).toEqual([
      { from: 'raw/a/w/t/1.mp4', to: 'delivery/b/w/t/1.mp4' },
    ]);
  });

  it('renames files and folders', () => {
    const plan = planPublish([
      { source: 'raw/day1/', target: 'kitchen/batch_01/' },
      { source: 'raw/notes.txt', target: 'README.txt' },
      { source: 'raw/keep.mp4' },
    ]);
    expect(plan.map((p) => p.target)).toEqual(['kitchen/batch_01', 'README.txt', 'keep.mp4']);
    expect(publishPairs(plan, 'd/', new Map([['raw/day1/', ['raw/day1/cam/1.mp4']]]))).toEqual([
      { from: 'raw/day1/cam/1.mp4', to: 'd/kitchen/batch_01/cam/1.mp4' },
      { from: 'raw/notes.txt', to: 'd/README.txt' },
      { from: 'raw/keep.mp4', to: 'd/keep.mp4' },
    ]);
  });

  it('rejects invalid and colliding targets', () => {
    const bad = planPublish([
      { source: 'a/1.mp4', target: '../x.mp4' },
      { source: 'a/2.mp4', target: ' ' },
      { source: 'a/3.mp4', target: '_download/x.mp4' },
      { source: 'a/4.mp4', target: 'same.mp4' },
      { source: 'a/5.mp4', target: 'same.mp4' },
    ]);
    expect(bad.map((p) => p.problem)).toEqual(['路径无效', '路径无效', '路径无效', '和另一个文件重名', '和另一个文件重名']);
    // 两个文件夹合并到同一个目录：里面有同名文件才算冲突
    const merged = planPublish([
      { source: 'a/d1/', target: 'all' },
      { source: 'a/d2/', target: 'all' },
    ]);
    expect(merged.every((p) => !p.problem)).toBe(true);
    const pairs = (d2: string) => publishPairs(merged, 'd/', new Map([['a/d1/', ['a/d1/1.mp4']], ['a/d2/', [d2]]]));
    expect(pairs('a/d2/2.mp4')).toHaveLength(2);
    expect(() => pairs('a/d2/1.mp4')).toThrow(PublishError);
    // 单独选中的文件又在选中的文件夹里：只复制一次
    const twice = planPublish([{ source: 'a/d1/' }, { source: 'a/d1/1.mp4' }]);
    expect(publishPairs(twice, 'd/', new Map([['a/d1/', ['a/d1/1.mp4']]]))).toEqual([{ from: 'a/d1/1.mp4', to: 'd/d1/1.mp4' }]);
  });

  it('lets a more specific item rename or exclude part of a folder', () => {
    const keys = ['raw/d1/cam/1.mp4', 'raw/d1/cam/2.mp4', 'raw/d1/imu/1.csv', 'raw/d1/notes.txt', 'raw/d1/_download/x.zip'];
    const plan = planPublish([
      { source: 'raw/d1/', target: 'kitchen' },
      { source: 'raw/d1/cam/', target: 'kitchen/video' },
      { source: 'raw/d1/cam/2.mp4', target: 'kitchen/video/second.mp4' },
      { source: 'raw/d1/imu/', exclude: true },
      { source: 'raw/d1/notes.txt' },
    ]);
    // 没写 target 的文件跟着它所在的文件夹走
    expect(plan.at(-1)!.target).toBe('kitchen/notes.txt');
    expect(foldersToList(plan)).toEqual(['raw/d1/']);
    const pairs = publishPairs(plan, 'd/', new Map([['raw/d1/', keys.filter((k) => !GENERATED_DIR.test(k))]]));
    expect(pairs.sort((a, b) => (a.to < b.to ? -1 : 1))).toEqual([
      { from: 'raw/d1/notes.txt', to: 'd/kitchen/notes.txt' },
      { from: 'raw/d1/cam/1.mp4', to: 'd/kitchen/video/1.mp4' },
      { from: 'raw/d1/cam/2.mp4', to: 'd/kitchen/video/second.mp4' },
    ]);
  });

  it('re-includes an item inside an excluded folder', () => {
    const plan = planPublish([
      { source: 'raw/d1/', exclude: true },
      { source: 'raw/d1/cam/1.mp4', target: 'only.mp4' },
      { source: 'raw/d1/imu/', target: 'imu' },
    ]);
    const pairs = publishPairs(plan, 'd/', new Map([['raw/d1/', ['raw/d1/cam/1.mp4', 'raw/d1/cam/2.mp4', 'raw/d1/imu/1.csv']]]));
    expect(pairs).toEqual([
      { from: 'raw/d1/cam/1.mp4', to: 'd/only.mp4' },
      { from: 'raw/d1/imu/1.csv', to: 'd/imu/1.csv' },
    ]);
  });
});

describe('delivery page', () => {
  it('escapes paths and keeps script data inert', () => {
    const html = renderDeliveryPage('b<1>', [{ path: '<img src=x onerror=alert(1)>.mp4', size: 2048, url: 'https://x/a?b=1&c="</script>' }], '2026-11-19T00:00:00.000Z');
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;.mp4');
    expect(html).toContain('href="https://x/a?b=1&amp;c=&quot;&lt;/script&gt;"');
    expect(html.match(/<\/script>/g)).toHaveLength(2);
    expect(html).toContain('2.0 KB');
  });

  it('embeds a machine-readable manifest', () => {
    const file = { path: 'kitchen/ep_1.mp4', size: 10, url: 'https://x/1?a=<b>', source: 'raw/1.mp4', tags: { qc: 'pass', task: 'pour' } };
    const html = renderDeliveryPage('batch', [file], '2026-11-19T00:00:00.000Z', { size: 99, url: 'https://x/z' });
    const json = /<script id="manifest" type="application\/json">(.*?)<\/script>/s.exec(html)![1]!;
    expect(JSON.parse(json)).toEqual({
      schema: 'oss-embodied-studio/delivery@1',
      name: 'batch',
      expiresAt: '2026-11-19T00:00:00.000Z',
      zip: { size: 99, url: 'https://x/z' },
      files: [file],
    });
  });
});
