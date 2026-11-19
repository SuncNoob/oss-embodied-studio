import { describe, expect, it } from 'vitest';
import {
  buildPlan, clipStartMs, digestOf, expectedRoles, pairWrist, parseIsoMs,
  roleTarget, siteScan, WINDOW_S, GAP_LIMIT_S,
  type OssObject, type WristClip, type MetaDoc, type ManifestDoc,
} from './assemble';

// 用内存数据复刻 skills/ego-assemble-rename-for-OSS/tests/e2e_test.py 的种子，
// 逐项对齐 Python skill 的行为（配对 / 命名 / R16 / digest / 分支）。

const SITE = '_ego_asm_selftest/';
const SA = 'EGO_TEST_20260924_100000';       // 双目 10:00:10
const SB = 'EGO_TEST_20260924_110000_4eyes'; // 四目 11:00:00
const SC = 'EGO_TEST_20260924_120000';       // 双目 12:00:00

interface Fixture {
  objects: OssObject[];
  texts: Map<string, string>;
}

function sessionFiles(device: 'EGO' | 'EGO-4B', part = 1): Record<string, string> {
  const pre = `${device}_SN_X`;
  const ptag = `part${String(part).padStart(4, '0')}`;
  const rel = (f: string) => `${ptag}/${f}`;
  const files: Record<string, string> = {
    audio: rel(`${pre}_audio_${ptag}.wav`),
    audio_pts: rel(`${pre}_audio_${ptag}_pts.csv`),
    imu: rel(`${pre}_imu_${ptag}.csv`),
    video_left: rel(`${pre}_camera_left_${ptag}.mp4`),
    video_left_pts: rel(`${pre}_camera_left_${ptag}_pts.csv`),
    video_right: rel(`${pre}_camera_right_${ptag}.mp4`),
    video_right_pts: rel(`${pre}_camera_right_${ptag}_pts.csv`),
  };
  if (device === 'EGO-4B') {
    files.video_left_side = rel(`${pre}_camera_left_side_${ptag}.mp4`);
    files.video_left_side_pts = rel(`${pre}_camera_left_side_${ptag}_pts.csv`);
    files.video_right_side = rel(`${pre}_camera_right_side_${ptag}.mp4`);
    files.video_right_side_pts = rel(`${pre}_camera_right_side_${ptag}_pts.csv`);
  }
  files.calibration_camera = `${pre}_calibration_camera.yaml`;
  files.calibration_imu = `${pre}_calibration_imu.yaml`;
  return files;
}

function addSession(fx: Fixture, name: string, device: 'EGO' | 'EGO-4B', start: string, durKey: string, dur: number) {
  const prefix = SITE + name + '/';
  const files = sessionFiles(device);
  const stats: Record<string, number> = {};
  const cams = device === 'EGO' ? ['left', 'right'] : ['left', 'right', 'left_side', 'right_side'];
  for (const c of cams) stats[`video_${c}_frame_count`] = 1350;
  stats.audio_frame_count = 4400;
  const meta: MetaDoc = {
    device: { name: device, serial_number: 'SN1' },
    recording: { start_time: start, end_time: '2026-09-24T23:59:00.000', [durKey]: dur, sn: 'SN1', status: 'ok' },
    statistics: stats,
    files,
  };
  const metaKey = prefix + `meta_${device}_SN_X_${name.slice(-6)}.json`;
  fx.objects.push({ key: metaKey, size: 200, lastModified: '' });
  fx.texts.set(metaKey, JSON.stringify(meta));
  for (const rel of Object.values(files)) fx.objects.push({ key: prefix + rel, size: 100, lastModified: '' });
  const upKey = prefix + '_upload_info.json';
  fx.objects.push({ key: upKey, size: 50, lastModified: '' });
  fx.texts.set(upKey, JSON.stringify({ session: name }));
  return { prefix, files, metaKey };
}

function addWrist(fx: Fixture, dirname: string, clips: [string, number][]) {
  const prefix = SITE + dirname + '/';
  const files: NonNullable<ManifestDoc['files']> = [];
  for (const [name, ms] of clips) {
    const key = prefix + name;
    fx.objects.push({ key, size: 1024, lastModified: '' });
    files.push({ name, relativePath: name, size: 1024, durationMs: ms, objectKey: key });
  }
  const manKey = prefix + '_manifest.json';
  fx.objects.push({ key: manKey, size: 300, lastModified: '' });
  const man: ManifestDoc = { wrist: 'wrist_' + dirname.split('_').pop(), files };
  fx.texts.set(manKey, JSON.stringify(man));
  return prefix;
}

function fixture(): Fixture {
  const fx: Fixture = { objects: [], texts: new Map() };
  addSession(fx, SA, 'EGO', '2026-09-24T10:00:10.000', 'camera_duration_sec', 90);
  addSession(fx, SB, 'EGO-4B', '2026-09-24T11:00:00.000', 'duration_sec', 30);
  addSession(fx, SC, 'EGO', '2026-09-24T12:00:00.000', 'camera_duration_sec', 30);
  addWrist(fx, 'Wrist_20260924_100500_left', [
    ['20260924100005_000001.MP4', 30000],  // Δ=-5s 窗口内
    ['20260924100135_000002.MP4', 30000],  // Δ=+85s 窗口内
    ['20260924100220_000003.MP4', 30000],  // Δ=+130s，gap=15s 补齐
    ['20260924103000_000004.MP4', 10000],  // 孤立
  ]);
  addWrist(fx, 'Wrist_20260924_100500_right', [
    ['DJI_20260924100003_0091_D.MP4', 95000], // Δ=-7s
    ['DJI_20260924104500_0095_D.MP4', 4000],  // 孤立
  ]);
  addWrist(fx, 'Wrist_20260924_120500_left', [
    ['20260924115955_000001.MP4', 30000], // Δ=-5s，只匹配 sess_c 左
  ]);
  addWrist(fx, 'Wrist_20260924_120500_right', [
    ['20260924121000_000001.MP4', 30000], // Δ=+600s 窗口外 -> 单侧
  ]);
  return fx;
}

const build = (fx: Fixture) => buildPlan({
  objects: fx.objects, sitePrefix: SITE, deliveryRoot: 'delivery/BKK/projOrbiTH/',
  readMeta: (k) => fx.texts.get(k) ?? '', readManifest: (k) => fx.texts.get(k) ?? '',
  createdAt: '2026-11-19T00:00:00.000Z',
});

describe('基础工具', () => {
  it('digestOf 与 Python hashlib 算法一致（含中文不转义、排序、紧凑 JSON）', () => {
    const digest = digestOf([
      { key: 'EGO_TEST_20260924_100000/part0001/left.mp4', size: 100, lastModified: '2026-09-24T10:00:00.000Z' },
      { key: '中文目录/标定.yaml', size: 25, lastModified: '' },
      { key: 'a.json', size: 3, lastModified: 'x' },
    ]);
    expect(digest).toBe('1225d6569ba201c0abd13648bfd0cb026b359204b4a1aca156d5c6e97c5d8e8f');
  });

  it('时间戳解析：14 位 basename / ISO（含 Z、含毫秒）', () => {
    expect(clipStartMs('DJI_20260924100003_0091_D.MP4')).toBe(parseIsoMs('2026-09-24T10:00:03.000'));
    expect(parseIsoMs('2026-09-24T10:00:10.000Z')).toBe(parseIsoMs('2026-09-24T10:00:10.000'));
    expect(clipStartMs('no-timestamp.MP4')).toBeNull();
  });
});

describe('命名与角色', () => {
  it('expectedRoles：EGO 9 角色 / EGO-4B 13 角色 / 未知设备 null', () => {
    expect(expectedRoles('EGO')?.size).toBe(9);
    expect(expectedRoles('EGO-4B')?.size).toBe(13);
    expect(expectedRoles('OTHER')).toBeNull();
  });

  it('roleTarget：视频按 part 补 4 位、音频/IMU 有段号编号、标定固定名', () => {
    expect(roleTarget('video_left', 'part0001/x_camera_left_part0001.mp4')).toBe('ego/ego_left_0001.mp4');
    expect(roleTarget('video_right_pts', 'part0002/x_camera_right_part0002_pts.csv')).toBe('ego/ego_right_0002_pts.csv');
    expect(roleTarget('video_left_side', 'part0001/x_side_part0001.mp4')).toBe('ego/ego_left_side_0001.mp4');
    // partNumber 只看 basename：真实源名 basename 内带 part0001 徽记
    expect(roleTarget('audio', 'part0001/x_audio_part0001.wav')).toBe('ego/ego_audio_0001.wav');
    expect(roleTarget('audio', 'x_audio.wav')).toBe('ego/ego_audio.wav');
    expect(roleTarget('imu', 'part0001/x_imu_part0001.csv')).toBe('ego/ego_imu_0001.csv');
    expect(roleTarget('calibration_camera', 'x_calibration_camera.yaml')).toBe('ego/ego_calibration_camera.yaml');
    expect(roleTarget('unknown', 'x')).toBeNull();
  });
});

describe('腕带配对（R4-R8）', () => {
  const mk = (name: string, durMs: number): WristClip => ({
    dir: 'd', name, objectKey: name, startMs: clipStartMs(name)!, durS: durMs / 1000,
  });
  const ego = parseIsoMs('2026-09-24T10:00:10.000')!;

  it('窗口内 + gap 补齐：左 3 段、右 1 段 -> 组装', () => {
    const clips = {
      left: [
        mk('20260924100005_a.MP4', 30000), mk('20260924100135_b.MP4', 30000),
        mk('20260924100220_c.MP4', 30000), mk('20260924103000_d.MP4', 10000),
      ],
      right: [mk('DJI_20260924100003_x.MP4', 95000), mk('DJI_20260924104500_y.MP4', 4000)],
    };
    const r = pairWrist(clips, ego);
    expect(r.branch).toBe('组装');
    expect(r.picked.left.map((c) => c.name)).toEqual([
      '20260924100005_a.MP4', '20260924100135_b.MP4', '20260924100220_c.MP4',
    ]);
    expect(r.picked.right.map((c) => c.name)).toEqual(['DJI_20260924100003_x.MP4']);
  });

  it('单侧命中 -> 两侧丢弃 + 告警 + 3.3', () => {
    const clips = {
      left: [mk('20260924115955_a.MP4', 30000)],
      right: [mk('20260924121000_b.MP4', 30000)],
    };
    const r = pairWrist(clips, parseIsoMs('2026-09-24T12:00:00.000')!);
    expect(r.branch).toBe('3.3');
    expect(r.picked.left).toHaveLength(0);
    expect(r.picked.right).toHaveLength(0);
    expect(r.warning).toContain('仅匹配到单侧');
  });

  it('两侧都无 -> 3.3 且不告警', () => {
    const r = pairWrist({ left: [], right: [] }, ego);
    expect(r.branch).toBe('3.3');
    expect(r.warning).toBeNull();
  });
});

describe('siteScan', () => {
  it('按站点根分出 3 会话 / 4 腕带目录', () => {
    const fx = fixture();
    const s = siteScan(fx.objects, SITE);
    expect(Object.keys(s.sessions).sort()).toEqual([SA, SB, SC].sort());
    expect(Object.keys(s.wristDirs)).toHaveLength(4);
    expect(s.strays).toHaveLength(0);
  });

  it('常量对齐 spec-v1 冻结值', () => {
    expect(WINDOW_S).toBe(90);
    expect(GAP_LIMIT_S).toBe(30);
  });
});

describe('buildPlan 全链路（对齐 CSX_228 e2e 场景）', () => {
  const fx = fixture();
  const res = build(fx);

  it('无阻塞，产出 3 个批次，site_digest 稳定', () => {
    expect(res.blocking).toEqual([]);
    expect(res.plan).not.toBeNull();
    expect(res.plan!.batches).toHaveLength(3);
    expect(res.plan!.siteDigest).toMatch(/^[0-9a-f]{64}$/);
    expect(res.plan!.siteDigest).toBe(digestOf(fx.objects));
  });

  it('会话 A（双目）配对成功：左右腕带段数与规范名', () => {
    const b = res.plan!.batches.find((x) => x.session === SA)!;
    expect(b.branch).toBe('组装');
    expect(b.device).toBe('EGO');
    const tgt = Object.fromEntries(b.items.map((i) => [i.source, i.target]));
    expect(tgt['ego/ego_meta.json']).toBeUndefined(); // target 作为 key 时不存在，下面按 target 集合断言
    const targets = b.items.map((i) => i.target);
    expect(targets).toContain('ego/ego_meta.json');
    expect(targets).toContain('ego/ego_left_0001.mp4');
    expect(targets).toContain('ego/ego_right_0001_pts.csv');
    expect(targets).toContain('ego/ego_imu_0001.csv');
    expect(targets).toContain('ego/ego_audio_0001.wav');
    expect(targets).toContain('ego/ego_calibration_camera.yaml');
    expect(targets.filter((t) => t.startsWith('wrist_left/')).sort()).toEqual(['wrist_left/1.MP4', 'wrist_left/2.MP4', 'wrist_left/3.MP4']);
    expect(targets.filter((t) => t.startsWith('wrist_right/'))).toEqual(['wrist_right/1.MP4']);
  });

  it('会话 B（四目 3.3）：无腕带匹配，13 角色齐全', () => {
    const b = res.plan!.batches.find((x) => x.session === SB)!;
    expect(b.branch).toBe('3.3');
    expect(b.device).toBe('EGO-4B');
    expect(b.items.filter((i) => i.role.startsWith('wrist_'))).toHaveLength(0);
    const targets = b.items.map((i) => i.target);
    expect(targets).toContain('ego/ego_left_side_0001.mp4');
    expect(targets).toContain('ego/ego_right_side_0001_pts.csv');
  });

  it('会话 C（单侧）: 两侧丢弃，只出 ego + 告警', () => {
    const b = res.plan!.batches.find((x) => x.session === SC)!;
    expect(b.branch).toBe('3.3');
    expect(b.items.filter((i) => i.role.startsWith('wrist_'))).toHaveLength(0);
    expect(b.warnings.some((w) => w.includes('仅匹配到单侧'))).toBe(true);
  });

  it('meta -> ego/ego_meta.json（三个会话各 1 个）', () => {
    for (const b of res.plan!.batches) {
      expect(b.items.filter((i) => i.target === 'ego/ego_meta.json')).toHaveLength(1);
    }
  });

  it('R16：items 无 _upload_info / _manifest', () => {
    const all = res.plan!.batches.flatMap((b) => b.items);
    expect(all.some((i) => /_upload_info|_manifest/.test(i.source + i.target))).toBe(false);
    expect(all.every((i) => i.target.startsWith('ego/') || i.target.startsWith('wrist_'))).toBe(true);
  });

  it('delivery 前缀为两级 delivery/<池>/<项目>/<会话>/', () => {
    expect(res.plan!.batches[0]!.deliveryPrefix.startsWith('delivery/BKK/projOrbiTH/EGO_TEST_')).toBe(true);
  });

  it('孤立片段记录在 orphans（信息级，不阻塞）', () => {
    expect(res.orphans.length).toBeGreaterThanOrEqual(4);
    expect(res.orphans.some((o) => o.includes('103000'))).toBe(true);
  });
});

describe('阻塞场景', () => {
  it('meta.files 缺角色 -> blocking 且 plan 为 null', () => {
    const fx = fixture();
    const a = [...fx.texts.entries()].find(([k]) => k.includes(SA) && k.includes('meta_'))!;
    const meta = JSON.parse(a[1]) as MetaDoc;
    delete meta.files!.video_right;
    fx.texts.set(a[0], JSON.stringify(meta));
    const res = build(fx);
    expect(res.plan).toBeNull();
    expect(res.blocking.some((b) => b.includes('缺少角色'))).toBe(true);
  });

  it('未知设备 -> blocking', () => {
    const fx = fixture();
    const a = [...fx.texts.entries()].find(([k]) => k.includes(SA) && k.includes('meta_'))!;
    const meta = JSON.parse(a[1]) as MetaDoc;
    meta.device = { name: 'UNKNOWN' };
    fx.texts.set(a[0], JSON.stringify(meta));
    const res = build(fx);
    expect(res.plan).toBeNull();
    expect(res.blocking.some((b) => b.includes('未知设备类型'))).toBe(true);
  });
});
