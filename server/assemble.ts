// EGO 组装 + 配对规则（TypeScript 移植）
// 事实来源：skills/ego-assemble-rename-for-OSS/scripts/ego_oss_assemble.py
//   site_scan / expected_roles / role_target / clip_start_dt / pair_wrist /
//   analyze_session / digest_of / cmd_plan
// 用途：把 skill 的「站点扫描 → 腕带配对 → 会话归一 → 清单生成」规则搬进 Studio 后端。
// 口径：逐规则对齐 Python skill；HTTP 取数通过回调注入，规则本身为纯函数。
import { createHash } from 'node:crypto';

// 规则参数（spec-v1 冻结值，与 Python 脚本顶部常量一致）
export const WINDOW_S = 90;
export const GAP_LIMIT_S = 30;
export const FRAME_DIFF_MAX = 30;
export const PLAN_VERSION = 2;

export interface OssObject {
  key: string;
  size: number;
  lastModified?: string;
}

export interface WristClip {
  dir: string;
  name: string;
  objectKey: string;
  /** 片段起始时间，epoch 毫秒（本地时区解释，与 meta.start_time 同一口径） */
  startMs: number;
  durS: number;
}

export interface AssemblyItem {
  source: string;
  target: string;
  role: string;
  size: number;
  part: 'ego' | 'wrist' | 'metadata';
}

export interface SessionResult {
  session: string;
  device: string | null;
  branch: '组装' | '3.3' | null;
  items: AssemblyItem[];
  blocking: string[];
  warnings: string[];
  notes: string[];
  pairDetail: Record<string, string[]>;
  startTime: string | null;
  egoDurS: number | null;
}

// 外部上传的 JSON：字段比规则用到的多，用宽松索引签名承载额外字段
export interface MetaDoc {
  device?: { name?: string; [k: string]: unknown };
  files?: Record<string, string>;
  recording?: { start_time?: string; camera_duration_sec?: number; duration_sec?: number; [k: string]: unknown };
  statistics?: Record<string, number>;
  [k: string]: unknown;
}

export interface ManifestDoc {
  wrist?: string;
  files?: { name?: string; relativePath?: string; objectKey?: string; durationMs?: number; size?: number; [k: string]: unknown }[];
  [k: string]: unknown;
}

export interface PlanBatch {
  session: string;
  device: string | null;
  branch: '组装' | '3.3' | null;
  deliveryPrefix: string;
  digest: string;
  startTime: string | null;
  items: { source: string; target: string; role: string; size: number }[];
  warnings: string[];
  notes: string[];
}

export interface AssemblyPlan {
  version: number;
  kind: 'assemble-publish';
  sitePrefix: string;
  windowS: number;
  gapLimitS: number;
  pairingBasis: 'meta.start_time';
  createdAt: string;
  siteDigest: string;
  warnings: string[];
  notes: string[];
  orphans: string[];
  batches: PlanBatch[];
}

export interface BuildPlanResult {
  plan: AssemblyPlan | null;
  /** 站点级结果，便于 check 子命令复用 */
  sessions: SessionResult[];
  orphans: string[];
  warnings: string[];
  notes: string[];
  blocking: string[];
}

// ---------------------------------------------------------------- 基础工具
export function normPrefix(value: string): string {
  if (!value) return '';
  return value.endsWith('/') ? value : value + '/';
}

function splitExt(name: string): string {
  const base = name.slice(name.lastIndexOf('/') + 1);
  const i = base.lastIndexOf('.');
  return i <= 0 ? '' : base.slice(i);
}

function basename(name: string): string {
  return name.slice(name.lastIndexOf('/') + 1);
}

const pad4 = (n: number) => String(n).padStart(4, '0');

/** 与 Python digest_of 同算法：sorted [key,size,lastModified] → JSON(紧凑,不转义中文) → sha256 */
export function digestOf(objects: OssObject[]): string {
  const rows = objects.map((o) => [o.key, o.size ?? 0, o.lastModified ?? ''] as [string, number, string]);
  rows.sort((a, b) => {
    if (a[0] !== b[0]) return a[0] < b[0] ? -1 : 1;
    if (a[1] !== b[1]) return a[1] - b[1];
    if (a[2] !== b[2]) return a[2] < b[2] ? -1 : 1;
    return 0;
  });
  return createHash('sha256').update(JSON.stringify(rows), 'utf8').digest('hex');
}

// ---------------------------------------------------------------- 结构识别
export interface SiteScan {
  sessions: Record<string, OssObject[]>;
  wristDirs: Record<string, OssObject[]>;
  strays: OssObject[];
  extras: OssObject[];
}

export function siteScan(objects: OssObject[], sitePrefix: string): SiteScan {
  const prefix = normPrefix(sitePrefix);
  const sessions: Record<string, OssObject[]> = {};
  const wristDirs: Record<string, OssObject[]> = {};
  const strays: OssObject[] = [];
  const extras: OssObject[] = [];
  for (const obj of objects) {
    const key = obj.key;
    if (!key.startsWith(prefix)) continue;
    const rel = key.slice(prefix.length);
    if (!rel) continue;
    const head = rel.split('/')[0] ?? '';
    if (/^ego_.+/i.test(head)) {
      (sessions[head] ??= []).push(obj);
    } else if (/^wrist_.+_(left|right)$/i.test(head)) {
      (wristDirs[head] ??= []).push(obj);
    } else if (rel.includes('/')) {
      extras.push(obj);
    } else {
      strays.push(obj);
    }
  }
  return { sessions, wristDirs, strays, extras };
}

// ---------------------------------------------------------------- 命名规则
const ROLE_STEM: Record<string, string> = {
  video_left: 'ego_left_%04d',
  video_left_pts: 'ego_left_%04d_pts',
  video_right: 'ego_right_%04d',
  video_right_pts: 'ego_right_%04d_pts',
  video_left_side: 'ego_left_side_%04d',
  video_left_side_pts: 'ego_left_side_%04d_pts',
  video_right_side: 'ego_right_side_%04d',
  video_right_side_pts: 'ego_right_side_%04d_pts',
};
const UNNUMBERED_STEM: Record<string, string> = { audio: 'ego_audio', audio_pts: 'ego_audio_pts', imu: 'ego_imu' };
const NUMBERED_STEM: Record<string, string> = { audio: 'ego_audio_%04d', audio_pts: 'ego_audio_%04d_pts', imu: 'ego_imu_%04d' };
const FIXED_STEM: Record<string, string> = {
  calibration_camera: 'ego_calibration_camera',
  calibration_imu: 'ego_calibration_imu',
  capture: 'ego_capture',
};

export function expectedRoles(device: string | null | undefined): Set<string> | null {
  const base = ['audio', 'audio_pts', 'calibration_camera', 'calibration_imu', 'imu',
    'video_left', 'video_left_pts', 'video_right', 'video_right_pts'];
  if (device === 'EGO') return new Set(base);
  if (device === 'EGO-4B') {
    return new Set([...base, 'video_left_side', 'video_left_side_pts', 'video_right_side', 'video_right_side_pts']);
  }
  return null;
}

export function partNumber(relPath: string): number | null {
  const m = /part(\d+)/.exec(basename(relPath));
  return m ? Number(m[1]) : null;
}

/** 角色 + 源相对路径 -> ego/ 内客户规范名；未知角色返回 null */
export function roleTarget(role: string, relPath: string): string | null {
  const ext = splitExt(relPath);
  const num = partNumber(relPath);
  if (role in ROLE_STEM) return 'ego/' + (ROLE_STEM[role]!.replace('%04d', pad4(num ?? 1))) + ext;
  if (role in UNNUMBERED_STEM) {
    const stem = num === null ? UNNUMBERED_STEM[role]! : NUMBERED_STEM[role]!.replace('%04d', pad4(num));
    return 'ego/' + stem + ext;
  }
  if (role in FIXED_STEM) return 'ego/' + FIXED_STEM[role]! + ext;
  return null;
}

// ---------------------------------------------------------------- 时间解析
/** R10：只在 basename 上提取 14 位时间戳（禁止扫完整 key / 整个 manifest） */
export function clipStartMs(name: string): number | null {
  const m = /(20\d{12})/.exec(basename(name));
  if (!m) return null;
  const s = m[1]!;
  const y = Number(s.slice(0, 4)), mo = Number(s.slice(4, 6)), d = Number(s.slice(6, 8));
  const h = Number(s.slice(8, 10)), mi = Number(s.slice(10, 12)), sec = Number(s.slice(12, 14));
  const t = new Date(y, mo - 1, d, h, mi, sec).getTime();
  return Number.isNaN(t) ? null : t;
}

export function parseIsoMs(value: string | null | undefined): number | null {
  if (!value) return null;
  let text = value.trim();
  if (text.endsWith('Z')) text = text.slice(0, -1);
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})/.exec(text);
  if (!m) return null;
  const t = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6])).getTime();
  return Number.isNaN(t) ? null : t;
}

function isoLocal(ms: number): string {
  const d = new Date(ms);
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.000`;
}

// ---------------------------------------------------------------- 配对（R4-R8, R10-R11）
export interface PairResult {
  picked: { left: WristClip[]; right: WristClip[] };
  branch: '组装' | '3.3';
  warning: string | null;
}

export function pairWrist(
  clips: { left: WristClip[]; right: WristClip[] },
  egoStartMs: number,
  windowS = WINDOW_S,
  gapLimitS = GAP_LIMIT_S,
): PairResult {
  const picked: { left: WristClip[]; right: WristClip[] } = { left: [], right: [] };
  for (const side of ['left', 'right'] as const) {
    const all = clips[side];
    const cand = all.filter((c) => Math.abs(c.startMs - egoStartMs) / 1000 <= windowS)
      .sort((a, b) => a.startMs - b.startMs || a.name.localeCompare(b.name));
    const extended = [...cand];
    const inSet = new Set(cand.map((c) => c.objectKey));
    const rest = all.filter((c) => !inSet.has(c.objectKey));
    while (extended.length) {
      const cur = extended[extended.length - 1]!;
      const nxt = rest.find((c) => c.startMs > cur.startMs);
      if (!nxt) break;
      const gap = (nxt.startMs - cur.startMs) / 1000 - cur.durS;
      if (-gapLimitS <= gap && gap <= gapLimitS) {
        extended.push(nxt);
        rest.splice(rest.indexOf(nxt), 1);
      } else break;
    }
    picked[side] = extended;
  }
  const leftN = picked.left.length, rightN = picked.right.length;
  if (leftN && rightN) return { picked, branch: '组装', warning: null };
  if (!leftN && !rightN) return { picked, branch: '3.3', warning: null };
  return {
    picked: { left: [], right: [] },
    branch: '3.3',
    warning: `仅匹配到单侧（${leftN ? 'left' : 'right'}），两侧片段全部丢弃，按规则 3.3 只出 ego 文件`,
  };
}

// ---------------------------------------------------------------- 片段装载
export function loadClips(
  wristDirs: Record<string, OssObject[]>,
  readManifest: (key: string) => string,
): { clips: { left: WristClip[]; right: WristClip[] }; warnings: string[] } {
  const clips: { left: WristClip[]; right: WristClip[] } = { left: [], right: [] };
  const warnings: string[] = [];
  for (const dirname of Object.keys(wristDirs).sort()) {
    const sm = /^wrist_.+_(left|right)$/i.exec(dirname);
    if (!sm) continue;
    const side = sm[1]!.toLowerCase() as 'left' | 'right';
    const objs = wristDirs[dirname]!;
    const manObj = objs.find((o) => basename(o.key) === '_manifest.json');
    if (!manObj) {
      warnings.push(`${dirname}/ 缺少 _manifest.json，无法读取片段时长（该文件夹跳过）`);
      continue;
    }
    let man: ManifestDoc;
    try {
      man = JSON.parse(readManifest(manObj.key)) as ManifestDoc;
    } catch (err) {
      warnings.push(`${dirname}/ 的 _manifest.json 读取失败：${String(err)}`);
      continue;
    }
    if (man.wrist && man.wrist.toLowerCase() !== 'wrist_' + side) {
      warnings.push(`${dirname}/ 目录名与 manifest.wrist(${man.wrist}) 不一致，以目录名为准`);
    }
    const dirPrefix = normPrefix(manObj.key.slice(0, manObj.key.lastIndexOf('/') + 1));
    for (const f of man.files ?? []) {
      const name = f.name ?? '';
      if (!name) continue;
      const key = f.objectKey || (dirPrefix + (f.relativePath || name));
      const startMs = clipStartMs(name);
      if (startMs === null) {
        warnings.push(`${dirname}/ 片段名无 14 位时间戳，跳过：${name}`);
        continue;
      }
      clips[side].push({
        dir: dirname, name, objectKey: key, startMs,
        durS: (f.durationMs ?? 0) / 1000,
      });
    }
  }
  for (const side of ['left', 'right'] as const) {
    clips[side].sort((a, b) => a.startMs - b.startMs || a.name.localeCompare(b.name));
  }
  return { clips, warnings };
}

// ---------------------------------------------------------------- 会话分析
export interface AnalyzeArgs {
  sessionName: string;
  objs: OssObject[];
  clips: { left: WristClip[]; right: WristClip[] };
  sizes: Record<string, number>;
  readMeta: (key: string) => string;
  windowS?: number;
  gapLimitS?: number;
  frameDiffMax?: number;
}

export function analyzeSession(args: AnalyzeArgs): SessionResult {
  const { sessionName: session, objs, clips, sizes, readMeta } = args;
  const windowS = args.windowS ?? WINDOW_S;
  const gapLimitS = args.gapLimitS ?? GAP_LIMIT_S;
  const frameDiffMax = args.frameDiffMax ?? FRAME_DIFF_MAX;
  const blocking: string[] = [];
  const warnings: string[] = [];
  const notes: string[] = [];
  const pairDetail: Record<string, string[]> = {};

  const firstKey = objs[0]?.key;
  if (!firstKey) {
    return { session, device: null, branch: null, items: [], blocking: ['会话无对象'], warnings, notes, pairDetail, startTime: null, egoDurS: null };
  }
  const idx = firstKey.indexOf(session);
  const sessionPrefix = firstKey.slice(0, idx + session.length) + '/';
  const keys = new Set(objs.map((o) => o.key));

  const bail = (device: string | null = null): SessionResult => ({
    session, device, branch: null, items: [], blocking, warnings, notes, pairDetail, startTime: null, egoDurS: null,
  });

  // meta_*.json（会话根，恰好 1 个）
  const metas = objs.filter((o) => {
    const rel = o.key.slice(sessionPrefix.length);
    return o.key.startsWith(sessionPrefix) && !rel.includes('/') && /^meta_.*\.json$/i.test(rel);
  }).map((o) => o.key);
  if (metas.length !== 1) {
    blocking.push(`会话根的 meta_*.json 应恰好 1 个，实际 ${metas.length} 个`);
    return bail();
  }
  const metaKey = metas[0]!;
  let meta: MetaDoc;
  try {
    meta = JSON.parse(readMeta(metaKey)) as MetaDoc;
  } catch (err) {
    blocking.push(`meta_*.json 读取失败：${String(err)}`);
    return bail();
  }

  const device = meta.device?.name ?? null;
  const roles = expectedRoles(device);
  if (roles === null) {
    blocking.push(`未知设备类型 meta.device.name=${JSON.stringify(device)}（只支持 EGO / EGO-4B）`);
    return bail(device);
  }
  const filesMap = meta.files ?? {};
  const recording = meta.recording ?? {};
  const statistics = meta.statistics ?? {};

  // ego/ 角色 -> 客户规范名 + ego/ego_meta.json（R-04）
  const items: AssemblyItem[] = [{
    source: metaKey, target: 'ego/ego_meta.json', role: 'meta',
    size: sizes[metaKey] ?? 0, part: 'ego',
  }];
  const covered = new Set<string>([metaKey]);
  const unknown = [...new Set(Object.keys(filesMap))].filter((r) => !roles.has(r)).sort();
  if (unknown.length) blocking.push(`meta.files 含该设备不支持的角色：${JSON.stringify(unknown)}`);
  const missing = [...roles].filter((r) => !(r in filesMap)).sort();
  if (missing.length) blocking.push(`meta.files 缺少角色：${JSON.stringify(missing)}`);
  for (const role of Object.keys(filesMap).sort()) {
    const rel = filesMap[role]!;
    const src = sessionPrefix + rel;
    const target = roleTarget(role, rel);
    if (target === null) {
      blocking.push(`无法为角色 ${role} 生成规范名（源 ${rel}）`);
      continue;
    }
    if (!keys.has(src)) {
      blocking.push(`meta.files 指向的对象不存在：${role} -> ${rel}`);
      continue;
    }
    covered.add(src);
    items.push({ source: src, target, role, size: sizes[src] ?? 0, part: 'ego' });
  }

  // R15：段号齐平
  const segSets: Record<string, Set<number>> = {};
  for (const role of [...roles].sort()) {
    if (role.startsWith('video_') && !role.endsWith('_pts') && role in filesMap) {
      segSets[role] = new Set([partNumber(filesMap[role]!) ?? 1]);
    }
  }
  const segRoles = Object.keys(segSets).sort();
  if (segRoles.length) {
    const ref = segRoles[0]!;
    const refVal = [...segSets[ref]!].join(',');
    for (const role of segRoles) {
      if ([...segSets[role]!].join(',') !== refVal) {
        blocking.push(`视频段号不齐平：${ref}=${refVal} vs ${role}=${[...segSets[role]!].join(',')}`);
      }
    }
  }
  // R15：帧数极差
  const fcs = Object.entries(statistics).filter(([k, v]) => /^video_\w+_frame_count$/.test(k) && typeof v === 'number');
  if (fcs.length >= 2) {
    const vals = fcs.map(([, v]) => v as number);
    const spread = Math.max(...vals) - Math.min(...vals);
    if (spread > frameDiffMax) {
      warnings.push(`视频帧数极差 ${spread} 帧 > ${frameDiffMax}，请人工复核：${JSON.stringify(Object.fromEntries(fcs))}`);
    }
  }

  // 会话内其余对象：白名单 / R16
  for (const o of objs) {
    const key = o.key;
    if (!key.startsWith(sessionPrefix)) continue;
    const rel = key.slice(sessionPrefix.length);
    if (!rel || covered.has(key)) continue;
    if (rel.startsWith('_download/') || rel.includes('/_download/')) continue;
    if (/^_upload_info\.json$/i.test(rel)) {
      notes.push('_upload_info.json 属 APP 上传态，不作为交付物（R16），源对象保留');
      continue;
    }
    if (/^_manifest\.json$/i.test(rel)) {
      notes.push('_manifest.json 属 APP 上传态，不作为交付物（R16），源对象保留');
      continue;
    }
    blocking.push(`会话内白名单外的对象（meta.files 未登记）：${rel}`);
  }

  // 配对（R4-R8）
  const startMs = parseIsoMs(recording.start_time);
  let branch: '组装' | '3.3' | null = null;
  const egoDurS = recording.camera_duration_sec ?? recording.duration_sec ?? null;
  if (startMs === null) {
    blocking.push('meta.recording.start_time 缺失或不可解析，无法配对');
  } else {
    const pr = pairWrist(clips, startMs, windowS, gapLimitS);
    branch = pr.branch;
    if (pr.warning) warnings.push(pr.warning);
    const matched = new Set<string>();
    for (const side of ['left', 'right'] as const) {
      pr.picked[side].forEach((clip, i) => {
        const ext = splitExt(clip.name) || '.MP4';
        const target = `wrist_${side}/${i + 1}${ext}`;
        items.push({ source: clip.objectKey, target, role: 'wrist_' + side, size: sizes[clip.objectKey] ?? 0, part: 'wrist' });
        matched.add(clip.objectKey);
        const delta = Math.round((clip.startMs - startMs) / 1000);
        (pairDetail[side] ??= []).push(`${clip.name} -> ${target}  Δ=${delta >= 0 ? '+' : ''}${delta}s dur=${clip.durS.toFixed(0)}s`);
      });
    }
    for (const side of ['left', 'right'] as const) {
      for (const c of clips[side]) {
        if (!matched.has(c.objectKey) && Math.abs(c.startMs - startMs) / 1000 <= windowS * 4) {
          notes.push(`附近有未入组片段（可能属相邻会话）：${c.dir}/${c.name}`);
        }
      }
    }
  }
  return {
    session, device, branch, items, blocking, warnings, notes, pairDetail,
    startTime: startMs === null ? null : isoLocal(startMs),
    egoDurS,
  };
}

// ---------------------------------------------------------------- Plan 聚合
export interface BuildPlanArgs {
  objects: OssObject[];
  sitePrefix: string;
  deliveryRoot: string;
  readMeta: (key: string) => string;
  readManifest: (key: string) => string;
  windowS?: number;
  gapLimitS?: number;
  frameDiffMax?: number;
  createdAt?: string;
}

export function buildPlan(args: BuildPlanArgs): BuildPlanResult {
  const prefix = normPrefix(args.sitePrefix);
  const site = siteScan(args.objects, prefix);
  const sizes: Record<string, number> = {};
  for (const o of args.objects) sizes[o.key] = o.size ?? 0;
  const { clips, warnings: clipWarnings } = loadClips(site.wristDirs, args.readManifest);
  const allWarnings = [...clipWarnings];
  const allNotes: string[] = [];
  const sessions: SessionResult[] = [];
  for (const name of Object.keys(site.sessions).sort()) {
    sessions.push(analyzeSession({
      sessionName: name, objs: site.sessions[name]!, clips, sizes,
      readMeta: args.readMeta, windowS: args.windowS, gapLimitS: args.gapLimitS, frameDiffMax: args.frameDiffMax,
    }));
  }
  const blocking: string[] = [];
  for (const r of sessions) {
    blocking.push(...r.blocking);
    allWarnings.push(...r.warnings);
    allNotes.push(...r.notes);
  }

  // 站点级全局孤立片段（信息级，不阻塞）
  const matched = new Set<string>();
  for (const r of sessions) for (const i of r.items) if (i.part === 'wrist') matched.add(i.source);
  const orphans: string[] = [];
  for (const side of ['left', 'right'] as const) {
    for (const c of clips[side]) {
      if (!matched.has(c.objectKey)) orphans.push(`${c.dir}/${c.name}`);
    }
  }

  if (blocking.length) {
    return { plan: null, sessions, orphans, warnings: allWarnings, notes: allNotes, blocking };
  }

  // batches（仅无阻塞会话）
  const batches: PlanBatch[] = [];
  for (const r of sessions) {
    if (r.blocking.length) continue;
    const deliveryPrefix = normPrefix(args.deliveryRoot) + r.session + '/';
    const srcKeys = new Set(r.items.map((i) => i.source));
    batches.push({
      session: r.session, device: r.device, branch: r.branch,
      deliveryPrefix,
      digest: digestOf(args.objects.filter((o) => srcKeys.has(o.key))),
      startTime: r.startTime,
      items: r.items.map((i) => ({ source: i.source, target: i.target, role: i.role, size: i.size })),
      warnings: r.warnings, notes: r.notes,
    });
  }

  // 交付 key 冲突检测
  const seen = new Map<string, string>();
  for (const b of batches) for (const i of b.items) {
    const dk = b.deliveryPrefix + i.target;
    if (seen.has(dk)) {
      blocking.push(`两个源会得到同一个交付 key：${seen.get(dk)} 与 ${i.source} -> ${dk}`);
    } else seen.set(dk, i.source);
  }
  if (blocking.length) {
    return { plan: null, sessions, orphans, warnings: allWarnings, notes: allNotes, blocking };
  }

  const plan: AssemblyPlan = {
    version: PLAN_VERSION, kind: 'assemble-publish', sitePrefix: prefix,
    windowS: args.windowS ?? WINDOW_S, gapLimitS: args.gapLimitS ?? GAP_LIMIT_S,
    pairingBasis: 'meta.start_time',
    createdAt: args.createdAt ?? new Date().toISOString(),
    siteDigest: digestOf(args.objects),
    warnings: allWarnings, notes: allNotes, orphans, batches,
  };
  return { plan, sessions, orphans, warnings: allWarnings, notes: allNotes, blocking };
}
