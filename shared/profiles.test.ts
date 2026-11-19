import { describe, expect, it } from 'vitest';
import {
  BUILTIN_PROFILES,
  ProfileError,
  getProfile,
  listProfiles,
  profileKey,
  validateProfile,
  type Profile,
} from './profiles';

describe('profile 注册表', () => {
  it('内置三档齐全：assemble / rename / passthrough', () => {
    const modes = BUILTIN_PROFILES.map((p) => p.mode).sort();
    expect(modes).toEqual(['assemble', 'passthrough', 'rename']);
  });

  it('所有内置 profile 通过校验', () => {
    for (const p of BUILTIN_PROFILES) {
      expect(validateProfile(p), `${p.profileId} 应合法`).toEqual([]);
    }
  });

  it('meta 目标统一为 ego/ego_meta.json（R-04 口径）', () => {
    for (const p of BUILTIN_PROFILES.filter((x) => x.mode !== 'passthrough')) {
      expect(p.structure.metaTarget).toBe('ego/ego_meta.json');
    }
  });

  it('getProfile 按 id 与 id@version 取', () => {
    expect(getProfile(BUILTIN_PROFILES, 'orbi-v1')?.mode).toBe('assemble');
    expect(getProfile(BUILTIN_PROFILES, 'orbi-v1', 'v1')?.customer).toBe('orbi');
    expect(getProfile(BUILTIN_PROFILES, 'orbi-v1', 'v9')).toBeNull();
    expect(getProfile(BUILTIN_PROFILES, 'not-exist')).toBeNull();
  });

  it('profileKey 拼接 id@version', () => {
    expect(profileKey('orbi-v1', 'v1')).toBe('orbi-v1@v1');
  });

  it('listProfiles 只暴露摘要字段', () => {
    const rows = listProfiles(BUILTIN_PROFILES);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toHaveProperty('mode');
    expect(rows[0]).not.toHaveProperty('matching');
  });

  it('校验拦截：assemble 缺 matching 参数', () => {
    const bad: Profile = {
      ...BUILTIN_PROFILES[0]!,
      matching: undefined,
    };
    const errors = validateProfile(bad);
    expect(errors.some((e) => e.includes('matching'))).toBe(true);
  });

  it('校验拦截：非法 mode 与非法 id', () => {
    const bad = { ...BUILTIN_PROFILES[0]!, mode: 'bogus' as Profile['mode'], profileId: 'bad id' };
    const errors = validateProfile(bad);
    expect(errors.some((e) => e.includes('mode'))).toBe(true);
    expect(errors.some((e) => e.includes('profileId'))).toBe(true);
  });

  it('ProfileError 可实例化', () => {
    expect(new ProfileError('x')).toBeInstanceOf(Error);
  });
});
