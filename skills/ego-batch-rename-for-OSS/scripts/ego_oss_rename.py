#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
EGO 数采批次改名 —— OSS Embodied Studio 发布交付版

规则与 ~/.workbuddy/skills/ego-batch-rename 完全一致，只把执行层从
「本地 os.rename」换成「OSS Studio 的发布交付 API」：
逐文件提交 {source, target}，复制到交付目录并按客户规范命名，源文件一律保留。

子命令：
  check    只读体检（源会话或交付目录），输出验收报告
  plan     只读生成「旧名 → 新名」清单，写本地 JSON，等待用户确认
  publish  读取已确认的 plan，调用 /publish 执行，等待后台任务完成
  verify   只读复检交付目录（等价于对交付目录跑 check）
  links    取这次交付的下载链接

仅用 Python 标准库，兼容 3.9+（不要用 datetime.UTC）。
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

PLAN_VERSION = 1
DEFAULT_BASE = os.environ.get('OES_BASE', 'http://127.0.0.1:8787')
DEFAULT_PASSWORD = os.environ.get('OES_PASSWORD', '')

# 本机常设 HTTP_PROXY，访问 127.0.0.1 的本地服务必须绕过代理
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


def list_objects(base, bucket, prefix, password='', use_proxy=False):
    """列全某个前缀下的所有文件（自动翻页）。"""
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
        if len(out) > 200000:
            raise RuntimeError('对象数量异常，停止翻页')
    return out


def wait_job(base, job_id, password='', use_proxy=False, timeout=600):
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


# ---------------------------------------------------------------- 命名规则
# 客户规范名（已改名）
COMPLIANT = [
    (r'ego_(left|right)_(\d+)_pts\.csv', 'pts'),
    (r'ego_(left|right)_(\d+)\.mp4', 'video'),
    (r'ego_audio_(\d+)_pts\.csv', 'audio_pts'),
    (r'ego_audio_(\d+)\.wav', 'audio'),
    (r'ego_audio_pts\.csv', 'audio_pts'),
    (r'ego_audio\.wav', 'audio'),
    (r'ego_imu_(\d+)\.csv', 'imu'),
    (r'ego_imu\.csv', 'imu'),
    (r'ego_capture\.json', 'capture'),
    (r'ego_meta\.json', 'meta'),
    (r'ego_calibration_(camera|imu)\.yaml', 'calib'),
]
# 设备原始名：一律以角色名模式识别，不依赖 Orbbec_Ego_<序列号>_<时间戳>_ 前缀
RAW = [
    (r'camera_(left|right)_part(\d+)_pts\.csv$', 'pts'),
    (r'camera_(left|right)_part(\d+)\.mp4$', 'video'),
    (r'camera_(left|right)_pts\.csv$', 'pts'),
    (r'camera_(left|right)\.mp4$', 'video'),
    (r'audio_(\d+)_pts\.csv$', 'audio_pts'),
    (r'audio_pts\.csv$', 'audio_pts'),
    (r'audio_(\d+)\.wav$', 'audio'),
    (r'audio\.wav$', 'audio'),
    (r'imu_(\d+)\.csv$', 'imu'),
    (r'imu\.csv$', 'imu'),
    (r'capture\.json$', 'capture'),
    (r'meta.*\.json$', 'meta'),
    (r'calibration_(camera|imu)\.yaml$', 'calib'),
]


def parse_ego(name):
    """返回 {role, num, side, which, ext, compliant}；无法识别返回 None。"""
    ext = os.path.splitext(name)[1]
    for pattern, role in COMPLIANT:
        m = re.fullmatch(pattern, name)
        if m:
            g = m.groups()
            side = g[0] if role in ('video', 'pts') and g[0] in ('left', 'right') else None
            which = g[0] if role == 'calib' else None
            nums = [int(x) for x in g if x.isdigit()]
            return {'role': role, 'num': nums[0] if nums else None, 'side': side,
                    'which': which, 'ext': ext, 'compliant': True}
    for pattern, role in RAW:
        m = re.search(pattern, name)
        if m:
            g = m.groups()
            side = g[0] if role in ('video', 'pts') and g[0] in ('left', 'right') else None
            which = g[0] if role == 'calib' else None
            nums = [int(x) for x in g if x.isdigit()]
            return {'role': role, 'num': nums[0] if nums else None, 'side': side,
                    'which': which, 'ext': ext, 'compliant': False}
    return None


def ego_target(info, audio_sliced):
    """按客户规范生成 ego/ 内的新文件名。扩展名沿用源文件（大小写不动）。"""
    role, num, ext = info['role'], info['num'], info['ext']
    if role in ('video', 'pts'):
        stem = 'ego_%s_%04d' % (info['side'], num or 1)
        return stem + ext if role == 'video' else stem + '_pts' + ext
    if role in ('audio', 'audio_pts'):
        stem = 'ego_audio_%04d' % (num or 1) if audio_sliced else 'ego_audio'
        return stem + ext if role == 'audio' else stem + '_pts' + ext
    if role == 'imu':
        return ('ego_imu_%04d' % num if num else 'ego_imu') + ext
    if role == 'capture':
        return 'ego_capture' + ext
    if role == 'meta':
        return 'ego_meta' + ext
    if role == 'calib':
        return 'ego_calibration_' + info['which'] + ext
    raise RuntimeError('未知角色：%s' % role)


def wrist_order(name):
    """返回排序键；None 表示既不是原始名也不是规范名。"""
    ext = os.path.splitext(name)[1]
    m = re.fullmatch(r'(\d{14})_(\d+)\.[Mm][Pp]4', name)
    if m:
        return ('raw', int(m.group(1)), int(m.group(2)), ext)
    m = re.fullmatch(r'(\d+)\.[Mm][Pp]4', name)
    if m:
        return ('ok', 0, int(m.group(1)), ext)
    return None


def analyze(objects, session_prefix):
    """把一批 OSS 对象（key 均位于 session_prefix 下）映射成客户规范名。

    返回 {mapping, old, blocking, warnings, renames, notes, extras}
      mapping: 完整 key -> 交付目录内的相对路径
      blocking: 无法安全生成清单的结构性问题（孤儿、错配、白名单外…）
      renames:  需要改名的 (旧相对路径, 新相对路径)
    """
    prefix = norm_prefix(session_prefix)
    mapping, old, blocking, warnings, notes, extras = {}, {}, [], [], [], []
    ego, roots, wrists, exo_dirs = [], [], {}, []

    for obj in objects:
        key = obj['key']
        if not key.startswith(prefix):
            blocking.append('对象不在会话前缀下：%s' % key)
            continue
        rel = key[len(prefix):]
        if not rel:
            continue
        # 平台生成的下载页 / zip 不是交付内容，复检时跳过
        if rel.startswith('_download/') or '/_download/' in rel:
            continue
        old[key] = rel
        parts = rel.split('/')
        head = parts[0]
        wrist_side = None
        wm = re.fullmatch(r'wrist[-_](left|right)', head)
        if head == 'ego' and len(parts) > 1:
            ego.append((rel, parts[-1], key, obj))
        elif wm and len(parts) > 1:
            wrist_side = wm.group(1)
            wrists.setdefault(wrist_side, {'dir': head, 'items': []})['items'].append((rel, parts[-1], key, obj))
        elif re.fullmatch(r'exo\d+', head) and len(parts) > 1:
            exo_dirs.append((rel, key, obj))
        elif len(parts) == 1:
            roots.append((rel, parts[-1], key, obj))
        else:
            blocking.append('白名单外的路径（会被上传客户端拒绝）：%s' % rel)

    # ---- ego/：白名单 + 角色解析 + 切片联动
    parsed = []
    for rel, name, key, obj in ego:
        info = parse_ego(name)
        if not info:
            blocking.append('ego/ 内无法识别的文件（白名单外）：%s' % rel)
            continue
        parsed.append((rel, name, key, obj, info))
        if info['ext'] and info['ext'].lower() != info['ext']:
            warnings.append('ego/ 扩展名不是小写，请人工确认：%s' % rel)

    audio_sliced = any(i['role'] in ('audio', 'audio_pts') and i['num'] is not None
                       for _, _, _, _, i in parsed)
    for rel, name, key, obj, info in parsed:
        target = 'ego/' + ego_target(info, audio_sliced)
        mapping[key] = target

    def nums(role, side=None):
        return sorted((i['num'] or 1) for _, _, _, _, i in parsed
                      if i['role'] == role and (side is None or i['side'] == side))

    left_v, right_v = nums('video', 'left'), nums('video', 'right')
    left_p, right_p = nums('pts', 'left'), nums('pts', 'right')
    if not left_v and not right_v:
        blocking.append('ego/ 里没有左右眼视频')
    elif not left_v or not right_v:
        blocking.append('只有单眼（会被客户端拒绝）')
    elif left_v != right_v:
        blocking.append('左右眼段号不一致：左 %s / 右 %s' % (left_v, right_v))
    if left_v != left_p or right_v != right_p:
        blocking.append('视频与 pts 不配对（缺 pts 或有孤儿 pts）：左视频 %s / 左 pts %s / 右视频 %s / 右 pts %s'
                        % (left_v, left_p, right_v, right_p))
    if left_v and len(set(left_v)) != len(left_v):
        blocking.append('左眼段号重复，疑似一个 ego/ 放了两次采集')
    if left_v and left_v[0] != 1:
        warnings.append('左眼段号不从 0001 开始：%s' % left_v)
    audio_nums = sorted(set((i['num'] or 1) for _, _, _, _, i in parsed if i['role'] == 'audio'))
    apts_nums = sorted(set((i['num'] or 1) for _, _, _, _, i in parsed if i['role'] == 'audio_pts'))
    if audio_nums != apts_nums:
        blocking.append('音频与音频 pts 不配对：%s / %s' % (audio_nums, apts_nums))
    for role, label in [('imu', 'IMU'), ('capture', 'capture'), ('calib', '标定')]:
        if not any(i['role'] == role for _, _, _, _, i in parsed):
            warnings.append('缺少 %s（角色完整性）' % label)
    if audio_sliced:
        notes.append('音频判定为切片形态：无编号首段归 0001，编号统一补足 4 位')
    else:
        notes.append('音频判定为不切片形态：ego_audio.wav / ego_audio_pts.csv')

    # ---- wrist 多段目录：按文件名时间戳 + 序号定序，绝不用 lastModified
    for side in ('left', 'right'):
        group = wrists.get(side)
        if not group:
            continue
        src_dir = group['dir']
        dst_dir = 'wrist_' + side
        if src_dir != dst_dir:
            notes.append('修正 wrist 目录名：%s/ -> %s/' % (src_dir, dst_dir))
        keys = []
        for rel, name, key, obj in group['items']:
            k = wrist_order(name)
            if k is None:
                blocking.append('wrist 目录内的文件形态不认识：%s' % rel)
                continue
            keys.append((k, rel, name, key, obj))
        kinds = set(k[0] for k, _, _, _, _ in keys)
        if len(kinds) > 1:
            blocking.append('%s/ 内混有原始名与规范名，形态不统一' % src_dir)
        keys.sort(key=lambda x: (x[0][1], x[0][2], x[0][3]))
        seqs = [k[2] for k, _, _, _, _ in keys if k[0] == 'ok']
        if seqs and seqs != list(range(1, len(seqs) + 1)):
            warnings.append('%s/ 内段号不连续：%s' % (src_dir, seqs))
        for idx, (k, rel, name, key, obj) in enumerate(keys, start=1):
            mapping[key] = '%s/%d%s' % (dst_dir, idx, k[3])
        notes.append('%s/ 共 %d 段，按「文件名时间戳 + 序号」重排为 1..%d' % (dst_dir, len(keys), len(keys)))

    # ---- 根目录
    single = {}
    exo_raw, exo_ok = [], []
    for rel, name, key, obj in roots:
        if re.fullmatch(r'wrist[-_](left|right)\.[Mm][Pp]4', name):
            side = 'left' if 'left' in name.lower() else 'right'
            single[side] = (rel, name, key, obj)
            canonical = 'wrist_%s.MP4' % side
            if name != canonical:
                if name.lower().replace('-', '_') == canonical.lower():
                    # 连字符错标属于必改项，按规范修正（扩展名沿用源）
                    mapping[key] = 'wrist_' + side + os.path.splitext(name)[1]
                    notes.append('修正单段 wrist 文件名：%s -> %s' % (name, mapping[key]))
                else:
                    warnings.append('单段 wrist 名称/大小写不是 %s，按「扩展名大小写不动」保留原样，请人工确认：%s'
                                    % (canonical, name))
                    mapping[key] = rel  # 单段形态不转换、不改名
            else:
                mapping[key] = rel
        elif re.fullmatch(r'exo\d+\.[Mm][Pp]4', name):
            exo_ok.append((rel, name, key, obj))
            mapping[key] = rel
        elif re.search(r'\.[Mm][Pp]4$', name) and not name.startswith('wrist'):
            exo_raw.append((rel, name, key, obj))
        elif re.search(r'Orbbec_Ego_|camera_(left|right)|_imu\.csv', name):
            blocking.append('设备原始名文件散放在会话根目录（客户端会拒绝）：%s' % rel)
        else:
            blocking.append('会话根目录白名单外的文件：%s' % rel)

    if exo_raw and exo_ok:
        blocking.append('根目录同时存在原始名 exo 视频与已规范的 exoN.mp4，无法安全定序')
    elif exo_raw:
        exo_raw.sort(key=lambda x: (x[3].get('lastModified') or '', x[0]))
        for idx, (rel, name, key, obj) in enumerate(exo_raw, start=1):
            ext = os.path.splitext(name)[1]
            mapping[key] = 'exo%d%s' % (idx, ext)
        notes.append('exo 按落盘时间（lastModified）定序为 exo1..exo%d；两台身外相机是并列关系' % len(exo_raw))
        dates = [re.search(r'(20\d{6})', n) for _, n, _, _ in exo_raw]
        dates = [d.group(1) for d in dates if d]
        if len(set(dates)) > 1:
            warnings.append('exo 文件名内日期不一致（设备时钟可能未校准），已按落盘时间定序，请人工复核：%s' % dates)

    if single and wrists:
        warnings.append('wrist 一侧为根目录单段文件、另一侧为多段目录，形态不一致（客户要求两侧统一）')
    if bool(single.get('left')) != bool(single.get('right')):
        blocking.append('单段 wrist 只放了一侧（客户要求左右成对）')
    if bool(wrists.get('left')) != bool(wrists.get('right')):
        blocking.append('多段 wrist 只放了一侧（客户要求左右成对）')
    if not single and not wrists:
        warnings.append('本会话没有 wrist 数据（wrist 可选，但左右必须成对）')
    if single:
        notes.append('wrist 为根目录单段形态，按规则保持 wrist_left.MP4 / wrist_right.MP4，不转成目录')

    # ---- exo 目录形态：保持原样（上传客户端会按自然序拼接）
    for rel, key, obj in exo_dirs:
        mapping[key] = rel
    if exo_dirs:
        notes.append('检测到 exoN/ 目录形态，按规则保持目录内文件名不变（客户端负责拼接）')

    # ---- 目标重名 / 双批次
    seen = {}
    for key, target in mapping.items():
        if target in seen:
            blocking.append('两个源会得到同一个目标（疑似一个会话里混入两次采集）：%s 与 %s -> %s'
                            % (seen[target], old.get(key, key), target))
        seen[target] = old.get(key, key)

    renames = sorted((old[k], t) for k, t in mapping.items() if old.get(k) != t)
    extras = sorted(old[k] for k in old if k not in mapping)
    return {'mapping': mapping, 'old': old, 'blocking': blocking, 'warnings': warnings,
            'renames': renames, 'notes': notes, 'extras': extras}


def print_report(result, prefix, title='检查报告'):
    print('\n=== %s：%s ===' % (title, prefix))
    for item in result['blocking']:
        print('  ❌ [阻塞] %s' % item)
    for item in result['warnings']:
        print('  ⚠️  %s' % item)
    for item in result['notes']:
        print('  ℹ️  %s' % item)
    if result['extras']:
        for rel in result['extras']:
            print('  ❌ 未纳入改名清单（不会被发布）：%s' % rel)
    if result['renames']:
        print('\n  需改名 %d 项：' % len(result['renames']))
        for old_rel, target in result['renames']:
            print('    %-64s -> %s' % (old_rel, target))
    else:
        print('\n  ✅ 目录内文件命名全部符合客户规范')
    print('  合计：%d 个文件，阻塞项 %d，提示 %d，待改名 %d'
          % (len(result['old']), len(result['blocking']), len(result['warnings']), len(result['renames'])))
    return 1 if result['blocking'] or result['renames'] or result['extras'] else 0


# ---------------------------------------------------------------- 子命令
def cmd_check(args):
    objects = list_objects(args.base, args.bucket, args.prefix, args.password, args.use_proxy)
    if not objects:
        print('前缀下没有对象：%s' % args.prefix)
        return 2
    result = analyze(objects, args.prefix)
    rc = print_report(result, norm_prefix(args.prefix), args.title)
    if args.json:
        print(json.dumps({'blocking': result['blocking'], 'warnings': result['warnings'],
                          'renames': result['renames'], 'files': len(objects)}, ensure_ascii=False))
    return rc


def default_delivery_prefix():
    return 'delivery/' + datetime.now().strftime('%Y%m%d-%H%M%S') + '/'


def cmd_plan(args):
    prefix = norm_prefix(args.prefix)
    objects = list_objects(args.base, args.bucket, prefix, args.password, args.use_proxy)
    if not objects:
        print('前缀下没有对象：%s' % prefix)
        return 2
    result = analyze(objects, prefix)
    print_report(result, prefix, '改名清单（只读，未写入任何对象）')
    if result['blocking'] or result['extras']:
        print('\n⛔ 存在阻塞项，已中止生成计划。请先修正源数据（本 skill 不删除、不改动源对象）。')
        return 2
    delivery = norm_prefix(args.delivery_prefix or default_delivery_prefix())
    items = [{'source': key, 'target': target} for key, target in sorted(result['mapping'].items())]
    plan = {
        'version': PLAN_VERSION,
        'base': args.base,
        'bucket': args.bucket,
        'session_prefix': prefix,
        'delivery_prefix': delivery,
        'created_at': datetime.now().astimezone().isoformat(),
        'digest': digest_of(objects),
        'notes': result['notes'],
        'warnings': result['warnings'],
        'items': items,
    }
    out = args.out or ('/tmp/ego-oss-plan-%s.json' % re.sub(r'[^0-9A-Za-z_-]', '_', prefix.strip('/'))[-60:])
    with open(out, 'w', encoding='utf-8') as fh:
        json.dump(plan, fh, ensure_ascii=False, indent=2)
    print('\n📋 计划已写入：%s' % out)
    print('   交付目录前缀：%s' % delivery)
    print('   待发布 %d 个文件；源文件全部保留，不删除、不改名、不写入会话前缀。' % len(items))
    print('   ⚠️ 把上面的「旧名 → 新名」清单交用户核对，得到明确确认后才可执行 publish。')
    return 0


def cmd_publish(args):
    with open(args.plan, 'r', encoding='utf-8') as fh:
        plan = json.load(fh)
    if plan.get('version') != PLAN_VERSION:
        raise RuntimeError('计划文件版本不支持')
    base = args.base or plan['base']
    bucket = plan['bucket']
    prefix = plan['session_prefix']
    delivery = norm_prefix(args.delivery_prefix or plan['delivery_prefix'])
    items = plan['items']

    # 预检 1：源对象没有变化
    objects = list_objects(base, bucket, prefix, args.password, args.use_proxy)
    current = digest_of(objects)
    if current != plan['digest']:
        raise RuntimeError('源对象在生成计划之后发生了变化（digest 不一致），请重新执行 plan')
    # 预检 2：目标名不重复
    targets = [i['target'] for i in items]
    if len(targets) != len(set(targets)):
        raise RuntimeError('计划里出现重复目标名')
    # 预检 3：交付目录里目标 key 尚不存在（平台会拒绝覆盖）
    existing = {o['key'] for o in list_objects(base, bucket, delivery, args.password, args.use_proxy)}
    conflict = [delivery + t for t in targets if delivery + t in existing]
    if conflict:
        raise RuntimeError('交付目录里已存在 %d 个同名对象，拒绝覆盖：%s' % (len(conflict), conflict[:5]))
    bad = [t for t in targets if t.startswith('/') or t.startswith('_download/') or
           any(seg in ('.', '..') for seg in t.split('/')) or '\n' in t]
    if bad:
        raise RuntimeError('目标路径不合法：%s' % bad[:5])

    print('预检通过：%d 个源对象，%d 个目标名，digest 一致，交付目录无重名。' % (len(objects), len(items)))
    if not args.apply:
        print('（dry-run）未提交。确认后加 --apply 执行。')
        print(json.dumps({'prefix': delivery, 'items': items[:3]}, ensure_ascii=False)[:600] + ' ...')
        return 0

    job = api(base, 'POST', '/api/buckets/%s/publish' % q(bucket),
              {'prefix': delivery, 'items': items}, args.password, args.use_proxy)
    print('已提交发布任务：%s' % job.get('id'))
    job = wait_job(base, job['id'], args.password, args.use_proxy)
    print('任务状态：status=%s done=%s failed=%s total=%s'
          % (job.get('status'), job.get('done'), job.get('failed'), job.get('total')))
    if job.get('errors'):
        for err in job['errors'][:20]:
            print('  ❌ %s' % err)
    if job.get('status') != 'done' or job.get('failed'):
        return 1
    print('✅ 发布完成，交付记录 id=%s，目录=%s' % (job.get('deliveryId'), delivery))
    print('   取下载链接：python3 %s links --delivery-id %s' % (os.path.abspath(__file__), job.get('deliveryId')))
    if args.verify:
        print('\n--- 自动复检交付目录 ---')
        delivered = list_objects(base, bucket, delivery, args.password, args.use_proxy)
        result = analyze(delivered, delivery)
        return print_report(result, delivery, '交付目录复检')
    return 0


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
    p = argparse.ArgumentParser(description='EGO 数采批次改名（OSS Studio 发布交付版）')
    common = argparse.ArgumentParser(add_help=False)
    common.add_argument('--base', default=None, help='OSS Studio 服务地址，默认 %s（publish 继承计划文件）' % DEFAULT_BASE)
    common.add_argument('--password', default=DEFAULT_PASSWORD, help='APP_PASSWORD（Bearer）')
    common.add_argument('--use-proxy', action='store_true', help='走系统代理（默认绕过，适配本地 127.0.0.1）')
    sub = p.add_subparsers(dest='cmd', required=True)

    c = sub.add_parser('check', parents=[common], help='只读体检')
    c.add_argument('--bucket', required=True)
    c.add_argument('--prefix', required=True, help='会话前缀，如 raw/202609241050-test/')
    c.add_argument('--title', default='检查报告')
    c.add_argument('--json', action='store_true')
    c.set_defaults(func=cmd_check)

    c = sub.add_parser('plan', parents=[common], help='只读生成改名清单')
    c.add_argument('--bucket', required=True)
    c.add_argument('--prefix', required=True)
    c.add_argument('--delivery-prefix', help='交付目录前缀，默认 delivery/<时间戳>/')
    c.add_argument('--out', help='计划 JSON 的本地路径（默认 /tmp，不写入 OSS）')
    c.set_defaults(func=cmd_plan)

    c = sub.add_parser('publish', parents=[common], help='执行发布（需先 plan 并得到用户确认）')
    c.add_argument('--plan', required=True, help='plan 生成的 JSON 路径')
    c.add_argument('--delivery-prefix', help='覆盖计划里的交付前缀（谨慎）')
    c.add_argument('--apply', action='store_true', help='真正提交；不加则 dry-run')
    c.add_argument('--verify', action='store_true', help='发布后自动复检交付目录')
    c.set_defaults(func=cmd_publish)

    c = sub.add_parser('verify', parents=[common], help='只读复检交付目录')
    c.add_argument('--bucket', required=True)
    c.add_argument('--prefix', required=True)
    c.add_argument('--json', action='store_true')
    c.set_defaults(func=lambda a: cmd_check(_with_title(a, '交付目录复检')))

    c = sub.add_parser('links', parents=[common], help='取交付下载链接')
    c.add_argument('--delivery-id', required=True)
    c.add_argument('--expires', type=int, default=604800)
    c.add_argument('--out')
    c.set_defaults(func=cmd_links)
    return p


def _with_title(args, title):
    args.title = title
    return args


def main():
    args = build_parser().parse_args()
    # publish 的 base 优先继承计划文件，避免误发到另一个实例（例如把演示数据发到生产服务）
    if args.cmd != 'publish' and not args.base:
        args.base = DEFAULT_BASE
    try:
        return args.func(args)
    except (RuntimeError, OSError, ValueError, KeyError) as err:
        print('⛔ %s' % err, file=sys.stderr)
        return 2


if __name__ == '__main__':
    sys.exit(main())
