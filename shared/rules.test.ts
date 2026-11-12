import { describe, expect, it } from 'vitest';
import { renderDeliveryPage } from './delivery-page';
import { commonDir, deliveryBase, deliveryTargets, normalizeDeliveryPrefix } from './delivery';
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
    expect(deliveryTargets(['raw/d1/k/a.mp4', 'raw/d2/o/b.mp4'], 'delivery/b1/')).toEqual([
      { from: 'raw/d1/k/a.mp4', to: 'delivery/b1/d1/k/a.mp4' },
      { from: 'raw/d2/o/b.mp4', to: 'delivery/b1/d2/o/b.mp4' },
    ]);
  });

  it('keeps the name of a selected folder', () => {
    expect(deliveryBase([], ['raw/2026-11-07/warehouse/'])).toBe('raw/2026-11-07/');
    expect(deliveryBase(['raw/a/x.mp4'], ['raw/a/sub/'])).toBe('raw/a/');
    const base = deliveryBase([], ['raw/a/w/']);
    expect(deliveryTargets(['raw/a/w/t/1.mp4'], 'delivery/b/', base)).toEqual([{ from: 'raw/a/w/t/1.mp4', to: 'delivery/b/w/t/1.mp4' }]);
  });
});

describe('delivery page', () => {
  it('escapes paths and keeps script data inert', () => {
    const html = renderDeliveryPage('b<1>', [{ path: '<img src=x onerror=alert(1)>.mp4', size: 2048, url: 'https://x/a?b=1&c="</script>' }], '2026-11-19T00:00:00.000Z');
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;.mp4');
    expect(html).toContain('href="https://x/a?b=1&amp;c=&quot;&lt;/script&gt;"');
    expect(html.match(/<\/script>/g)).toHaveLength(1);
    expect(html).toContain('2.0 KB');
  });
});
