// 交付规则包（profile）注册表
// 事实来源：oss-studio-integration-design-v1.md §3.1、bindings-autocollect-design-v1.md §2
//          skill平台化与交付状态落地方案_v1_20261119.md §2.1（mode 三档）
// 设计原则：规则是数据、执行器是程序——第二客户 = 加一份 profile，不改代码、不加按钮。
// 本文件为纯数据 + 纯函数（不依赖 node API），前后端可共用。

export type ProfileMode = 'assemble' | 'rename' | 'passthrough';

export interface ProfileScope {
  /** 允许的站点码白名单；省略或含 '*' 表示不限 */
  site?: string[];
  employeeCode?: string;
  dateRange?: string;
  tags?: Record<string, string>;
}

/** assemble 档专用：腕带配对与隔离参数 */
export interface ProfileMatching {
  timeBase?: string;
  windowSec?: number;
  gapLimitSec?: number;
  singleSidePolicy?: string;
  noMatchPolicy?: string;
}

export interface ProfileStructure {
  /** 交付根模板，形如 delivery/<池>/<项目>/ */
  root?: string;
  egoDir?: string;
  metaTarget?: string;
  wristDirs?: string[];
}

export interface ProfileNaming {
  mappingRef?: string;
  /** EGO（双目 9 角色）/ EGO-4B（四目 13 角色） */
  deviceProfiles?: string[];
}

export interface Profile {
  profileId: string;
  version: string;
  mode: ProfileMode;
  /** 客户标识（仅档案用，不进交付路径） */
  customer: string;
  /** 界面显示名 */
  label: string;
  status: 'frozen' | 'draft';
  /** 规则体指纹；内置 profile 用 builtin: 前缀，文件加载的由服务端计算 */
  hash: string;
  scope: ProfileScope;
  matching?: ProfileMatching;
  structure: ProfileStructure;
  naming?: ProfileNaming;
  validation: string[];
  note?: string;
}

export const PROFILE_MODES: { mode: ProfileMode; label: string; desc: string }[] = [
  { mode: 'assemble', label: '组装交付', desc: '站点根多源 + 腕带配对 + 组装改名（orbi pair）' },
  { mode: 'rename', label: '规范改名', desc: '会话目录只改名，不配对（Orbbec hard work）' },
  { mode: 'passthrough', label: '原样交付', desc: '源状态 copy，不改名、不配对' },
];

/**
 * 内置规则包。三档各一份；客户差异靠加 profile，不靠改代码。
 * - orbi-v1: orbi pair（国内，头环 + 左右腕带），对应 ego-assemble-rename skill
 * - orbbec-ego-v1: orbi hard work（国内外，Orbbec 双目纯 ego），对应 ego-batch-rename skill
 * - passthrough-v1: 任意项目源状态交付，只 copy
 */
export const BUILTIN_PROFILES: Profile[] = [
  {
    profileId: 'orbi-v1',
    version: 'v1',
    mode: 'assemble',
    customer: 'orbi',
    label: 'orbi pair · 头环+腕带组装',
    status: 'frozen',
    hash: 'builtin:orbi-v1',
    scope: { site: ['*'], employeeCode: '*', dateRange: '*' },
    matching: {
      timeBase: 'meta.start_time',
      windowSec: 90,
      gapLimitSec: 30,
      singleSidePolicy: 'drop_both_warn',
      noMatchPolicy: 'ego_only',
    },
    structure: {
      root: 'delivery/<池>/<项目>/',
      egoDir: 'ego/',
      metaTarget: 'ego/ego_meta.json',
      wristDirs: ['wrist_left/', 'wrist_right/'],
    },
    naming: { mappingRef: 'assemble-rename-spec-v1.md R9-R16', deviceProfiles: ['EGO', 'EGO-4B'] },
    validation: [
      '左右眼齐平 / 四路齐平',
      'wrist 成对（单侧全丢）',
      '段号从 0001 连续',
      'APP 上传态不入交付（R16）',
    ],
    note: '对应 ego-assemble-rename-for-OSS；腕带按 meta.start_time ±90s 配对，gap 30s 补齐。',
  },
  {
    profileId: 'orbbec-ego-v1',
    version: 'v1',
    mode: 'rename',
    customer: 'orbi',
    label: 'orbi hard work · Orbbec 双目改名',
    status: 'frozen',
    hash: 'builtin:orbbec-ego-v1',
    scope: { site: ['*'], employeeCode: '*', dateRange: '*' },
    structure: {
      root: 'delivery/<池>/<项目>/',
      egoDir: 'ego/',
      metaTarget: 'ego/ego_meta.json',
    },
    naming: { mappingRef: 'ego-batch-rename SKILL.md《客户上传规范 Orbbec/OB111》', deviceProfiles: ['EGO'] },
    validation: [
      '左右眼视频与 pts 齐平',
      '音频与音频 pts 齐平',
      '扩展名沿用源文件（大小写不动）',
      'meta*.json → ego/ego_meta.json',
    ],
    note: '对应 ego-batch-rename-for-OSS（今日补 meta 角色）；无腕带，只改名不配对。国内外各跑一份。',
  },
  {
    profileId: 'passthrough-v1',
    version: 'v1',
    mode: 'passthrough',
    customer: '*',
    label: '源状态交付 · 只 copy',
    status: 'frozen',
    hash: 'builtin:passthrough-v1',
    scope: { site: ['*'], employeeCode: '*', dateRange: '*' },
    structure: { root: 'delivery/<池>/<项目>/' },
    validation: ['源对象只读，不改名不配对'],
    note: '只 copy 不改名的兜底档；走平台既有 /publish。',
  },
];

export class ProfileError extends Error {}

/** 校验 profile 结构；返回人类可读错误列表（空数组 = 合法）。 */
export function validateProfile(p: Profile): string[] {
  const errors: string[] = [];
  if (!p.profileId || !/^[A-Za-z0-9_.-]+$/.test(p.profileId)) errors.push('profileId 为空或含非法字符');
  if (!p.version || !/^[A-Za-z0-9_.-]+$/.test(p.version)) errors.push('version 为空或含非法字符');
  if (!(['assemble', 'rename', 'passthrough'] as string[]).includes(p.mode)) errors.push(`mode 非法：${p.mode}`);
  if (p.status !== 'frozen' && p.status !== 'draft') errors.push(`status 非法：${p.status}`);
  if (!p.hash || !/^(builtin|sha256|fnv1a):/.test(p.hash)) errors.push('hash 缺失或格式不对');
  if (!p.structure || typeof p.structure !== 'object') errors.push('structure 缺失');
  if ((p.mode === 'assemble' || p.mode === 'rename') && !p.structure.egoDir) errors.push(`${p.mode} 档必须有 structure.egoDir`);
  if (p.mode === 'assemble') {
    if (!p.matching) errors.push('assemble 档必须有 matching');
    else {
      if (!p.matching.timeBase) errors.push('assemble 档必须有 matching.timeBase');
      if (typeof p.matching.windowSec !== 'number' || p.matching.windowSec <= 0) errors.push('matching.windowSec 必须为正数');
      if (typeof p.matching.gapLimitSec !== 'number' || p.matching.gapLimitSec < 0) errors.push('matching.gapLimitSec 必须为非负数');
    }
  }
  return errors;
}

export function profileKey(id: string, version: string): string {
  return `${id}@${version}`;
}

/** 按 id@version 取 profile；未找到返回 null。 */
export function getProfile(registry: Profile[], id: string, version?: string): Profile | null {
  return registry.find((p) => p.profileId === id && (version === undefined || p.version === version)) ?? null;
}

/** 列出 registry 摘要（供 GET /api/profiles）。 */
export function listProfiles(registry: Profile[]): { profileId: string; version: string; mode: ProfileMode; customer: string; label: string; status: Profile['status']; hash: string }[] {
  return registry.map((p) => ({
    profileId: p.profileId,
    version: p.version,
    mode: p.mode,
    customer: p.customer,
    label: p.label,
    status: p.status,
    hash: p.hash,
  }));
}
