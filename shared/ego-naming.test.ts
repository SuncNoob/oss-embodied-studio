import { describe, expect, it } from 'vitest';
import { egoTarget, parseEgo } from './ego-naming';

// 与 skills/ego-batch-rename-for-OSS/tests/e2e_test.py 的命名断言逐项对齐。
// EGO_PREFIX = Orbbec_Ego_SN123_19700101_000327_
const P = 'Orbbec_Ego_SN123_19700101_000327_';
const target = (name: string, audioSliced = false) => {
  const info = parseEgo(name);
  if (!info) return null;
  return egoTarget(info, audioSliced);
};

describe('parseEgo / egoTarget — 设备原始名（rename 档）', () => {
  it('左右眼视频与 pts 按段号归一', () => {
    expect(target(P + 'camera_left_part0001.mp4')).toBe('ego_left_0001.mp4');
    expect(target(P + 'camera_right_part0002.mp4')).toBe('ego_right_0002.mp4');
    expect(target(P + 'camera_left_part0001_pts.csv')).toBe('ego_left_0001_pts.csv');
    expect(target(P + 'camera_right_part0002_pts.csv')).toBe('ego_right_0002_pts.csv');
  });

  it('音频切片联动：不切片无编号，切片补 0001', () => {
    expect(target(P + 'audio.wav', false)).toBe('ego_audio.wav');
    expect(target(P + 'audio_pts.csv', false)).toBe('ego_audio_pts.csv');
    expect(target(P + 'audio.wav', true)).toBe('ego_audio_0001.wav');
    expect(target(P + 'audio_002.wav', true)).toBe('ego_audio_0002.wav');
    expect(target(P + 'audio_002_pts.csv', true)).toBe('ego_audio_0002_pts.csv');
  });

  it('IMU 编号完全跟随源文件', () => {
    expect(target(P + 'imu.csv')).toBe('ego_imu.csv');
    expect(target(P + 'imu_001.csv')).toBe('ego_imu_0001.csv');
  });

  it('capture / 标定归一', () => {
    expect(target(P + 'capture.json')).toBe('ego_capture.json');
    expect(target(P + 'calibration_camera.yaml')).toBe('ego_calibration_camera.yaml');
    expect(target(P + 'calibration_imu.yaml')).toBe('ego_calibration_imu.yaml');
  });

  it('meta 归一为 ego_meta.json（与 skill R-04 / 修法 A 一致）', () => {
    expect(target('meta_EGO_SN123.json')).toBe('ego_meta.json');
    expect(target(P + 'meta_19700101.json')).toBe('ego_meta.json');
  });

  it('RAW 正则为小写，大写扩展名无法识别（与 Python skill 一致）', () => {
    expect(parseEgo('meta_x.JSON')).toBeNull();
  });

  it('egoTarget 层沿用源文件扩展名（大小写不动）', () => {
    const info = parseEgo('meta_x.json')!;
    expect(egoTarget({ ...info, ext: '.JSON' }, false)).toBe('ego_meta.JSON');
  });
});

describe('parseEgo / egoTarget — 已规范名（幂等复核）', () => {
  it('规范名再跑一次仍得到自己', () => {
    expect(target('ego_left_0001.mp4')).toBe('ego_left_0001.mp4');
    expect(target('ego_right_0001_pts.csv')).toBe('ego_right_0001_pts.csv');
    expect(target('ego_audio.wav', false)).toBe('ego_audio.wav');
    expect(target('ego_imu.csv')).toBe('ego_imu.csv');
    expect(target('ego_meta.json')).toBe('ego_meta.json');
    expect(target('ego_capture.json')).toBe('ego_capture.json');
    expect(target('ego_calibration_camera.yaml')).toBe('ego_calibration_camera.yaml');
  });

  it('超出 9999 自动扩位', () => {
    expect(target(P + 'camera_left_part10000.mp4')).toBe('ego_left_10000.mp4');
  });

  it('无法识别返回 null', () => {
    expect(parseEgo('readme.txt')).toBeNull();
    expect(parseEgo('.DS_Store')).toBeNull();
  });
});

describe('注释一致性', () => {
  it('compliant 标志区分原始名与规范名', () => {
    expect(parseEgo('ego_left_0001.mp4')?.compliant).toBe(true);
    expect(parseEgo(P + 'camera_left_part0001.mp4')?.compliant).toBe(false);
  });
});
