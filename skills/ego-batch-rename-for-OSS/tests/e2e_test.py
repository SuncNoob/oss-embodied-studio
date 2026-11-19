#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
ego-batch-rename-for-OSS 端到端自测。

只在 OSS_DEMO=1 的演示实例上跑（默认 http://127.0.0.1:8788），不访问真实阿里云。
构造模拟原始命名对象 -> check -> plan -> publish --apply --verify -> 断言结果。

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
CORE = os.path.join(os.path.dirname(HERE), 'scripts', 'ego_oss_rename.py')
ORIGINAL_SKILL = os.environ.get(
    'EGO_ORIGINAL_SKILL', os.path.expanduser('~/.workbuddy/skills/ego-batch-rename'))
BUCKET = 'embodied-raw'
OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def integrity_targets():
    """要校验「测试期间未被改动」的文件，返回 (文件列表, 用例名)。

    装了原 skill 就校验原 skill 的两个文件；没装（例如刚 clone 本仓库）则
    回退到校验本 skill 自带文件，保证测试在任意机器上都能独立运行。
    """
    names = ('SKILL.md', 'scripts/check_naming.py')
    if all(os.path.isfile(os.path.join(ORIGINAL_SKILL, n)) for n in names):
        return [os.path.join(ORIGINAL_SKILL, n) for n in names], '原 skill 不受影响'
    root = os.path.dirname(HERE)
    return [os.path.join(root, 'SKILL.md'),
            os.path.join(root, 'scripts', 'ego_oss_rename.py')], '本 skill 文件未被测试改动'


def snapshot(files):
    out = {}
    for path in files:
        with open(path, 'rb') as fh:
            out[path] = hashlib.sha256(fh.read()).hexdigest()
    return out

EGO_PREFIX = 'Orbbec_Ego_SN123_19700101_000327_'
RESULTS = []
STATE = {}


def short(name):
    return name.replace(EGO_PREFIX, '…')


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
                                 data=json.dumps(body).encode('utf-8'), method='POST',
                                 headers={'Content-Type': 'application/json'})
    with OPENER.open(req, timeout=60) as res:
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
    proc = subprocess.run(cmd, capture_output=True, text=True, timeout=300)
    out = proc.stdout + proc.stderr
    if proc.returncode != expect:
        print('  命令：%s' % ' '.join(cmd))
        print('  返回码 %s（期望 %s）\n%s' % (proc.returncode, expect, out))
        raise AssertionError('子命令返回码不符')
    return out


def check(cond, label, detail=''):
    RESULTS.append((bool(cond), label, detail))
    print('  %s %s%s' % ('✅' if cond else '❌', label, ('  ' + detail) if detail else ''))
    if not cond:
        raise AssertionError(label)


def targets_from_plan(path):
    with open(path, 'r', encoding='utf-8') as fh:
        plan = json.load(fh)
    return {i['source']: i['target'] for i in plan['items']}, plan


def seed_sliced(base, session):
    """切片形态 + 多段 wrist + exo 定序。"""
    p = session
    files = []
    for side in ('left', 'right'):
        for n in ('0001', '0002'):
            files.append('ego/%scamera_%s_part%s.mp4' % (EGO_PREFIX, side, n))
            files.append('ego/%scamera_%s_part%s_pts.csv' % (EGO_PREFIX, side, n))
    files += [
        'ego/%saudio.wav' % EGO_PREFIX, 'ego/%saudio_pts.csv' % EGO_PREFIX,
        'ego/%saudio_002.wav' % EGO_PREFIX, 'ego/%saudio_002_pts.csv' % EGO_PREFIX,
        'ego/%simu_001.csv' % EGO_PREFIX, 'ego/%scapture.json' % EGO_PREFIX,
        'ego/%scalibration_camera.yaml' % EGO_PREFIX,
        'ego/%scalibration_imu.yaml' % EGO_PREFIX,
    ]
    files += ['VID_20260921_102837.mp4', 'VID_20260921_102859.mp4']
    for side in ('left', 'right'):
        # 故意让上传顺序与文件名序号不一致，检验脚本不按 lastModified 排序
        for n in ('000002', '000001', '000003'):
            files.append('wrist_%s/20260921102738_%s.MP4' % (side, n))
    for i, rel in enumerate(files):
        if rel.startswith('VID_'):
            time.sleep(0.02)  # 保证两个 exo 的 lastModified 有先后
        put(base, p + rel, ('payload-%d' % i).encode())
    return files


def seed_single(base, session):
    """单段 wrist（根目录）+ 不切片音频/IMU。"""
    p = session
    files = []
    for side in ('left', 'right'):
        files.append('ego/%scamera_%s_part0001.mp4' % (EGO_PREFIX, side))
        files.append('ego/%scamera_%s_part0001_pts.csv' % (EGO_PREFIX, side))
    files += [
        'ego/%saudio.wav' % EGO_PREFIX, 'ego/%saudio_pts.csv' % EGO_PREFIX,
        'ego/%simu.csv' % EGO_PREFIX, 'ego/%scapture.json' % EGO_PREFIX,
        'ego/metadata_test.json',
        'ego/%scalibration_camera.yaml' % EGO_PREFIX,
        'ego/%scalibration_imu.yaml' % EGO_PREFIX,
        'VID_20260922_090000.mp4', 'VID_20260922_090500.mp4',
        'wrist_left.MP4', 'wrist_right.MP4',
    ]
    for i, rel in enumerate(files):
        if rel.startswith('VID_'):
            time.sleep(0.02)
        put(base, p + rel, ('payload-%d' % i).encode())
    return files


def seed_orphan(base, session):
    """负例：孤儿 pts（有 pts 没视频）+ 左右眼段号不一致。"""
    p = session
    files = []
    for side in ('left', 'right'):
        files.append('ego/%scamera_%s_part0001.mp4' % (EGO_PREFIX, side))
        files.append('ego/%scamera_%s_part0001_pts.csv' % (EGO_PREFIX, side))
    files += ['ego/%scamera_left_part0009_pts.csv' % EGO_PREFIX,
              'ego/%saudio.wav' % EGO_PREFIX, 'ego/%saudio_pts.csv' % EGO_PREFIX,
              'ego/%simu.csv' % EGO_PREFIX]
    for i, rel in enumerate(files):
        put(base, p + rel, ('payload-%d' % i).encode())
    return files


def case_sliced(base, stamp):
    print('\n【用例 1】切片形态 + 多段 wrist + exo 定序')
    session = '_ego_oss_selftest/batch_sliced/'
    delivery = 'delivery/selftest-%s-sliced/' % stamp
    plan_path = '/tmp/ego-oss-selftest-sliced.json'
    files = seed_sliced(base, session)
    before = list_keys(base, session)
    check(len(before) == len(files), '源对象上传完整', '%d 个' % len(before))

    out = run(base, 'check', '--base', base, '--bucket', BUCKET, '--prefix', session, expect=1)
    check('需改名' in out, 'check 只读且报出待改名项')

    out = run(base, 'plan', '--base', base, '--bucket', BUCKET, '--prefix', session,
              '--delivery-prefix', delivery, '--out', plan_path)
    mapping, plan = targets_from_plan(plan_path)
    check(plan['base'] == base and plan['bucket'] == BUCKET, '计划记录服务地址与 bucket')
    check(len(mapping) == len(files), '计划覆盖全部对象（含已无需改名的）', '%d 项' % len(mapping))
    check(len(set(mapping.values())) == len(mapping), '目标名无冲突')

    rel = lambda k: k[len(session):]
    by_old = {rel(k): v for k, v in mapping.items()}
    expectations = {
        EGO_PREFIX + 'camera_left_part0001.mp4': 'ego/ego_left_0001.mp4',
        EGO_PREFIX + 'camera_left_part0002_pts.csv': 'ego/ego_left_0002_pts.csv',
        EGO_PREFIX + 'camera_right_part0002.mp4': 'ego/ego_right_0002.mp4',
        EGO_PREFIX + 'audio.wav': 'ego/ego_audio_0001.wav',
        EGO_PREFIX + 'audio_002.wav': 'ego/ego_audio_0002.wav',
        EGO_PREFIX + 'audio_pts.csv': 'ego/ego_audio_0001_pts.csv',
        EGO_PREFIX + 'audio_002_pts.csv': 'ego/ego_audio_0002_pts.csv',
        EGO_PREFIX + 'imu_001.csv': 'ego/ego_imu_0001.csv',
        EGO_PREFIX + 'capture.json': 'ego/ego_capture.json',
        EGO_PREFIX + 'calibration_camera.yaml': 'ego/ego_calibration_camera.yaml',
        EGO_PREFIX + 'calibration_imu.yaml': 'ego/ego_calibration_imu.yaml',
        'VID_20260921_102837.mp4': 'exo1.mp4',
        'VID_20260921_102859.mp4': 'exo2.mp4',
    }
    for old, want in expectations.items():
        key = 'ego/' + old if old.startswith(EGO_PREFIX) else old
        check(by_old.get(key) == want, '命名规则：%s -> %s' % (short(old), want),
              '' if by_old.get(key) == want else '实际 %s' % by_old.get(key))

    for side in ('left', 'right'):
        for n, idx in [('000001', 1), ('000002', 2), ('000003', 3)]:
            old = 'wrist_%s/20260921102738_%s.MP4' % (side, n)
            want = 'wrist_%s/%d.MP4' % (side, idx)
            check(by_old.get(old) == want, 'wrist 按文件名序号定序：%s -> %s' % (old, want),
                  '' if by_old.get(old) == want else '实际 %s' % by_old.get(old))

    # dry-run 不写对象
    run(base, 'publish', '--plan', plan_path)
    check(list_keys(base, delivery) == [], 'publish 不加 --apply 时 dry-run 不写对象')

    out = run(base, 'publish', '--plan', plan_path, '--apply', '--verify')
    done_line = next((l.strip() for l in out.splitlines() if '发布完成' in l), '')
    check('发布完成' in out and '交付目录复检' in out, '发布任务成功并自动复检', done_line)
    marker = '交付记录 id='
    if marker in out:
        STATE['sliced_id'] = out.split(marker, 1)[1].split('，')[0].strip()
    STATE['sliced_delivery'] = delivery
    after = list_keys(base, session)
    check(before == after, '源对象一个没删、一个没改', '%d 个' % len(after))
    delivered = [k[len(delivery):] for k in list_keys(base, delivery)]
    check(sorted(delivered) == sorted(mapping.values()), '交付目录文件集合与计划完全一致', '%d 个' % len(delivered))
    return True


def case_single(base, stamp):
    print('\n【用例 2】单段 wrist（根目录）+ 不切片音频/IMU')
    session = '_ego_oss_selftest/batch_single/'
    delivery = 'delivery/selftest-%s-single/' % stamp
    plan_path = '/tmp/ego-oss-selftest-single.json'
    files = seed_single(base, session)
    before = list_keys(base, session)
    check(len(before) == len(files), '源对象上传完整', '%d 个' % len(before))

    run(base, 'plan', '--base', base, '--bucket', BUCKET, '--prefix', session,
        '--delivery-prefix', delivery, '--out', plan_path)
    mapping, _ = targets_from_plan(plan_path)
    by_old = {k[len(session):]: v for k, v in mapping.items()}
    check(by_old.get('ego/' + EGO_PREFIX + 'audio.wav') == 'ego/ego_audio.wav', '不切片音频 -> ego_audio.wav')
    check(by_old.get('ego/' + EGO_PREFIX + 'audio_pts.csv') == 'ego/ego_audio_pts.csv', '不切片音频 pts -> ego_audio_pts.csv')
    check(by_old.get('ego/' + EGO_PREFIX + 'imu.csv') == 'ego/ego_imu.csv', '不切片 IMU 不自行编号 -> ego_imu.csv')
    check(by_old.get('ego/metadata_test.json') == 'ego/ego_meta.json', 'meta 归一名 -> ego_meta.json（与 R-04 一致）')
    check(by_old.get('wrist_left.MP4') == 'wrist_left.MP4', '单段 wrist 保持根目录文件名（不转 1.MP4）')
    check(by_old.get('wrist_right.MP4') == 'wrist_right.MP4', '单段 wrist 左右均保持')
    check('根目录单段形态' in (run(base, 'check', '--base', base, '--bucket', BUCKET,
                                  '--prefix', session, expect=1)), '检查报告说明单段形态')

    out = run(base, 'publish', '--plan', plan_path, '--apply', '--verify')
    check('发布完成' in out, '发布成功')
    check(before == list_keys(base, session), '源对象未改动')
    return True


def case_orphan(base, stamp):
    print('\n【用例 3】负例：孤儿 pts / 左右眼错配必须拦下')
    session = '_ego_oss_selftest/batch_orphan/'
    plan_path = '/tmp/ego-oss-selftest-orphan.json'
    if os.path.exists(plan_path):
        os.remove(plan_path)
    seed_orphan(base, session)
    out = run(base, 'plan', '--base', base, '--bucket', BUCKET, '--prefix', session,
              '--out', plan_path, expect=2)
    check('阻塞' in out or '⛔' in out, 'plan 报出阻塞项并中止')
    check('pts 不配对' in out or '孤儿' in out, '阻塞原因指向 pts 配对')
    check(not os.path.exists(plan_path), '阻塞时不生成计划文件')
    return True


def case_guardrails(base, stamp):
    print('\n【用例 4】预检、平台流程与边界')
    # 4.1 计划过期：生成计划后源数据发生变化
    # 这几个会话每次用带批次戳的新前缀，保证脚本可重复运行、不受上次残留影响
    s1 = '_ego_oss_selftest/%s-batch_guard/' % stamp
    p1 = '/tmp/ego-oss-selftest-guard.json'
    seed_single(base, s1)
    run(base, 'plan', '--base', base, '--bucket', BUCKET, '--prefix', s1,
        '--delivery-prefix', 'delivery/selftest-%s-guard/' % stamp, '--out', p1)
    put(base, s1 + 'ego/' + EGO_PREFIX + 'camera_left_part0003.mp4')
    out = run(base, 'publish', '--plan', p1, '--apply', expect=2)
    check('digest' in out, '源对象变化后旧计划被拒绝（digest 校验）')

    # 4.2 交付目录已有同名对象
    s2 = '_ego_oss_selftest/%s-batch_conflict/' % stamp
    d2 = 'delivery/selftest-%s-conflict/' % stamp
    p2 = '/tmp/ego-oss-selftest-conflict.json'
    seed_single(base, s2)
    run(base, 'plan', '--base', base, '--bucket', BUCKET, '--prefix', s2,
        '--delivery-prefix', d2, '--out', p2)
    mapping, _ = targets_from_plan(p2)
    put(base, d2 + sorted(mapping.values())[0])
    out = run(base, 'publish', '--plan', p2, expect=2)
    check('已存在' in out or '拒绝覆盖' in out, '交付目录同名对象被预检拦下')

    # 4.3 左右眼段号不一致
    s3 = '_ego_oss_selftest/%s-batch_mismatch/' % stamp
    files = []
    for side in ('left', 'right'):
        for n in (('0001', '0002') if side == 'left' else ('0001',)):
            files.append('ego/%scamera_%s_part%s.mp4' % (EGO_PREFIX, side, n))
            files.append('ego/%scamera_%s_part%s_pts.csv' % (EGO_PREFIX, side, n))
    files += ['ego/%saudio.wav' % EGO_PREFIX, 'ego/%saudio_pts.csv' % EGO_PREFIX,
              'ego/%simu.csv' % EGO_PREFIX, 'ego/%scapture.json' % EGO_PREFIX,
              'ego/%scalibration_camera.yaml' % EGO_PREFIX,
              'ego/%scalibration_imu.yaml' % EGO_PREFIX]
    for rel in files:
        put(base, s3 + rel)
    out = run(base, 'plan', '--base', base, '--bucket', BUCKET, '--prefix', s3,
              '--out', '/tmp/ego-oss-selftest-mismatch.json', expect=2)
    check('左右眼段号不一致' in out, '左右眼段号错配被拦下')

    # 4.4 verify 别名复检已交付目录
    out = run(base, 'verify', '--base', base, '--bucket', BUCKET,
              '--prefix', STATE['sliced_delivery'], expect=0)
    check('全部符合客户规范' in out, 'verify 别名复检交付目录通过')

    # 4.5 发布记录的下载链接
    did = STATE.get('sliced_id')
    if did:
        out = run(base, 'links', '--base', base, '--delivery-id', did, '--expires', '3600')
        check('共 24 个链接' in out, '发布记录可生成下载链接', 'deliveryId=%s' % did)
    else:
        check(False, '从发布输出解析 deliveryId')


def original_skill_untouched(before, files, label):
    print('\n【用例 5】%s' % label)
    after = snapshot(files)
    check(before == after, label)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--base', default='http://127.0.0.1:8788')
    args = ap.parse_args()
    base = args.base
    if not require_demo(base):
        return 2
    files, label = integrity_targets()
    before = snapshot(files)
    print('  完整性校验对象：%s' % label)
    stamp = time.strftime('%Y%m%d-%H%M%S')
    print('=== ego-batch-rename-for-OSS 端到端自测 ===')
    print('目标实例：%s（已确认是 OSS_DEMO=1 的演示实例）' % base)
    print('批次戳：%s' % stamp)
    try:
        case_sliced(base, stamp)
        case_single(base, stamp)
        case_orphan(base, stamp)
        case_guardrails(base, stamp)
        original_skill_untouched(before, files, label)
    except AssertionError as err:
        print('\n❌ 测试失败：%s' % err)
        return 1
    passed = sum(1 for ok, _, _ in RESULTS if ok)
    failed = len(RESULTS) - passed
    print('\n=== 汇总：%d/%d 项通过%s ===' %
          (passed, len(RESULTS), '' if not failed else '，失败 %d 项' % failed))
    if failed:
        for ok, name, detail in RESULTS:
            if not ok:
                print('  ❌ %s %s' % (name, detail))
    return 0 if not failed else 1


if __name__ == '__main__':
    sys.exit(main())
