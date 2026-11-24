import { describe, expect, it } from 'vitest';
import { assemblePublishItems, planPublish, publishPairs } from './delivery';

describe('assemblePublishItems', () => {
  const batches = [
    {
      session: 'EGO_CSX_228_20261112_191453',
      items: [
        { source: 'CSX_228/EGO_...191453/meta_A.json', target: 'ego/ego_meta.json' },
        { source: 'CSX_228/EGO_...191453/part0001/EGO_A_left.mp4', target: 'ego/ego_left_0001.mp4' },
      ],
    },
    {
      session: 'EGO_CSX_228_20261112_192012',
      items: [{ source: 'CSX_228/EGO_...192012/meta_B.json', target: 'ego/ego_meta.json' }],
    },
    {
      session: 'EGO_CSX_228_20261112_192615',
      items: [{ source: 'CSX_228/EGO_...192615/meta_C.json', target: 'ego/ego_meta.json' }],
    },
  ];

  it('给每项的 target 补上会话子目录，同名规范文件不再撞交付 key', () => {
    const items = assemblePublishItems(batches);
    expect(items).toHaveLength(4);
    expect(items[0]!.target).toBe('EGO_CSX_228_20261112_191453/ego/ego_meta.json');
    expect(items[2]!.target).toBe('EGO_CSX_228_20261112_192012/ego/ego_meta.json');
    expect(items[3]!.target).toBe('EGO_CSX_228_20261112_192615/ego/ego_meta.json');
    // 三个会话的 ego_meta 现在各自不同
    expect(new Set(items.filter((i) => i.target.endsWith('ego_meta.json')).map((i) => i.target)).size).toBe(3);
  });

  it('拼上交付根后，与规则层的 deliveryPrefix + target 完全一致', () => {
    const deliveryRoot = '长沙交付1124/';
    const items = assemblePublishItems(batches);
    const keys = items.map((i) => deliveryRoot + i.target);
    const expected = batches.flatMap((b) =>
      b.items.map((i) => `${deliveryRoot}${b.session}/${i.target}`),
    );
    expect(keys).toEqual(expected);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('和发布链路串起来：不补会话目录会重名，补了就不会', () => {
    const raw = batches.flatMap((b) => b.items);
    const badPlan = planPublish(raw);
    const badProblems = badPlan.filter((p) => p.problem === '和另一个文件重名');
    expect(badProblems.length).toBeGreaterThan(0);

    const good = assemblePublishItems(batches);
    const goodPlan = planPublish(good);
    expect(goodPlan.filter((p) => p.problem)).toHaveLength(0);
    const pairs = publishPairs(goodPlan, '长沙交付1124/', new Map());
    expect(pairs).toHaveLength(4);
    expect(new Set(pairs.map((p) => p.to)).size).toBe(4);
  });

  it('会话名含 ./.. 等非法段时不拼前缀，原样保留 target', () => {
    const items = assemblePublishItems([
      { session: '..', items: [{ source: 'a/meta.json', target: 'ego/ego_meta.json' }] },
      { session: '/abs', items: [{ source: 'b/meta.json', target: 'ego/ego_meta.json' }] },
    ]);
    expect(items.map((i) => i.target)).toEqual(['ego/ego_meta.json', 'ego/ego_meta.json']);
  });

  it('空批次返回空数组', () => {
    expect(assemblePublishItems([])).toEqual([]);
  });
});
