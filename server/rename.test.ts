import { describe, expect, it } from 'vitest';
import type { OssObject } from './assemble';
import { analyzeRename, buildRenamePlan } from './rename';

const P = 'Orbbec_Ego_SN123_19700101_000327_';
const SESSION = 'SESSION/';

function objs(rels: string[], withTime = false): OssObject[] {
  return rels.map((rel, i) => ({
    key: SESSION + rel,
    size: 10 + i,
    ...(withTime ? { lastModified: `2026-09-21T10:28:0${i % 10}.000Z` } : {}),
  }));
}

/** 复刻 e2e seed_sliced：切片形态 + 多段 wrist + exo 定序 */
function slicedSeed(): string[] {
  const files: string[] = [];
  for (const side of ['left', 'right']) {
    for (const n of ['0001', '0002']) {
      files.push(`ego/${P}camera_${side}_part${n}.mp4`);
      files.push(`ego/${P}camera_${side}_part${n}_pts.csv`);
    }
  }
  files.push(
    `ego/${P}audio.wav`, `ego/${P}audio_pts.csv`,
    `ego/${P}audio_002.wav`, `ego/${P}audio_002_pts.csv`,
    `ego/${P}imu_001.csv`, `ego/${P}capture.json`,
    `ego/${P}calibration_camera.yaml`, `ego/${P}calibration_imu.yaml`,
  );
  files.push('VID_20260921_102837.mp4', 'VID_20260921_102859.mp4');
  for (const side of ['left', 'right']) {
    // 上传顺序（lastModified）与文件名序号相反，检验不按 lastModified 排序
    for (const n of ['000002', '000001', '000003']) files.push(`wrist_${side}/20260921102738_${n}.MP4`);
  }
  return files;
}

/** 复刻 e2e seed_single：单段 wrist（根目录）+ 不切片音频/IMU + meta */
function singleSeed(): string[] {
  const files: string[] = [];
  for (const side of ['left', 'right']) {
    files.push(`ego/${P}camera_${side}_part0001.mp4`);
    files.push(`ego/${P}camera_${side}_part0001_pts.csv`);
  }
  files.push(
    `ego/${P}audio.wav`, `ego/${P}audio_pts.csv`,
    `ego/${P}imu.csv`, `ego/${P}capture.json`,
    'ego/metadata_test.json',
    `ego/${P}calibration_camera.yaml`, `ego/${P}calibration_imu.yaml`,
    'VID_20260922_090000.mp4', 'VID_20260922_090500.mp4',
    'wrist_left.MP4', 'wrist_right.MP4',
  );
  return files;
}

describe('rename 规则 TS 移植（对齐 Python skill analyze）', () => {
  it('切片 + 多段腕带：无阻塞，命名与排序正确', () => {
    const result = analyzeRename(objs(slicedSeed(), true), SESSION);
    expect(result.blocking).toEqual([]);
    expect(result.extras).toEqual([]);
    const byOld = Object.fromEntries(Object.entries(result.old).map(([key, rel]) => [rel, result.mapping[key]]));
    expect(byOld[`ego/${P}camera_left_part0002.mp4`]).toBe('ego/ego_left_0002.mp4');
    expect(byOld[`ego/${P}camera_right_part0001_pts.csv`]).toBe('ego/ego_right_0001_pts.csv');
    expect(byOld[`ego/${P}audio_002.wav`]).toBe('ego/ego_audio_0002.wav');
    expect(byOld[`ego/${P}imu_001.csv`]).toBe('ego/ego_imu_0001.csv');
    // 多段腕带按文件名序号 1..3，不按 lastModified 的上传顺序
    expect(byOld['wrist_left/20260921102738_000003.MP4']).toBe('wrist_left/3.MP4');
    expect(byOld['wrist_right/20260921102738_000001.MP4']).toBe('wrist_right/1.MP4');
    // exo 按 lastModified 定序
    expect(byOld['VID_20260921_102837.mp4']).toBe('exo1.mp4');
    expect(byOld['VID_20260921_102859.mp4']).toBe('exo2.mp4');
    expect(result.notes.some((n) => n.includes('切片形态'))).toBe(true);
  });

  it('单段腕带 + 不切片音频 + meta：命名归位正确', () => {
    const result = analyzeRename(objs(singleSeed(), true), SESSION);
    expect(result.blocking).toEqual([]);
    const byOld = Object.fromEntries(Object.entries(result.old).map(([key, rel]) => [rel, result.mapping[key]]));
    expect(byOld[`ego/${P}audio.wav`]).toBe('ego/ego_audio.wav');
    expect(byOld[`ego/${P}audio_pts.csv`]).toBe('ego/ego_audio_pts.csv');
    expect(byOld[`ego/${P}imu.csv`]).toBe('ego/ego_imu.csv');
    expect(byOld['ego/metadata_test.json']).toBe('ego/ego_meta.json');
    expect(byOld['wrist_left.MP4']).toBe('wrist_left.MP4');
    expect(byOld['wrist_right.MP4']).toBe('wrist_right.MP4');
    expect(result.notes.some((n) => n.includes('不切片形态'))).toBe(true);
    expect(result.notes.some((n) => n.includes('单段形态'))).toBe(true);
  });

  it('孤儿 pts + 段号错配：阻塞，不产计划', () => {
    const files = [
      `ego/${P}camera_left_part0001.mp4`, `ego/${P}camera_left_part0001_pts.csv`,
      `ego/${P}camera_right_part0001.mp4`, `ego/${P}camera_right_part0001_pts.csv`,
      `ego/${P}camera_left_part0009_pts.csv`, // 孤儿 pts
      `ego/${P}audio.wav`, `ego/${P}audio_pts.csv`, `ego/${P}imu.csv`,
    ];
    const built = buildRenamePlan({ objects: objs(files), sessionPrefix: SESSION, deliveryPrefix: 'delivery/X/Y/' });
    expect(built.plan).toBeNull();
    expect(built.result.blocking.some((b) => b.includes('pts 不配对'))).toBe(true);
  });

  it('单侧腕带：阻塞', () => {
    const files = [
      ...singleSeed().filter((f) => f !== 'wrist_right.MP4'),
    ];
    const result = analyzeRename(objs(files, true), SESSION);
    expect(result.blocking.some((b) => b.includes('单段 wrist 只放了一侧'))).toBe(true);
  });

  it('白名单外 ego 文件：阻塞且列为未交付', () => {
    const files = [...slicedSeed(), `ego/${P}mystery.bin`];
    const result = analyzeRename(objs(files, true), SESSION);
    expect(result.blocking.some((b) => b.includes('无法识别'))).toBe(true);
    expect(result.extras.some((e) => e.endsWith('mystery.bin'))).toBe(true);
  });

  it('buildRenamePlan 生成只读计划：items 与 digest 正确', () => {
    const objects = objs(singleSeed(), true);
    const built = buildRenamePlan({ objects, sessionPrefix: SESSION, deliveryPrefix: 'delivery/X/Y/' });
    expect(built.plan).not.toBeNull();
    expect(built.plan!.kind).toBe('rename-publish');
    expect(built.plan!.deliveryPrefix).toBe('delivery/X/Y/');
    expect(built.plan!.items.length).toBe(Object.keys(built.result.mapping).length);
    expect(built.plan!.digest).toMatch(/^[0-9a-f]{64}$/);
    // 每个 item 的 source 是原始对象 key、target 与 mapping 一致
    for (const item of built.plan!.items) {
      expect(objects.some((o) => o.key === item.source)).toBe(true);
      expect(item.target).toBe(built.result.mapping[item.source]);
    }
    // ego 文件都归到 ego/ 目录
    expect(built.plan!.items.find((i) => i.source.includes('audio.wav'))!.target).toBe('ego/ego_audio.wav');
  });

  it('目标重名检测：两个源映射到同一目标时阻塞', () => {
    // 同一侧两个不同原始名都带 part0001 视频 -> 都会变 ego_left_0001.mp4
    const files = [
      `ego/${P}camera_left_part0001.mp4`, `ego/${P}x_camera_left_part0001.mp4`,
      `ego/${P}camera_right_part0001.mp4`, `ego/${P}camera_right_part0001_pts.csv`,
      `ego/${P}camera_left_part0001_pts.csv`,
      `ego/${P}audio.wav`, `ego/${P}audio_pts.csv`,
    ];
    const result = analyzeRename(objs(files), SESSION);
    expect(result.blocking.some((b) => b.includes('同一个目标'))).toBe(true);
  });
});
