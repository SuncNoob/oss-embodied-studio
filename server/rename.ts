// EGO 规范改名规则（TypeScript 移植）
// 事实来源：skills/ego-batch-rename-for-OSS/scripts/ego_oss_rename.py
//           analyze / parse_ego / ego_target / wrist_order / norm_prefix / digest_of
// 用途：rename 档（Orbbec 双目纯 ego / hard work）只读生成改名清单。
// 口径：逐规则对齐 Python skill；命名引擎复用 shared/ego-naming.ts（与 assemble 同源）。
import { egoTarget, parseEgo, type EgoInfo } from '../shared/ego-naming';
import { digestOf, normPrefix, type OssObject } from './assemble';

export interface RenameEntry {
  rel: string;
  name: string;
  key: string;
  obj: OssObject;
}

export interface RenameResult {
  /** 源 key -> 交付目录内相对路径 */
  mapping: Record<string, string>;
  /** 源 key -> 相对 session 前缀的原路径 */
  old: Record<string, string>;
  /** 结构性问题（阻塞生成计划） */
  blocking: string[];
  warnings: string[];
  /** 需要改名的 (旧相对路径, 新相对路径) */
  renames: [string, string][];
  notes: string[];
  /** 在 old 里但没进 mapping 的对象 */
  extras: string[];
}

/** 与 Python os.path.splitext 对齐：最后一个点号起的扩展名（含点，大小写不动）。 */
function splitExt(name: string): string {
  const i = name.lastIndexOf('.');
  return i <= 0 ? '' : name.slice(i);
}

/** wrist 目录内文件排序键（对应 Python wrist_order）；None 表示形态不认识。 */
function wristOrder(name: string): { kind: 'raw' | 'ok'; a: number; b: number; ext: string } | null {
  const ext = splitExt(name);
  const raw = /^(\d{14})_(\d+)\.[Mm][Pp]4$/.exec(name);
  if (raw) return { kind: 'raw', a: Number(raw[1]), b: Number(raw[2]), ext };
  const ok = /^(\d+)\.[Mm][Pp]4$/.exec(name);
  if (ok) return { kind: 'ok', a: 0, b: Number(ok[1]), ext };
  return null;
}

const numsOf = (parsed: { info: EgoInfo }[], role: string, side?: string): number[] =>
  parsed
    .filter((p) => p.info.role === role && (side === undefined || p.info.side === side))
    .map((p) => p.info.num || 1)
    .sort((a, b) => a - b);

const sameNums = (a: number[], b: number[]): boolean => a.length === b.length && a.every((v, i) => v === b[i]);

/**
 * 把一批 OSS 对象（key 均在 session_prefix 下）映射成客户规范名。
 * 纯函数、不取数、不写对象。逐规则对齐 Python analyze()。
 */
export function analyzeRename(objects: OssObject[], sessionPrefix: string): RenameResult {
  const prefix = normPrefix(sessionPrefix);
  const mapping: Record<string, string> = {};
  const old: Record<string, string> = {};
  const blocking: string[] = [];
  const warnings: string[] = [];
  const notes: string[] = [];
  const extras: string[] = [];
  const ego: RenameEntry[] = [];
  const roots: RenameEntry[] = [];
  const wrists: Record<string, { dir: string; items: RenameEntry[] }> = {};
  const exoDirs: { rel: string; key: string; obj: OssObject }[] = [];

  for (const obj of objects) {
    const key = obj.key;
    if (!key.startsWith(prefix)) {
      blocking.push(`对象不在会话前缀下：${key}`);
      continue;
    }
    const rel = key.slice(prefix.length);
    if (!rel) continue;
    // 平台生成的下载页 / zip 不是交付内容
    if (rel.startsWith('_download/') || rel.includes('/_download/')) continue;
    old[key] = rel;
    const parts = rel.split('/');
    const head = parts[0] ?? '';
    const wm = /^wrist[-_](left|right)$/.exec(head);
    const entry: RenameEntry = { rel, name: parts[parts.length - 1] ?? '', key, obj };
    if (head === 'ego' && parts.length > 1) {
      ego.push(entry);
    } else if (wm && parts.length > 1) {
      const side = wm[1]!;
      (wrists[side] ??= { dir: head, items: [] }).items.push(entry);
    } else if (/^exo\d+$/.test(head) && parts.length > 1) {
      exoDirs.push({ rel, key, obj });
    } else if (parts.length === 1) {
      roots.push(entry);
    } else {
      blocking.push(`白名单外的路径（会被上传客户端拒绝）：${rel}`);
    }
  }

  // ---- ego/：白名单 + 角色解析 + 切片联动
  const parsed: RenameEntry[] = [];
  const infos: EgoInfo[] = [];
  for (const entry of ego) {
    const info = parseEgo(entry.name);
    if (!info) {
      blocking.push(`ego/ 内无法识别的文件（白名单外）：${entry.rel}`);
      continue;
    }
    parsed.push(entry);
    infos.push(info);
    if (info.ext && info.ext.toLowerCase() !== info.ext) {
      warnings.push(`ego/ 扩展名不是小写，请人工确认：${entry.rel}`);
    }
  }
  const withInfo = parsed.map((entry, i) => ({ entry, info: infos[i]! }));
  const audioSliced = withInfo.some(({ info }) => (info.role === 'audio' || info.role === 'audio_pts') && info.num !== null);
  for (const { entry, info } of withInfo) {
    mapping[entry.key] = 'ego/' + egoTarget(info, audioSliced);
  }

  const leftV = numsOf(withInfo, 'video', 'left');
  const rightV = numsOf(withInfo, 'video', 'right');
  const leftP = numsOf(withInfo, 'pts', 'left');
  const rightP = numsOf(withInfo, 'pts', 'right');
  if (!leftV.length && !rightV.length) {
    blocking.push('ego/ 里没有左右眼视频');
  } else if (!leftV.length || !rightV.length) {
    blocking.push('只有单眼（会被客户端拒绝）');
  } else if (!sameNums(leftV, rightV)) {
    blocking.push(`左右眼段号不一致：左 ${leftV.join(',')} / 右 ${rightV.join(',')}`);
  }
  if (!sameNums(leftV, leftP) || !sameNums(rightV, rightP)) {
    blocking.push(
      `视频与 pts 不配对（缺 pts 或有孤儿 pts）：左视频 ${leftV.join(',')} / 左 pts ${leftP.join(',')} / 右视频 ${rightV.join(',')} / 右 pts ${rightP.join(',')}`,
    );
  }
  if (leftV.length && new Set(leftV).size !== leftV.length) {
    blocking.push('左眼段号重复，疑似一个 ego/ 放了两次采集');
  }
  if (leftV.length && leftV[0] !== 1) {
    warnings.push(`左眼段号不从 0001 开始：${leftV.join(',')}`);
  }
  const audioNums = [...new Set(withInfo.filter((p) => p.info.role === 'audio').map((p) => p.info.num || 1))].sort((a, b) => a - b);
  const aptsNums = [...new Set(withInfo.filter((p) => p.info.role === 'audio_pts').map((p) => p.info.num || 1))].sort((a, b) => a - b);
  if (!sameNums(audioNums, aptsNums)) {
    blocking.push(`音频与音频 pts 不配对：${audioNums.join(',')} / ${aptsNums.join(',')}`);
  }
  for (const [role, label] of [
    ['imu', 'IMU'],
    ['capture', 'capture'],
    ['calib', '标定'],
  ] as const) {
    if (!withInfo.some((p) => p.info.role === role)) warnings.push(`缺少 ${label}（角色完整性）`);
  }
  notes.push(
    audioSliced ? '音频判定为切片形态：无编号首段归 0001，编号统一补足 4 位' : '音频判定为不切片形态：ego_audio.wav / ego_audio_pts.csv',
  );

  // ---- wrist 多段目录：按文件名时间戳 + 序号定序，绝不用 lastModified
  for (const side of ['left', 'right'] as const) {
    const group = wrists[side];
    if (!group) continue;
    const srcDir = group.dir;
    const dstDir = 'wrist_' + side;
    if (srcDir !== dstDir) notes.push(`修正 wrist 目录名：${srcDir}/ -> ${dstDir}/`);
    const keyed: { k: NonNullable<ReturnType<typeof wristOrder>>; entry: RenameEntry }[] = [];
    for (const entry of group.items) {
      const k = wristOrder(entry.name);
      if (!k) {
        blocking.push(`wrist 目录内的文件形态不认识：${entry.rel}`);
        continue;
      }
      keyed.push({ k, entry });
    }
    if (new Set(keyed.map((x) => x.k.kind)).size > 1) {
      blocking.push(`${srcDir}/ 内混有原始名与规范名，形态不统一`);
    }
    keyed.sort((x, y) => x.k.a - y.k.a || x.k.b - y.k.b || x.k.ext.localeCompare(y.k.ext));
    const seqs = keyed.filter((x) => x.k.kind === 'ok').map((x) => x.k.b);
    if (seqs.length && !sameNums(seqs, seqs.map((_, i) => i + 1))) {
      warnings.push(`${srcDir}/ 内段号不连续：${seqs.join(',')}`);
    }
    keyed.forEach(({ k, entry }, i) => {
      mapping[entry.key] = `${dstDir}/${i + 1}${k.ext}`;
    });
    notes.push(`${dstDir}/ 共 ${keyed.length} 段，按「文件名时间戳 + 序号」重排为 1..${keyed.length}`);
  }

  // ---- 根目录
  const single: Record<string, RenameEntry> = {};
  const exoRaw: RenameEntry[] = [];
  const exoOk: RenameEntry[] = [];
  for (const entry of roots) {
    const { name, rel, key } = entry;
    const wmSingle = /^wrist[-_](left|right)\.[Mm][Pp]4$/.exec(name);
    if (wmSingle) {
      const side = name.toLowerCase().includes('left') ? 'left' : 'right';
      single[side] = entry;
      const canonical = `wrist_${side}.MP4`;
      if (name !== canonical) {
        if (name.toLowerCase().replace('-', '_') === canonical.toLowerCase()) {
          mapping[key] = 'wrist_' + side + splitExt(name);
          notes.push(`修正单段 wrist 文件名：${name} -> ${mapping[key]}`);
        } else {
          warnings.push(
            `单段 wrist 名称/大小写不是 ${canonical}，按「扩展名大小写不动」保留原样，请人工确认：${name}`,
          );
          mapping[key] = rel;
        }
      } else {
        mapping[key] = rel;
      }
    } else if (/^exo\d+\.[Mm][Pp]4$/.test(name)) {
      exoOk.push(entry);
      mapping[key] = rel;
    } else if (/\.[Mm][Pp]4$/.test(name) && !name.startsWith('wrist')) {
      exoRaw.push(entry);
    } else if (/Orbbec_Ego_|camera_(left|right)|_imu\.csv/.test(name)) {
      blocking.push(`设备原始名文件散放在会话根目录（客户端会拒绝）：${rel}`);
    } else {
      blocking.push(`会话根目录白名单外的文件：${rel}`);
    }
  }
  if (exoRaw.length && exoOk.length) {
    blocking.push('根目录同时存在原始名 exo 视频与已规范的 exoN.mp4，无法安全定序');
  } else if (exoRaw.length) {
    exoRaw.sort((a, b) => {
      const ta = a.obj.lastModified ?? '';
      const tb = b.obj.lastModified ?? '';
      return ta < tb ? -1 : ta > tb ? 1 : a.rel.localeCompare(b.rel);
    });
    exoRaw.forEach((entry, i) => {
      mapping[entry.key] = `exo${i + 1}${splitExt(entry.name)}`;
    });
    notes.push(`exo 按落盘时间（lastModified）定序为 exo1..exo${exoRaw.length}；两台身外相机是并列关系`);
    const dates = exoRaw.map((e) => /(20\d{6})/.exec(e.name)).filter(Boolean).map((m) => m![1]!);
    if (new Set(dates).size > 1) {
      warnings.push(`exo 文件名内日期不一致（设备时钟可能未校准），已按落盘时间定序，请人工复核：${dates.join(',')}`);
    }
  }
  if (Object.keys(single).length && Object.keys(wrists).length) {
    warnings.push('wrist 一侧为根目录单段文件、另一侧为多段目录，形态不一致（客户要求两侧统一）');
  }
  if (Boolean(single.left) !== Boolean(single.right)) {
    blocking.push('单段 wrist 只放了一侧（客户要求左右成对）');
  }
  if (Boolean(wrists.left) !== Boolean(wrists.right)) {
    blocking.push('多段 wrist 只放了一侧（客户要求左右成对）');
  }
  if (!Object.keys(single).length && !Object.keys(wrists).length) {
    warnings.push('本会话没有 wrist 数据（wrist 可选，但左右必须成对）');
  }
  if (Object.keys(single).length) {
    notes.push('wrist 为根目录单段形态，按规则保持 wrist_left.MP4 / wrist_right.MP4，不转成目录');
  }

  // ---- exo 目录形态：保持原样
  for (const { rel, key } of exoDirs) mapping[key] = rel;
  if (exoDirs.length) notes.push('检测到 exoN/ 目录形态，按规则保持目录内文件名不变（客户端负责拼接）');

  // ---- 目标重名 / 双批次
  const seen: Record<string, string> = {};
  for (const [key, target] of Object.entries(mapping)) {
    if (target in seen) {
      blocking.push(`两个源会得到同一个目标（疑似一个会话里混入两次采集）：${seen[target]} 与 ${old[key] ?? key} -> ${target}`);
    }
    seen[target] = old[key] ?? key;
  }

  const renames: [string, string][] = Object.entries(mapping)
    .filter(([key, target]) => old[key] !== target)
    .map(([key, target]) => [old[key] ?? key, target] as [string, string])
    .sort((a, b) => (a[0]! < b[0]! ? -1 : a[0]! > b[0]! ? 1 : 0));
  const extrasOut = Object.keys(old)
    .filter((key) => !(key in mapping))
    .map((key) => old[key]!)
    .sort();

  return { mapping, old, blocking, warnings, renames, notes, extras: extrasOut };
}

export interface RenamePlanArgs {
  objects: OssObject[];
  sessionPrefix: string;
  deliveryPrefix: string;
  createdAt?: string;
}

export interface RenamePlan {
  version: number;
  kind: 'rename-publish';
  sessionPrefix: string;
  deliveryPrefix: string;
  createdAt: string;
  digest: string;
  notes: string[];
  warnings: string[];
  items: { source: string; target: string }[];
}

export interface BuildRenamePlanResult {
  plan: RenamePlan | null;
  result: RenameResult;
}

/**
 * 只读生成改名清单。阻塞项或 extras 非空时不产计划（对齐 Python cmd_plan 的中止行为）。
 */
export function buildRenamePlan(args: RenamePlanArgs): BuildRenamePlanResult {
  const result = analyzeRename(args.objects, args.sessionPrefix);
  if (result.blocking.length || result.extras.length) return { plan: null, result };
  const items = Object.entries(result.mapping)
    .map(([source, target]) => ({ source, target }))
    .sort((a, b) => (a.source < b.source ? -1 : a.source > b.source ? 1 : 0));
  return {
    plan: {
      version: 1,
      kind: 'rename-publish',
      sessionPrefix: normPrefix(args.sessionPrefix),
      deliveryPrefix: normPrefix(args.deliveryPrefix),
      createdAt: args.createdAt ?? new Date().toISOString(),
      digest: digestOf(args.objects),
      notes: result.notes,
      warnings: result.warnings,
      items,
    },
    result,
  };
}
