#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
EGO 组装 + 改名 + 发布交付 —— OSS Embodied Studio 组装版（步骤 3+4 合并）

实现《assemble-rename-spec-v1》（含 R-01 修订 / R16）：对 APP 原始上传态
（EGO 会话目录 partNNNN/ + 根目录散放标定 + Wrist_* 跨目录片段）做
结构归一化 + 多源配对 + 客户规范命名，生成清单，经用户确认后逐「会话批次」
调用 /publish。源对象一律只读、不删、不改名。

与 ego-batch-rename-for-OSS 的关系：
  - 原 skill 冻结不动，继续服务「已规范组织好的会话目录」的改名复核；
  - 本 skill 面向「站点根」（如 MAIN_3files/），新增组装（多源配对）能力，
    analyze 重写为角色表驱动（meta.files），不再依赖目录已规范。

子命令：
  check    只读体检站点根：逐会话输出配对结果与验收预检报告
  plan     只读生成组装+改名清单（多会话批次），写本地 JSON，等待用户确认
  publish  读取已确认的 plan，逐会话批次调用 /publish（不加 --apply 则 dry-run）
  verify   只读复检交付目录：对象集合与计划完全一致
  links    取某次交付的下载链接

仅用 Python 标准库，兼容 3.9+（不要用 datetime.UTC / match 语句）。
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime

PLAN_VERSION = 2
DEFAULT_BASE = os.environ.get('OES_BASE', 'http://127.0.0.1:8787')
DEFAULT_PASSWORD = os.environ.get('OES_PASSWORD', '')

# 规则参数（spec-v1 冻结值，可按需覆写）
WINDOW_S = 90          # R4/R5：配对窗口 ±90s，基准 meta.recording.start_time
GAP_LIMIT_S = 30       # R6：相邻片段首尾相接判据 −30s ≤ gap ≤ 30s
FRAME_DIFF_MAX = 30    # R15：video_*_frame_count 极差上限（告警级）

OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))
PLAIN_OPENER = urllib.request.build_opener()


def api(base, method, path, body=None, password='', use_proxy=False, timeout=90):
    url = base.rstrip('/') + path
    data = None if body is None else json.dumps(body, ensure_ascii=False).encode('utf-8')
    headers = {}
    if data is not None:
        headers['Content-Type'] = 'application/json'
    if password:
        headers['Authorization'] = 'Bearer ' + password
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    opener = PLAIN_OPENER if use_proxy else OPENER
    try:
        with opener.open(req, timeout=timeout) as res:
            payload = res.read().decode('utf-8')
    except urllib.error.HTTPError as err:
        detail = err.read().decode('utf-8', 'replace')
        try:
            detail = json.loads(detail).get('error', {}).get('message', detail)
        except (ValueError, AttributeError):
            pass
        raise RuntimeError('%s %s -> HTTP %s: %s' % (method, path, err.code, detail))
    except urllib.error.URLError as err:
        raise RuntimeError('%s %s -> 连接失败: %s' % (method, path, err.reason))
    try:
        return json.loads(payload)
    except ValueError:
        raise RuntimeError('%s %s -> 返回的不是 JSON: %s' % (method, path, payload[:200]))


def q(value):
    return urllib.parse.quote(value, safe='')


def get_raw_text(base, bucket, key, password='', use_proxy=False):
    path = '/api/buckets/%s/raw?%s' % (q(bucket), urllib.parse.urlencode({'key': key}))
    req = urllib.request.Request(base.rstrip('/') + path, method='GET')
    if password:
        req.add_header('Authorization', 'Bearer ' + password)
    opener = PLAIN_OPENER if use_proxy else OPENER
    with opener.open(req, timeout=60) as res:
        return res.read()


def list_objects(base, bucket, prefix, password='', use_proxy=False):
    """列全某个前缀下的所有对象（自动翻页）。"""
    out, token = [], None
    while True:
        body = {'prefix': prefix, 'recursive': True, 'limit': 5000}
        if token:
            body['token'] = token
        res = api(base, 'POST', '/api/buckets/%s/list' % q(bucket), body, password, use_proxy)
        out.extend(res.get('objects') or [])
        token = res.get('nextToken')
        if not token:
            break
        if len(out) > 500000:
            raise RuntimeError('对象数量异常，停止翻页')
    return out


def wait_job(base, job_id, password='', use_proxy=False, timeout=900):
    deadline = time.time() + timeout
    while True:
        job = api(base, 'GET', '/api/jobs/%s?wait=30' % q(job_id), None, password, use_proxy, timeout=90)
        if job.get('status') != 'running':
            return job
        if time.time() > deadline:
            raise RuntimeError('发布任务超时，任务 id=%s' % job_id)


def norm_prefix(value):
    if not value:
        return ''
    return value if value.endswith('/') else value + '/'


def digest_of(objects):
    rows = sorted([[o['key'], o.get('size', 0), o.get('lastModified', '')] for o in objects])
    return hashlib.sha256(json.dumps(rows, ensure_ascii=False, separators=(',', ':')).encode('utf-8')).hexdigest()


# ---------------------------------------------------------------- 结构识别
def site_scan(objects, site_prefix):
    """把站点根下的对象分组成 EGO 会话 / Wrist 片段文件夹 / 其他。

    返回 {sessions: {会话目录名: [obj]}, wrist_dirs: {目录名: [obj]},
          strays: [obj], extras: [obj]}
      strays: 站点根下直接散放的文件
      extras: 站点根下的其他顶层目录（非 EGO_/Wrist_ 前缀）
    """
    prefix = norm_prefix(site_prefix)
    sessions, wrist_dirs, strays, extras = {}, {}, [], []
    for obj in objects:
        key = obj['key']
        if not key.startswith(prefix):
            continue
        rel = key[len(prefix):]
        if not rel:
            continue
        head = rel.split('/')[0]
        if re.match(r'(?i)^ego_.+', head):
            sessions.setdefault(head, []).append(obj)
        elif re.match(r'(?i)^wrist_.+_(left|right)$', head):
            wrist_dirs.setdefault(head, []).append(obj)
        elif '/' in rel:
            extras.append(obj)
        else:
            strays.append(obj)
    return {'sessions': sessions, 'wrist_dirs': wrist_dirs, 'strays': strays, 'extras': extras}


# ---------------------------------------------------------------- 命名规则
# R12：写法 A 扁平；角色驱动（meta.files）；段号取 part(\d+) 补 4 位；扩展名沿用源文件
ROLE_STEM = {
    'video_left':          'ego_left_%04d',
    'video_left_pts':      'ego_left_%04d_pts',
    'video_right':         'ego_right_%04d',
    'video_right_pts':     'ego_right_%04d_pts',
    'video_left_side':     'ego_left_side_%04d',
    'video_left_side_pts': 'ego_left_side_%04d_pts',
    'video_right_side':    'ego_right_side_%04d',
    'video_right_side_pts': 'ego_right_side_%04d_pts',
}
UNNUMBERED_STEM = {   # 源文件不带 part 段号时的整段形态（IMU/音频两种形态不得并存）
    'audio':     'ego_audio',
    'audio_pts': 'ego_audio_pts',
    'imu':       'ego_imu',
}
NUMBERED_STEM = {
    'audio':     'ego_audio_%04d',
    'audio_pts': 'ego_audio_%04d_pts',
    'imu':       'ego_imu_%04d',
}
FIXED_STEM = {
    'calibration_camera': 'ego_calibration_camera',
    'calibration_imu':    'ego_calibration_imu',
    'capture':            'ego_capture',
}


def expected_roles(device):
    base = {'audio', 'audio_pts', 'calibration_camera', 'calibration_imu', 'imu',
            'video_left', 'video_left_pts', 'video_right', 'video_right_pts'}
    if device == 'EGO':
        return base
    if device == 'EGO-4B':
        return base | {'video_left_side', 'video_left_side_pts',
                       'video_right_side', 'video_right_side_pts'}
    return None


def part_number(rel_path):
    m = re.search(r'part(\d+)', os.path.basename(rel_path))
    return int(m.group(1)) if m else None


def role_target(role, rel_path):
    """角色 + 源相对路径 -> ego/ 内客户规范名；未知角色返回 None。"""
    ext = os.path.splitext(rel_path)[1]
    num = part_number(rel_path)
    if role in ROLE_STEM:
        return 'ego/' + (ROLE_STEM[role] % (num or 1)) + ext
    if role in UNNUMBERED_STEM:
        stem = UNNUMBERED_STEM[role] if num is None else (NUMBERED_STEM[role] % num)
        return 'ego/' + stem + ext
    if role in FIXED_STEM:
        return 'ego/' + FIXED_STEM[role] + ext
    return None


# ---------------------------------------------------------------- 配对（R4-R8, R10-R11）
def clip_start_dt(name):
    """R10：只在 basename 上提取 14 位时间戳（禁止扫完整 key / 整个 manifest）。"""
    m = re.search(r'(20\d{12})', os.path.basename(name))
    if not m:
        return None
    try:
        return datetime.strptime(m.group(1), '%Y%m%d%H%M%S')
    except ValueError:
        return None


def parse_iso(value):
    if not value:
        return None
    text = value.strip()
    if text.endswith('Z'):
        text = text[:-1]
    try:
        return datetime.fromisoformat(text)
    except ValueError:
        return None


def load_clips(base, bucket, wrist_dirs, sizes, password='', use_proxy=False):
    """读取每个 Wrist 文件夹的 _manifest.json，返回 ({side: [clip]}, warnings)。

    clip = {dir, name, object_key, start, dur_s}
    """
    clips = {'left': [], 'right': []}
    warnings = []
    for dirname, objs in sorted(wrist_dirs.items()):
        m = re.match(r'(?i)^wrist_.+_(left|right)$', dirname)
        side = m.group(1).lower()
        man_key = None
        for o in objs:
            if o['key'].rsplit('/', 1)[-1] == '_manifest.json':
                man_key = o['key']
                break
        if not man_key:
            warnings.append('%s/ 缺少 _manifest.json，无法读取片段时长（该文件夹跳过）' % dirname)
            continue
        try:
            man = json.loads(get_raw_text(base, bucket, man_key, password, use_proxy).decode('utf-8'))
        except (RuntimeError, ValueError, OSError) as err:
            warnings.append('%s/ 的 _manifest.json 读取失败：%s' % (dirname, err))
            continue
        if man.get('wrist') and man['wrist'].lower() != 'wrist_' + side:
            warnings.append('%s/ 目录名与 manifest.wrist(%s) 不一致，以目录名为准' % (dirname, man['wrist']))
        for f in man.get('files') or []:
            name = f.get('name') or ''
            if not name:
                continue
            key = f.get('objectKey') or (norm_prefix(os.path.dirname(man_key)) + (f.get('relativePath') or name))
            start = clip_start_dt(name)
            if start is None:
                warnings.append('%s/ 片段名无 14 位时间戳，跳过：%s' % (dirname, name))
                continue
            if key not in sizes:
                warnings.append('%s/ manifest 指向的对象不存在：%s' % (dirname, key))
                continue
            clips[side].append({'dir': dirname, 'name': name, 'object_key': key,
                                'start': start, 'dur_s': (f.get('durationMs') or 0) / 1000.0})
    for side in ('left', 'right'):
        clips[side].sort(key=lambda c: (c['start'], c['name']))
    return clips, warnings


def pair_wrist(clips, ego_start, window_s=WINDOW_S, gap_limit_s=GAP_LIMIT_S):
    """R4-R8 配对。返回 (picked, branch, warning)。"""
    picked = {}
    for side in ('left', 'right'):
        cand = [c for c in clips[side]
                if abs((c['start'] - ego_start).total_seconds()) <= window_s]
        cand.sort(key=lambda c: (c['start'], c['name']))
        # R6：从窗口内最后一段往后按「首尾相接 gap」连续纳入
        extended = list(cand)
        rest = [c for c in clips[side] if c not in cand]
        while extended:
            cur = extended[-1]
            nxt = next((c for c in rest if c['start'] > cur['start']), None)
            if nxt is None:
                break
            gap = (nxt['start'] - cur['start']).total_seconds() - cur['dur_s']
            if -gap_limit_s <= gap <= gap_limit_s:
                extended.append(nxt)
                rest.remove(nxt)
            else:
                break
        picked[side] = extended
    left_n, right_n = len(picked['left']), len(picked['right'])
    if left_n and right_n:
        return picked, '组装', None
    if left_n == 0 and right_n == 0:
        return picked, '3.3', None           # R8：两侧都无，正常分支，不告警
    # R7：仅单侧命中 -> 两侧全部丢弃 + 告警，走 3.3
    return {'left': [], 'right': []}, '3.3', \
        '仅匹配到单侧（%s），两侧片段全部丢弃，按规则 3.3 只出 ego 文件' % ('left' if left_n else 'right')


# ---------------------------------------------------------------- 会话分析
def analyze_session(base, bucket, session_name, objs, clips, sizes,
                    password='', use_proxy=False, window_s=WINDOW_S, gap_limit_s=GAP_LIMIT_S):
    """单个 EGO 会话：结构归一化 + 配对 + 命名。"""
    blocking, warnings, notes = [], [], []
    first_key = objs[0]['key']
    session_prefix = first_key[:first_key.index(session_name) + len(session_name)] + '/'
    keys = {o['key'] for o in objs}

    def bail(device=None):
        return {'session': session_name, 'device': device, 'branch': None, 'items': [],
                'blocking': blocking, 'warnings': warnings, 'notes': notes,
                'pair_detail': {}, 'start_time': None, 'ego_dur_s': None}

    # ---- meta_*.json（会话根，恰好 1 个）----
    metas = [o['key'] for o in objs
             if o['key'].startswith(session_prefix)
             and '/' not in o['key'][len(session_prefix):]
             and re.match(r'(?i)^meta_.*\.json$', o['key'][len(session_prefix):])]
    if len(metas) != 1:
        blocking.append('会话根的 meta_*.json 应恰好 1 个，实际 %d 个' % len(metas))
        return bail()
    try:
        meta = json.loads(get_raw_text(base, bucket, metas[0], password, use_proxy).decode('utf-8'))
    except (RuntimeError, ValueError, OSError) as err:
        blocking.append('meta_*.json 读取失败：%s' % err)
        return bail()

    device = (meta.get('device') or {}).get('name')
    roles = expected_roles(device)
    if roles is None:
        blocking.append('未知设备类型 meta.device.name=%r（只支持 EGO / EGO-4B）' % device)
        return bail(device)
    files_map = meta.get('files') or {}
    recording = meta.get('recording') or {}
    statistics = meta.get('statistics') or {}

    # ---- ego/ 角色 -> 客户规范名（R12）+ ego/ego_meta.json（R-04 修订：meta 归 ego/）----
    items = [{'source': metas[0], 'target': 'ego/ego_meta.json', 'role': 'meta',
              'size': sizes.get(metas[0], 0), 'part': 'ego'}]
    covered = {metas[0]}
    unknown = sorted(set(files_map) - roles)
    if unknown:
        blocking.append('meta.files 含该设备不支持的角色：%s' % unknown)
    missing_roles = sorted(roles - set(files_map))
    if missing_roles:
        blocking.append('meta.files 缺少角色：%s' % missing_roles)
    for role in sorted(files_map):
        rel = files_map[role]
        src = session_prefix + rel
        target = role_target(role, rel)
        if target is None:
            blocking.append('无法为角色 %s 生成规范名（源 %s）' % (role, rel))
            continue
        if src not in keys:
            blocking.append('meta.files 指向的对象不存在：%s -> %s' % (role, rel))
            continue
        covered.add(src)
        items.append({'source': src, 'target': target, 'role': role,
                      'size': sizes.get(src, 0), 'part': 'ego' if target.startswith('ego/') else 'metadata'})

    # R15：段号齐平（双路/四路）
    seg_sets = {}
    for role in sorted(roles):
        if role.startswith('video_') and not role.endswith('_pts') and role in files_map:
            seg_sets[role] = {part_number(files_map[role]) or 1}
    if seg_sets:
        ref_role = sorted(seg_sets)[0]
        for role, s in seg_sets.items():
            if s != seg_sets[ref_role]:
                blocking.append('视频段号不齐平：%s=%s vs %s=%s'
                               % (ref_role, sorted(seg_sets[ref_role]), role, sorted(s)))
    # R15：帧数极差（video_*_frame_count，不算 audio_frame_count）
    fcs = {k: v for k, v in statistics.items()
           if re.fullmatch(r'video_\w+_frame_count', k) and isinstance(v, (int, float))}
    if len(fcs) >= 2 and max(fcs.values()) - min(fcs.values()) > FRAME_DIFF_MAX:
        warnings.append('视频帧数极差 %d 帧 > %d，请人工复核：%s'
                        % (max(fcs.values()) - min(fcs.values()), FRAME_DIFF_MAX, fcs))

    # ---- 会话内其余对象：白名单 / R16 ----
    for o in objs:
        key = o['key']
        if not key.startswith(session_prefix):
            continue
        rel = key[len(session_prefix):]
        if not rel or key in covered:
            continue
        if rel.startswith('_download/') or '/_download/' in rel:
            continue
        if re.match(r'(?i)^_upload_info\.json$', rel):
            notes.append('_upload_info.json 属 APP 上传态，不作为交付物（R16），源对象保留')
            continue
        if re.match(r'(?i)^_manifest\.json$', rel):
            notes.append('_manifest.json 属 APP 上传态，不作为交付物（R16），源对象保留')
            continue
        blocking.append('会话内白名单外的对象（meta.files 未登记）：%s' % rel)

    # ---- 配对（R4-R8）----
    pair_detail = {}
    start_time = parse_iso(recording.get('start_time'))
    branch = None
    if start_time is None:
        blocking.append('meta.recording.start_time 缺失或不可解析，无法配对')
    else:
        ego_dur_s = recording.get('camera_duration_sec', recording.get('duration_sec')) or 0
        picked, branch, warning = pair_wrist(clips, start_time, window_s, gap_limit_s)
        if warning:
            warnings.append(warning)
        matched_keys = set()
        for side in ('left', 'right'):
            for idx, clip in enumerate(picked[side], start=1):
                ext = os.path.splitext(clip['name'])[1] or '.MP4'
                target = 'wrist_%s/%d%s' % (side, idx, ext)
                items.append({'source': clip['object_key'],
                              'target': target,
                              'role': 'wrist_' + side,
                              'size': sizes.get(clip['object_key'], 0), 'part': 'wrist'})
                matched_keys.add(clip['object_key'])
                pair_detail.setdefault(side, []).append(
                    '%s -> %s  Δ=%+ds dur=%.0fs'
                    % (clip['name'], target,
                       (clip['start'] - start_time).total_seconds(), clip['dur_s']))
        for side in ('left', 'right'):
            for c in clips[side]:
                if c['object_key'] not in matched_keys and \
                        abs((c['start'] - start_time).total_seconds()) <= window_s * 4:
                    notes.append('附近有未入组片段（可能属相邻会话）：%s/%s' % (c['dir'], c['name']))
    return {'session': session_name, 'device': device, 'branch': branch, 'items': items,
            'blocking': blocking, 'warnings': warnings, 'notes': notes,
            'pair_detail': pair_detail,
            'start_time': start_time.isoformat() if start_time else None,
            'ego_dur_s': recording.get('camera_duration_sec', recording.get('duration_sec'))}


# ---------------------------------------------------------------- 报告与子命令
def print_session_report(res):
    print('\n▶ %s  [设备=%s, 分支=%s]' % (res['session'], res['device'], res['branch']))
    if res['start_time']:
        print('   基准 meta.start_time=%s | ego 时长 %.1fs' % (res['start_time'], res['ego_dur_s'] or 0))
    for side in ('left', 'right'):
        for line in res['pair_detail'].get(side, []):
            print('   %s %s' % (side, line))
    for b in res['blocking']:
        print('   ❌ [阻塞] %s' % b)
    for w in res['warnings']:
        print('   ⚠️  %s' % w)
    for n in res['notes']:
        print('   ℹ️  %s' % n)
    print('   items：%d 个（一次 publish 出完整会话）' % len(res['items']))


def do_scan(args):
    prefix = norm_prefix(args.prefix)
    objects = list_objects(args.base, args.bucket, prefix, args.password, args.use_proxy)
    if not objects:
        print('前缀下没有对象：%s' % prefix)
        return None, 2
    site = site_scan(objects, prefix)
    if not site['sessions']:
        print('站点根下没有 EGO_* 会话目录：%s' % prefix)
        return None, 2
    sizes = {o['key']: o.get('size', 0) for o in objects}
    clips, clip_warnings = load_clips(args.base, args.bucket, site['wrist_dirs'], sizes,
                                      args.password, args.use_proxy)
    session_filter = set(args.session or [])
    results = []
    for name in sorted(site['sessions']):
        if session_filter and name not in session_filter:
            continue
        results.append(analyze_session(args.base, args.bucket, name, site['sessions'][name],
                                       clips, sizes, args.password, args.use_proxy,
                                       args.window, args.gap_limit))
    # 站点级全局孤立片段：未被任何会话纳入的 wrist 片段（信息级，不阻塞）
    matched = {i['source'] for r in results for i in r['items'] if i['part'] == 'wrist'}
    orphans = ['%s/%s' % (c['dir'], c['name'])
               for side in ('left', 'right') for c in clips[side]
               if c['object_key'] not in matched]
    return {'site': site, 'objects': objects, 'sizes': sizes,
            'clips': clips, 'clip_warnings': clip_warnings, 'results': results,
            'orphans': orphans}, 0


def cmd_check(args):
    scan, rc = do_scan(args)
    if rc:
        return rc
    print('\n=== 组装体检：%s（只读）===' % norm_prefix(args.prefix))
    if scan['site']['strays']:
        print('⚠️  站点根下散放 %d 个文件（不在 EGO/Wrist 目录内，不参与交付）'
              % len(scan['site']['strays']))
    if scan['site']['extras']:
        print('⚠️  站点根下存在非 EGO_/Wrist_ 的顶层目录 %d 个对象（不参与交付）'
              % len(scan['site']['extras']))
    for w in scan['clip_warnings']:
        print('⚠️  %s' % w)
    for o in scan['orphans']:
        print('ℹ️  孤立片段（未被任何会话匹配，不阻塞）：%s' % o)
    blocking_total = 0
    for res in scan['results']:
        print_session_report(res)
        blocking_total += len(res['blocking'])
    print('\n合计：%d 个会话，阻塞项 %d，%s'
          % (len(scan['results']), blocking_total,
             '⛔ 存在阻塞，不可生成计划' if blocking_total else '✅ 无阻塞项，可执行 plan'))
    if args.json:
        print(json.dumps([{'session': r['session'], 'device': r['device'], 'branch': r['branch'],
                           'items': len(r['items']), 'blocking': r['blocking'],
                           'warnings': r['warnings']} for r in scan['results']], ensure_ascii=False))
    return 1 if blocking_total else 0


def cmd_plan(args):
    scan, rc = do_scan(args)
    if rc:
        return rc
    objects, site = scan['objects'], scan['site']
    batches, all_warnings, all_notes, blocking_total = [], list(scan['clip_warnings']), [], 0
    for res in scan['results']:
        print_session_report(res)
        blocking_total += len(res['blocking'])
        all_warnings.extend(res['warnings'])
        all_notes.extend(res['notes'])
        if res['blocking']:
            continue
        delivery = norm_prefix(args.delivery_root) + res['session'] + '/'
        src_keys = {i['source'] for i in res['items']}
        batches.append({
            'session': res['session'], 'device': res['device'], 'branch': res['branch'],
            'delivery_prefix': delivery,
            'digest': digest_of([o for o in objects if o['key'] in src_keys]),
            'start_time': res['start_time'],
            'items': [{'source': i['source'], 'target': i['target'], 'role': i['role'],
                       'size': i['size']} for i in res['items']],
            'warnings': res['warnings'], 'notes': res['notes'],
        })
    if blocking_total:
        print('\n⛔ %d 个阻塞项，已中止生成计划。请先修正源数据（本 skill 不删除、不改动源对象）。' % blocking_total)
        return 2
    seen = {}
    for b in batches:
        for i in b['items']:
            dk = b['delivery_prefix'] + i['target']
            if dk in seen:
                print('⛔ 两个源会得到同一个交付 key：%s 与 %s -> %s' % (seen[dk], i['source'], dk))
                return 2
            seen[dk] = i['source']
    plan = {
        'version': PLAN_VERSION, 'kind': 'assemble-publish',
        'base': args.base, 'bucket': args.bucket, 'site_prefix': norm_prefix(args.prefix),
        'window_s': args.window, 'gap_limit_s': args.gap_limit,
        'pairing_basis': 'meta.start_time',
        'created_at': datetime.now().astimezone().isoformat(),
        'site_digest': digest_of(objects),
        'warnings': all_warnings, 'notes': all_notes,
        'orphans': scan['orphans'],
        'batches': batches,
    }
    out = args.out or ('/tmp/ego-oss-assemble-plan-%s.json'
                       % re.sub(r'[^0-9A-Za-z_-]', '_', norm_prefix(args.prefix).strip('/'))[-60:])
    with open(out, 'w', encoding='utf-8') as fh:
        json.dump(plan, fh, ensure_ascii=False, indent=2)
    total = sum(len(b['items']) for b in batches)
    print('\n📋 计划已写入：%s' % out)
    print('   会话批次 %d 个 / 待发布 %d 个文件；交付根 %s<会话名>/'
          % (len(batches), total, norm_prefix(args.delivery_root)))
    print('   ⚠️ 把上面的组装+命名清单交用户核对，得到明确确认后才可执行 publish。')
    print('   源文件全部保留：不删除、不改名、不写入会话前缀。')
    return 0


def cmd_publish(args):
    with open(args.plan, 'r', encoding='utf-8') as fh:
        plan = json.load(fh)
    if plan.get('version') != PLAN_VERSION or plan.get('kind') != 'assemble-publish':
        raise RuntimeError('计划文件版本或类型不支持（需要 assemble-publish v%d）' % PLAN_VERSION)
    base = args.base or plan['base']
    bucket = plan['bucket']
    objects = list_objects(base, bucket, plan['site_prefix'], args.password, args.use_proxy)
    if digest_of(objects) != plan['site_digest']:
        raise RuntimeError('站点源对象在生成计划后发生了变化（site_digest 不一致），请重新执行 plan')
    for b in plan['batches']:
        missing = [i['source'] for i in b['items'] if not any(o['key'] == i['source'] for o in objects)]
        if missing:
            raise RuntimeError('批次 %s 的源对象已缺失 %d 个，请重新 plan：%s'
                              % (b['session'], len(missing), missing[:3]))
        targets = [i['target'] for i in b['items']]
        if len(targets) != len(set(targets)):
            raise RuntimeError('批次 %s 计划里出现重复目标名' % b['session'])
        existing = {o['key'] for o in list_objects(base, bucket, b['delivery_prefix'],
                                                  args.password, args.use_proxy)}
        conflict = [b['delivery_prefix'] + t for t in targets if b['delivery_prefix'] + t in existing]
        if conflict:
            raise RuntimeError('交付目录已存在 %d 个同名对象，拒绝覆盖（O1：重跑需先归档释放前缀）：%s'
                               % (len(conflict), conflict[:5]))
    print('预检通过：%d 个批次；站点 digest 一致；交付目录无重名。' % len(plan['batches']))
    if not args.apply:
        for b in plan['batches'][:2]:
            print('（dry-run）%s -> %s，%d 个文件' % (b['session'], b['delivery_prefix'], len(b['items'])))
        print('（dry-run）未提交。确认后加 --apply 执行。')
        return 0
    delivery_ids = []
    for b in plan['batches']:
        job = api(base, 'POST', '/api/buckets/%s/publish' % q(bucket),
                  {'prefix': b['delivery_prefix'], 'items': b['items']},
                  args.password, args.use_proxy)
        job = wait_job(base, job['id'], args.password, args.use_proxy)
        print('▶ %s：status=%s done=%s failed=%s total=%s 交付目录=%s'
              % (b['session'], job.get('status'), job.get('done'), job.get('failed'),
                 job.get('total'), b['delivery_prefix']))
        if job.get('errors'):
            for err in job['errors'][:20]:
                print('  ❌ %s' % err)
        if job.get('status') != 'done' or job.get('failed'):
            print('⛔ 批次 %s 发布失败，后续批次已停止。' % b['session'])
            return 1
        delivery_ids.append((b['session'], job.get('deliveryId')))
    print('\n✅ 全部 %d 个会话批次发布完成。' % len(delivery_ids))
    for session, did in delivery_ids:
        print('   %s：交付记录 id=%s' % (session, did))
        print('      取链接：python3 %s links --delivery-id %s' % (os.path.abspath(__file__), did))
    if args.verify:
        return verify_plan(plan, base, args)
    return 0


def verify_plan(plan, base, args):
    print('\n--- 复检交付目录（只读）---')
    ok = True
    for b in plan['batches']:
        got = {o['key'] for o in list_objects(base, plan['bucket'], b['delivery_prefix'],
                                              args.password, args.use_proxy)}
        got = {k for k in got if '/_download/' not in k}
        want = {b['delivery_prefix'] + i['target'] for i in b['items']}
        if got == want:
            print('  ✅ %s：交付对象 %d 个，与计划完全一致' % (b['session'], len(want)))
        else:
            ok = False
            print('  ❌ %s：缺 %s 多 %s' % (b['session'], sorted(want - got)[:5], sorted(got - want)[:5]))
    print('  %s' % ('✅ 复检通过' if ok else '⛔ 复检不一致'))
    return 0 if ok else 1


def cmd_verify(args):
    with open(args.plan, 'r', encoding='utf-8') as fh:
        plan = json.load(fh)
    return verify_plan(plan, args.base or plan['base'], args)


def cmd_links(args):
    res = api(args.base, 'POST', '/api/deliveries/%s/links' % q(args.delivery_id),
              {'expires': args.expires, 'tags': True}, args.password, args.use_proxy)
    links = res.get('links') or []
    print('共 %d 个链接：' % len(links))
    for item in links[:50]:
        print('  %s\n    %s' % (item.get('key'), item.get('url')))
    if len(links) > 50:
        print('  ... 其余 %d 个省略' % (len(links) - 50))
    if args.out:
        with open(args.out, 'w', encoding='utf-8') as fh:
            json.dump(res, fh, ensure_ascii=False, indent=2)
        print('已保存：%s' % args.out)
    return 0


def build_parser():
    p = argparse.ArgumentParser(description='EGO 组装 + 改名 + 发布交付（OSS Studio 组装版，步骤 3+4 合并）')
    common = argparse.ArgumentParser(add_help=False)
    common.add_argument('--base', default=None, help='OSS Studio 服务地址，默认 %s（publish 继承计划文件）' % DEFAULT_BASE)
    common.add_argument('--password', default=DEFAULT_PASSWORD, help='APP_PASSWORD（Bearer）')
    common.add_argument('--use-proxy', action='store_true', help='走系统代理（默认绕过，适配本地 127.0.0.1）')
    scan = argparse.ArgumentParser(add_help=False, parents=[common])
    scan.add_argument('--bucket', required=True)
    scan.add_argument('--prefix', required=True, help='站点根前缀，如 MAIN_3files/')
    scan.add_argument('--window', type=int, default=WINDOW_S, help='配对窗口秒数（默认 %d）' % WINDOW_S)
    scan.add_argument('--gap-limit', type=int, default=GAP_LIMIT_S, help='连续补齐 gap 阈值秒数（默认 %d）' % GAP_LIMIT_S)
    scan.add_argument('--session', action='append', help='只处理指定会话（可多次）')
    sub = p.add_subparsers(dest='cmd', required=True)

    c = sub.add_parser('check', parents=[scan], help='只读体检站点根')
    c.add_argument('--json', action='store_true')
    c.set_defaults(func=cmd_check)

    c = sub.add_parser('plan', parents=[scan], help='只读生成组装+改名清单（多会话批次）')
    c.add_argument('--delivery-root', default='delivery/', help='交付根（默认 delivery/，批前缀 = 根 + 会话名）')
    c.add_argument('--out', help='计划 JSON 的本地路径（默认 /tmp，不写入 OSS）')
    c.set_defaults(func=cmd_plan)

    c = sub.add_parser('publish', parents=[common], help='执行发布（需先 plan 并得到用户确认）')
    c.add_argument('--plan', required=True)
    c.add_argument('--apply', action='store_true', help='真正提交；不加则 dry-run')
    c.add_argument('--verify', action='store_true', help='发布后自动复检交付目录')
    c.set_defaults(func=cmd_publish)

    c = sub.add_parser('verify', parents=[common], help='只读复检交付目录（对照计划）')
    c.add_argument('--plan', required=True)
    c.set_defaults(func=cmd_verify)

    c = sub.add_parser('links', parents=[common], help='取交付下载链接')
    c.add_argument('--delivery-id', required=True)
    c.add_argument('--expires', type=int, default=604800)
    c.add_argument('--out')
    c.set_defaults(func=cmd_links)
    return p


def main():
    args = build_parser().parse_args()
    if args.cmd in ('check', 'plan') and not args.base:
        args.base = DEFAULT_BASE
    try:
        return args.func(args)
    except (RuntimeError, OSError, ValueError, KeyError) as err:
        print('⛔ %s' % err, file=sys.stderr)
        return 2


if __name__ == '__main__':
    sys.exit(main())
