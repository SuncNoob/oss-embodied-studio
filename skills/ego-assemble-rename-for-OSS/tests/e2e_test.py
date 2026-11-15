#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
ego-assemble-rename-for-OSS 端到端自测。

只在 OSS_DEMO=1 的演示实例上跑（默认 http://127.0.0.1:8788），不访问真实阿里云。
构造 APP 原始上传态（EGO 会话 part0001/ + 根目录散放标定 + Wrist_* 跨目录片段）
-> check -> plan -> publish --apply --verify -> 断言组装/配对/R16/守门。

覆盖：
  用例 1  双目组装：窗口纳入 + R6 首尾相接补齐（跨窗口）+ DJI 右手重编 + 孤立片段
  用例 2  四目 3.3：无匹配，仅 ego + metadata，无告警
  用例 3  单侧负例（R7）：两侧丢弃 + 告警，走 3.3
  用例 4  R16：_upload_info.json / _manifest.json 不得出现在任何 items
  用例 5  发布链路：dry-run 不写对象 -> apply 逐会话批次 -> verify 集合一致 -> links
  用例 6  守门：交付目录同名拒绝覆盖；源变化后 digest 拒绝
  用例 7  原 skill 两套文件 sha256 前后一致

用法：
  python3 e2e_test.py --base http://127.0.0.1:8788
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import subprocess
import sys
import time
import urllib.parse
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
CORE = os.path.join(os.path.dirname(HERE), 'scripts', 'ego_oss_assemble.py')
SKILLS_ROOT = os.path.dirname(os.path.dirname(HERE))
INSTALLED_ROOT = os.path.expanduser('~/.workbuddy/skills')
ORIGINAL_FILES = [
    ('ego-batch-rename', 'SKILL.md'), ('ego-batch-rename', 'scripts/check_naming.py'),
    ('ego-batch-rename-for-OSS', 'SKILL.md'),
    ('ego-batch-rename-for-OSS', 'scripts/ego_oss_rename.py'),
]
BUCKET = 'embodied-raw'
OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))

RESULTS = []
STATE = {}


def integrity_targets():
    """要校验「测试期间未被改动」的原 skill 文件，返回 {显示名: 路径}。

    装了原 skill 就校验安装目录里的文件；没装（例如刚 clone 本仓库）则校验
    仓库里的同名文件，两处都没有的跳过，保证测试在任意机器上都能独立运行。
    """
    out = {}
    for skill, rel in ORIGINAL_FILES:
        for root in (INSTALLED_ROOT, SKILLS_ROOT):
            path = os.path.join(root, skill, rel)
            if os.path.isfile(path):
                out['%s/%s' % (skill, rel)] = path
                break
    return out


def sha256_of(path):
    with open(path, 'rb') as fh:
        return hashlib.sha256(fh.read()).hexdigest()


def require_demo(base):
    """测试会往 bucket 里写对象，只允许对 OSS_DEMO=1 的演示实例运行。"""
    try:
        with OPENER.open(base.rstrip('/') + '/api/session', timeout=10) as res:
            demo = json.loads(res.read().decode('utf-8')).get('demo')
    except (OSError, ValueError) as err:
        print('⛔ 连不上 %s：%s' % (base, err))
        return False
    if demo is not True:
        print('⛔ %s 不是 OSS_DEMO=1 的演示实例。测试会写入对象，已拒绝运行。' % base)
        return False
    return True


def q(value):
    return urllib.parse.quote(value, safe='')


def put(base, key, payload=b'x'):
    url = base.rstrip('/') + '/api/buckets/%s/upload?key=%s&overwrite=1' % (q(BUCKET), q(key))
    req = urllib.request.Request(url, data=payload, method='PUT',
                                 headers={'Content-Type': 'application/octet-stream'})
    with OPENER.open(req, timeout=30) as res:
        res.read()


def post(base, path, body):
    req = urllib.request.Request(base.rstrip('/') + path,
                                 data=json.dumps(body, ensure_ascii=False).encode('utf-8'),
                                 method='POST', headers={'Content-Type': 'application/json'})
    with OPENER.open(req, timeout=90) as res:
        return json.loads(res.read().decode('utf-8'))


def list_keys(base, prefix):
    out, token = [], None
    while True:
        body = {'prefix': prefix, 'recursive': True, 'limit': 5000}
        if token:
            body['token'] = token
        res = post(base, '/api/buckets/%s/list' % q(BUCKET), body)
        out.extend(o['key'] for o in res.get('objects') or [])
        token = res.get('nextToken')
        if not token:
            return sorted(out)


def run(base, *args, expect=0):
    cmd = [sys.executable, CORE] + [a for a in args if a]
    proc = subprocess.run(cmd, capture_output=True, text=True, timeout=600)
    out = proc.stdout + proc.stderr
    if proc.returncode != expect:
        print('  命令：%s' % ' '.join(cmd))
        print('  返回码 %s（期望 %s）\n%s' % (proc.returncode, expect, out))
        raise AssertionError('子命令返回码不符')
    return out


def check(cond, label, detail=''):
    RESULTS.append((bool(cond), label))
    print('  %s %s%s' % ('✅' if cond else '❌', label, ('  ' + detail) if detail else ''))
    if not cond:
        raise AssertionError(label)


def plan_batches(path):
    with open(path, 'r', encoding='utf-8') as fh:
        return json.load(fh)['batches']


# ---------------------------------------------------------------- 种子数据
def seed_ego_session(base, site, name, device, start_time, dur_key, dur_s, part=1):
    """上传一个 APP 原始上传态的 EGO 会话，返回 (会话前缀, meta files dict)。"""
    prefix = site + name + '/'
    pre = '%s_SN_%s' % (device, name.split('_')[-1])
    ptag = 'part%04d' % part
    ext = '.json' if device == 'EGO-4B' else ''
    roles = {}
    def rel(role, fname):
        return ptag + '/' + fname
    files_map = {
        'audio': rel('a', '%s_audio_%s.wav' % (pre, ptag)),
        'audio_pts': rel('a', '%s_audio_%s_pts.csv' % (pre, ptag)),
        'imu': rel('i', '%s_imu_%s.csv' % (pre, ptag)),
    }
    for side in ('left', 'right'):
        files_map['video_%s' % side] = rel('v', '%s_camera_%s_%s.mp4' % (pre, side, ptag))
        files_map['video_%s_pts' % side] = rel('v', '%s_camera_%s_%s_pts.csv' % (pre, side, ptag))
        if device == 'EGO-4B':
            files_map['video_%s_side' % side] = rel('v', '%s_camera_%s_side_%s.mp4' % (pre, side, ptag))
            files_map['video_%s_side_pts' % side] = rel('v', '%s_camera_%s_side_%s_pts.csv' % (pre, side, ptag))
    if device == 'EGO':
        files_map['calibration_camera'] = '%s_calibration_camera.yaml' % pre
        files_map['calibration_imu'] = '%s_calibration_imu.yaml' % pre
    else:
        files_map['calibration_camera'] = '%s_params_cam_1920x1200.yaml' % pre
        files_map['calibration_imu'] = '%s_params_imu_1920x1200.yaml' % pre
    # 上传实体文件
    for role, r in sorted(files_map.items()):
        put(base, prefix + r, ('data-%s-%s' % (name, role)).encode())
    # meta_*.json
    stats = {'video_%s_frame_count' % s: 1350 for s in (('left', 'right') if device == 'EGO'
                                                       else ('left', 'right', 'left_side', 'right_side'))}
    stats['audio_frame_count'] = 4400
    meta = {
        'device': {'name': device, 'serial_number': 'SN1'},
        'recording': {'start_time': start_time, 'end_time': '2026-09-24T23:59:00.000',
                      dur_key: dur_s, 'sn': 'SN1', 'status': 'ok'},
        'statistics': stats,
        'files': files_map,
    }
    put(base, prefix + 'meta_%s_%s.json' % (pre, name.split('_')[-1]), json.dumps(meta, ensure_ascii=False).encode())
    # _upload_info.json（APP 上传态，R16 不交付）
    put(base, prefix + '_upload_info.json',
        json.dumps({'session': pre, 'taskNote': '4eyes' if device == 'EGO-4B' else '',
                    'employeeDir': site.strip('/'), 'fileCount': len(files_map) + 2}).encode())
    return prefix, files_map


def seed_wrist_dir(base, site, dirname, clips):
    """clips = [(name, duration_ms)]；manifest 的 objectKey 写全量 key。"""
    prefix = site + dirname + '/'
    manifest = {'schema': 'v1', 'wrist': 'wrist_' + dirname.rsplit('_', 1)[-1],
                'employeeDir': site.strip('/'), 'batchDir': dirname,
                'files': [{'name': n, 'relativePath': n, 'size': 1024, 'durationMs': d,
                           'objectKey': prefix + n} for n, d in clips]}
    for n, _ in clips:
        put(base, prefix + n, ('clip-' + n).encode())
    put(base, prefix + '_manifest.json', json.dumps(manifest, ensure_ascii=False).encode())
    return prefix


# ---------------------------------------------------------------- 用例
def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--base', default='http://127.0.0.1:8788')
    args = ap.parse_args()
    base = args.base

    if not require_demo(base):
        return 2
    originals = integrity_targets()
    before = {label: sha256_of(path) for label, path in originals.items()}

    stamp = time.strftime('%Y%m%d-%H%M%S')
    site = '_ego_asm_selftest_%s/' % stamp
    sess_a = 'EGO_TEST_%s_20260924_100000' % stamp
    sess_b = 'EGO_TEST_%s_20260924_110000_4eyes' % stamp
    sess_c = 'EGO_TEST_%s_20260924_120000' % stamp
    plan_path = '/tmp/ego-asm-selftest-%s.json' % stamp

    print('=== ego-assemble-rename-for-OSS 端到端自测 ===')
    print('目标实例：%s（已确认是 OSS_DEMO=1 的演示实例）' % base)
    print('站点根：%s' % site)

    # ---- 种子 ----
    print('\n【种子】上传 APP 原始上传态')
    _, files_a = seed_ego_session(base, site, sess_a, 'EGO', '2026-09-24T10:00:10.000',
                                  'camera_duration_sec', 90.0)
    seed_ego_session(base, site, sess_b, 'EGO-4B', '2026-09-24T11:00:00.000', 'duration_sec', 30.0)
    seed_ego_session(base, site, sess_c, 'EGO', '2026-09-24T12:00:00.000', 'camera_duration_sec', 30.0)
    wdir_a_l = seed_wrist_dir(base, site, 'Wrist_20260924_100500_left', [
        ('20260924100005_000001.MP4', 30000),   # Δ=-5s，窗口内
        ('20260924100135_000002.MP4', 30000),   # Δ=+85s，窗口内
        ('20260924100220_000003.MP4', 30000),   # Δ=+130s 窗口外，但与上一段 gap=15s -> R6 补齐
        ('20260924103000_000004.MP4', 10000),   # 孤立片段
    ])
    wdir_a_r = seed_wrist_dir(base, site, 'Wrist_20260924_100500_right', [
        ('DJI_20260924100003_0091_D.MP4', 95000),  # Δ=-7s，DJI 原生名
        ('DJI_20260924104500_0095_D.MP4', 4000),   # 孤立片段
    ])
    seed_wrist_dir(base, site, 'Wrist_20260924_120500_left', [
        ('20260924115955_000001.MP4', 30000),   # 只匹配 sess_c 的左
    ])
    seed_wrist_dir(base, site, 'Wrist_20260924_120500_right', [
        ('20260924121000_000001.MP4', 30000),   # Δ=+600s，窗口外 -> 单侧
    ])
    site_before = list_keys(base, site)
    check(len(site_before) == 11 + 15 + 11 + 5 + 3 + 2 + 2,
          '种子对象数符合预期（双目11 + 四目15 + 双目11 + 四个Wrist文件夹12）',
          '实际 %d 个' % len(site_before))

    # ---- 用例 1-4：check + plan ----
    print('\n【用例 1】check：只读体检')
    out = run(base, 'check', '--base', base, '--bucket', BUCKET, '--prefix', site)
    check('分支=组装' in out and '分支=3.3' in out, '组装与 3.3 分支同时出现')
    check('孤立片段' in out, '全局孤立片段被提示（0095 等）')

    print('\n【用例 2】plan：组装 + 改名清单')
    run(base, 'plan', '--base', base, '--bucket', BUCKET, '--prefix', site, '--out', plan_path)
    batches = {b['session']: b for b in plan_batches(plan_path)}
    check(set(batches) == {sess_a, sess_b, sess_c}, '三个会话都成批')
    ba, bb, bc = batches[sess_a], batches[sess_b], batches[sess_c]
    check(ba['branch'] == '组装' and len(ba['items']) == 14,
          '会话 A：组装分支 14 项（9 ego + 1 meta + 3 left + 1 right）', '实际 %d' % len(ba['items']))
    check(bb['branch'] == '3.3' and len(bb['items']) == 14,
          '会话 B（四目）：3.3 分支 14 项（13 角色 + 1 meta）', '实际 %d' % len(bb['items']))
    check(bc['branch'] == '3.3' and len(bc['items']) == 10,
          '会话 C：单侧丢弃后 3.3 分支 10 项', '实际 %d' % len(bc['items']))
    any(w for w in bc['warnings'] if '单侧' in w)
    check(any('单侧' in w for w in bc['warnings']), '会话 C 按规则 R7 产生单侧告警')
    check(not any('单侧' in w for w in bb['warnings']), '会话 B 两侧都无：不产生告警（R8）')

    tgt_a = {i['source']: i['target'] for i in ba['items']}
    left_dir = site + 'Wrist_20260924_100500_left/'
    right_dir = site + 'Wrist_20260924_100500_right/'
    expect_a = {
        files_a['video_left']: 'ego/ego_left_0001.mp4',
        files_a['video_right_pts']: 'ego/ego_right_0001_pts.csv',
        files_a['calibration_camera']: 'ego/ego_calibration_camera.yaml',
        files_a['imu']: 'ego/ego_imu_0001.csv',
        files_a['audio']: 'ego/ego_audio_0001.wav',
        left_dir + '20260924100005_000001.MP4': 'wrist_left/1.MP4',
        left_dir + '20260924100135_000002.MP4': 'wrist_left/2.MP4',
        left_dir + '20260924100220_000003.MP4': 'wrist_left/3.MP4',
        right_dir + 'DJI_20260924100003_0091_D.MP4': 'wrist_right/1.MP4',
    }
    for src, want in expect_a.items():
        check(tgt_a.get(site + sess_a + '/' + src if not src.startswith(site) else src) == want,
              '映射：%s -> %s' % (src.split('/')[-1][:44], want),
              '' if tgt_a.get(src if src.startswith(site) else site + sess_a + '/' + src) == want
              else '实际 %s' % tgt_a.get(src if src.startswith(site) else site + sess_a + '/' + src))
    check(any(i['target'] == 'metadata/meta.json' for i in ba['items'])
          and any(i['target'] == 'metadata/meta.json' for i in bb['items']),
          'meta_*.json -> metadata/meta.json（双目与四目都会话各 1 个）')
    side_names = [t for s, t in tgt_a.items() if 'left_side' in t or 'right_side' in t]
    check(not side_names, '双目会话不出现 side 角色')
    tgt_b = {i['target'] for i in bb['items']}
    check('ego/ego_left_side_0001.mp4' in tgt_b and 'ego/ego_right_side_0001_pts.csv' in tgt_b,
          '四目 side 角色规范名')
    check(not any(t.startswith('wrist') for t in tgt_b), '3.3 分支不含 wrist')

    print('\n【用例 3】R16：APP 上传态不交付')
    all_items = [i for b in batches.values() for i in b['items']]
    bad = [i for i in all_items if 'upload_info' in i['source'] + i['target']
           or '_manifest' in i['source'] + i['target']]
    check(not bad, 'items 无 _upload_info / _manifest（source 与 target）', '%d 项' % len(bad))
    check(all(i['target'].startswith(('ego/', 'wrist_', 'metadata/')) for i in all_items),
          '全部 target 落在 ego/ wrist_*/ metadata/ 白名单内')

    print('\n【用例 4】发布链路')
    run(base, 'publish', '--plan', plan_path)          # dry-run
    delivered_now = [k for k in list_keys(base, 'delivery/') if stamp in k]
    check(not delivered_now, 'dry-run 不写任何对象')
    out = run(base, 'publish', '--plan', plan_path, '--apply', '--verify')
    check('全部 3 个会话批次发布完成' in out, '三批全部发布成功')
    check('复检通过' in out, 'verify 集合与计划完全一致')
    ids = {}
    for line in out.splitlines():
        if '交付记录 id=' in line and '：' in line:
            sess, did = line.split('：交付记录 id=')
            ids[sess.strip()] = did.strip()
    check(len(ids) == 3, '解析出 3 个 deliveryId', str(ids))
    check(site_before == list_keys(base, site), '源对象一个没删、一个没改')
    for b in batches.values():
        got = {k[len(b['delivery_prefix']):] for k in list_keys(base, b['delivery_prefix'])}
        want = {i['target'] for i in b['items']}
        check(got == want, '%s 交付对象与计划一致' % b['session'], '%d 个' % len(want))
    out = run(base, 'links', '--base', base, '--delivery-id', ids[sess_a], '--expires', '3600')
    check('共 14 个链接' in out, '会话 A 交付记录可生成 14 个链接')

    print('\n【用例 5】守门：拒绝覆盖 / digest 拦截')
    conflict_root = 'delivery-conflict-%s/' % stamp
    p_conf = '/tmp/ego-asm-selftest-conflict-%s.json' % stamp
    run(base, 'plan', '--base', base, '--bucket', BUCKET, '--prefix', site,
        '--session', sess_a, '--delivery-root', conflict_root, '--out', p_conf)
    b = plan_batches(p_conf)[0]
    put(base, b['delivery_prefix'] + 'ego/ego_left_0001.mp4')
    out = run(base, 'publish', '--plan', p_conf, expect=2)
    check('拒绝覆盖' in out, '交付目录同名对象被预检拦下')
    put(base, site + 'guard_poison_%s.txt' % stamp)
    out = run(base, 'publish', '--plan', p_conf, expect=2)
    check('digest' in out, '站点源变化后旧计划被拒绝（site_digest 校验）')

    print('\n【用例 6】原 skill 不受影响')
    for label, path in originals.items():
        check(before[label] == sha256_of(path), '%s sha256 前后一致' % label)

    passed = sum(1 for ok, _ in RESULTS if ok)
    print('\n=== 汇总：%d/%d 项通过 ===' % (passed, len(RESULTS)))
    return 0


if __name__ == '__main__':
    try:
        sys.exit(main())
    except AssertionError as err:
        print('\n❌ 测试失败：%s' % err)
        sys.exit(1)
