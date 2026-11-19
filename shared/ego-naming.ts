// EGO 命名引擎（TypeScript 移植）
// 事实来源：skills/ego-batch-rename-for-OSS/scripts/ego_oss_rename.py
//          COMPLIANT / RAW / parse_ego / ego_target
// 用途：rename 与 assemble 两种 mode 共用的 ego/ 命名规则。
// 移植口径：逐规则对齐 Python skill，扩展名沿用源文件（大小写不动）。

export type EgoRole =
  | 'video' | 'pts' | 'audio' | 'audio_pts'
  | 'imu' | 'capture' | 'meta' | 'calib';

export interface EgoInfo {
  role: EgoRole;
  num: number | null;
  side: 'left' | 'right' | null;
  which: 'camera' | 'imu' | null;
  ext: string;
  compliant: boolean;
}

type Rule = { re: RegExp; role: EgoRole };

// 客户规范名（已改名）—— fullmatch 语义
const COMPLIANT: Rule[] = [
  { re: /^ego_(left|right)_(\d+)_pts\.csv$/, role: 'pts' },
  { re: /^ego_(left|right)_(\d+)\.mp4$/, role: 'video' },
  { re: /^ego_audio_(\d+)_pts\.csv$/, role: 'audio_pts' },
  { re: /^ego_audio_(\d+)\.wav$/, role: 'audio' },
  { re: /^ego_audio_pts\.csv$/, role: 'audio_pts' },
  { re: /^ego_audio\.wav$/, role: 'audio' },
  { re: /^ego_imu_(\d+)\.csv$/, role: 'imu' },
  { re: /^ego_imu\.csv$/, role: 'imu' },
  { re: /^ego_capture\.json$/, role: 'capture' },
  { re: /^ego_meta\.json$/, role: 'meta' },
  { re: /^ego_calibration_(camera|imu)\.yaml$/, role: 'calib' },
];

// 设备原始名 —— search 语义（不依赖 Orbbec_Ego_<序列号>_<时间戳>_ 前缀）
const RAW: Rule[] = [
  { re: /camera_(left|right)_part(\d+)_pts\.csv$/, role: 'pts' },
  { re: /camera_(left|right)_part(\d+)\.mp4$/, role: 'video' },
  { re: /camera_(left|right)_pts\.csv$/, role: 'pts' },
  { re: /camera_(left|right)\.mp4$/, role: 'video' },
  { re: /audio_(\d+)_pts\.csv$/, role: 'audio_pts' },
  { re: /audio_pts\.csv$/, role: 'audio_pts' },
  { re: /audio_(\d+)\.wav$/, role: 'audio' },
  { re: /audio\.wav$/, role: 'audio' },
  { re: /imu_(\d+)\.csv$/, role: 'imu' },
  { re: /imu\.csv$/, role: 'imu' },
  { re: /capture\.json$/, role: 'capture' },
  { re: /meta.*\.json$/, role: 'meta' },
  { re: /calibration_(camera|imu)\.yaml$/, role: 'calib' },
];

// 与 Python os.path.splitext 对齐：取最后一个点号起的扩展名（含点）
function splitExt(name: string): string {
  const i = name.lastIndexOf('.');
  return i <= 0 ? '' : name.slice(i);
}

function buildInfo(groups: string[], role: EgoRole, ext: string, compliant: boolean): EgoInfo {
  const sideRaw = groups[0];
  const side = (role === 'video' || role === 'pts') && (sideRaw === 'left' || sideRaw === 'right')
    ? sideRaw as 'left' | 'right'
    : null;
  const which = role === 'calib' && (groups[0] === 'camera' || groups[0] === 'imu')
    ? groups[0] as 'camera' | 'imu'
    : null;
  const nums = groups.filter((g) => /^\d+$/.test(g)).map(Number);
  return { role, num: nums[0] ?? null, side, which, ext, compliant };
}

/** 解析 ego/ 内的文件名；无法识别返回 null（对应 Python parse_ego）。 */
export function parseEgo(name: string): EgoInfo | null {
  const ext = splitExt(name);
  for (const { re, role } of COMPLIANT) {
    const m = re.exec(name);
    if (m) return buildInfo(m.slice(1), role, ext, true);
  }
  for (const { re, role } of RAW) {
    const m = re.exec(name);
    if (m) return buildInfo(m.slice(1), role, ext, false);
  }
  return null;
}

const pad4 = (n: number) => String(n).padStart(4, '0');

/** 按客户规范生成 ego/ 内的新文件名（对应 Python ego_target）。 */
export function egoTarget(info: EgoInfo, audioSliced: boolean): string {
  const { role, num, ext } = info;
  if (role === 'video' || role === 'pts') {
    const stem = `ego_${info.side}_${pad4(num ?? 1)}`;
    return role === 'video' ? stem + ext : stem + '_pts' + ext;
  }
  if (role === 'audio' || role === 'audio_pts') {
    const stem = audioSliced ? `ego_audio_${pad4(num ?? 1)}` : 'ego_audio';
    return role === 'audio' ? stem + ext : stem + '_pts' + ext;
  }
  if (role === 'imu') return (num ? `ego_imu_${pad4(num)}` : 'ego_imu') + ext;
  if (role === 'capture') return 'ego_capture' + ext;
  if (role === 'meta') return 'ego_meta' + ext;
  if (role === 'calib') return `ego_calibration_${info.which}` + ext;
  throw new Error(`未知角色：${role}`);
}
