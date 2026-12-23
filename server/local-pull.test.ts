import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { JobState } from '../shared/types';
import { cancelJob } from './jobs';
import { planLocalPull, startLocalPull } from './local-pull';
import type { PullDeps } from './local-pull';
import { AppError } from './oss';

/** 每个用例一个干净的落盘根目录 */
let dir = '';

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'oes-local-pull-'));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function exists(p: string): Promise<boolean> {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
}

/** 等后台任务跑到 done（任务对象是原地变更的） */
async function waitDone(job: JobState): Promise<void> {
  while (job.status === 'running') await new Promise((r) => setTimeout(r, 10));
}

const listerOf = (files: { key: string; size: number }[]): PullDeps['lister'] => async () => files;

/** 正常返回 body；failKeys 里的 key 返回中途出错的流 */
function downloaderOf(body: string, failKeys: Set<string> = new Set()): PullDeps['downloader'] {
  return async (_bucket, key) => {
    if (failKeys.has(key)) {
      return {
        stream: new Readable({
          read() {
            this.push(Buffer.from(body.slice(0, 1)));
            this.destroy(new Error('下载中断'));
          },
        }),
      };
    }
    return { stream: Readable.from([Buffer.from(body)]) };
  };
}

describe('planLocalPull 只读预演', () => {
  it('列出文件与总大小，排除 _download/，目标目录在根目录之内', async () => {
    const files = [
      { key: 'delivery/x/a.mp4', size: 10 },
      { key: 'delivery/x/sub/b.bin', size: 5 },
      { key: 'delivery/x/_download/20261112.html', size: 7 },
    ];
    const plan = await planLocalPull('bucket', 'delivery/x/', 'out1', { root: dir, lister: listerOf(files) });
    expect(plan.files.map((f) => f.rel)).toEqual(['a.mp4', 'sub/b.bin']);
    expect(plan.totalBytes).toBe(15);
    expect(plan.root).toBe(path.resolve(dir));
    expect(plan.target).toBe(path.resolve(dir, 'out1'));
    expect(plan.target.startsWith(path.resolve(dir) + path.sep)).toBe(true);
  });

  it('子目录留空时直接落盘到根目录', async () => {
    const plan = await planLocalPull('bucket', 'p/', '', { root: dir, lister: listerOf([{ key: 'p/a.bin', size: 1 }]) });
    expect(plan.target).toBe(path.resolve(dir));
  });

  it('没有文件时开始下载报 400', async () => {
    await expect(startLocalPull('bucket', 'p/', '', { root: dir, lister: listerOf([]) })).rejects.toMatchObject({
      status: 400,
    });
  });
});

describe('目标目录监狱：越界输入一律拒绝', () => {
  it('sub 里的 .. 逃逸被拒', async () => {
    for (const sub of ['..', '../out', 'a/../../out']) {
      await expect(planLocalPull('bucket', 'p/', sub, { root: dir, lister: listerOf([]) })).rejects.toMatchObject({
        status: 400,
      });
    }
  });

  it('绝对路径 / 盘符 / UNC / NUL 形式的 sub 被拒', async () => {
    for (const sub of ['/abs', 'C:\\evil', 'c:/evil', '\\\\server\\share', 'bad\u0000dir', 'a\tb']) {
      await expect(planLocalPull('bucket', 'p/', sub, { root: dir, lister: listerOf([]) })).rejects.toBeInstanceOf(AppError);
    }
  });

  it('OSS key 相对部分里的 ..、绝对路径、盘符、NUL 被拒', async () => {
    for (const key of ['p/a/../x.bin', 'p/../../x.bin', 'p//x.bin', 'p/C:/x.bin', 'p/\u0000x.bin']) {
      await expect(
        planLocalPull('bucket', 'p/', '', { root: dir, lister: listerOf([{ key, size: 1 }]) }),
      ).rejects.toMatchObject({ status: 400 });
    }
  });

  it('安全化后重名的两个 key 直接报冲突，不静默覆盖', async () => {
    const files = [
      { key: 'p/a<b.bin', size: 1 },
      { key: 'p/a_b.bin', size: 1 },
    ];
    await expect(planLocalPull('bucket', 'p/', '', { root: dir, lister: listerOf(files) })).rejects.toMatchObject({
      status: 400,
    });
  });
});

describe('sanitize：Windows 保留名与非法字符', () => {
  it('非法字符替换成 _，控制字符替换成 _，保留名加前缀', async () => {
    const files = [
      { key: 'p/a<>:"|?*c.bin', size: 1 },
      { key: 'p/CON.bin', size: 1 },
      { key: 'p/com1.bin', size: 1 },
      { key: 'p/a\u0001b.bin', size: 1 },
    ];
    const plan = await planLocalPull('bucket', 'p/', '', { root: dir, lister: listerOf(files) });
    expect(plan.files.map((f) => f.rel)).toEqual(['a_______c.bin', '_CON.bin', '_com1.bin', 'a_b.bin']);
  });

  it('下载后本地文件名就是安全化后的名字', async () => {
    const files = [
      { key: 'p/CON.bin', size: 1 },
      { key: 'p/d<a>e.bin', size: 1 },
    ];
    const job = await startLocalPull('bucket', 'p/', '', { root: dir, lister: listerOf(files), downloader: downloaderOf('x') });
    await waitDone(job);
    expect(await exists(path.join(dir, '_CON.bin'))).toBe(true);
    expect(await exists(path.join(dir, 'd_a_e.bin'))).toBe(true);
    expect(job.failed).toBe(0);
  });
});

describe('下载执行', () => {
  it('已存在且大小相同的文件跳过，不再请求 OSS', async () => {
    await writeFile(path.join(dir, 'a.bin'), '123');
    let opened = 0;
    const downloader: PullDeps['downloader'] = async (_bucket, _key) => {
      opened++;
      return { stream: Readable.from([Buffer.from('xyz')]) };
    };
    const files = [
      { key: 'p/a.bin', size: 3 },
      { key: 'p/b.bin', size: 3 },
    ];
    const job = await startLocalPull('bucket', 'p/', '', { root: dir, lister: listerOf(files), downloader });
    await waitDone(job);
    expect(job.skipped).toBe(1);
    expect(job.bytesDone).toBe(6);
    expect(opened).toBe(1);
    expect(await readFile(path.join(dir, 'a.bin'), 'utf8')).toBe('123'); // 原文件没被覆盖
    expect(await readFile(path.join(dir, 'b.bin'), 'utf8')).toBe('xyz');
  });

  it('.part 写完改名成正式文件，父目录自动创建，不留 .part 残留', async () => {
    const files = [{ key: 'p/d/e.bin', size: 3 }];
    const job = await startLocalPull('bucket', 'p/', '', { root: dir, lister: listerOf(files), downloader: downloaderOf('xyz') });
    await waitDone(job);
    expect((await stat(path.join(dir, 'd', 'e.bin'))).size).toBe(3);
    expect(await readFile(path.join(dir, 'd', 'e.bin'), 'utf8')).toBe('xyz');
    expect(await exists(path.join(dir, 'd', 'e.bin.part'))).toBe(false);
  });

  it('单个文件失败：清理它的 .part、计入 failed，其它文件照常完成', async () => {
    const files = [
      { key: 'p/ok1.bin', size: 3 },
      { key: 'p/bad.bin', size: 3 },
      { key: 'p/ok2.bin', size: 3 },
    ];
    const job = await startLocalPull('bucket', 'p/', '', {
      root: dir,
      lister: listerOf(files),
      downloader: downloaderOf('xyz', new Set(['p/bad.bin'])),
    });
    await waitDone(job);
    expect(job.done).toBe(3);
    expect(job.failed).toBe(1);
    expect(job.errors[0]!.key).toBe('p/bad.bin');
    expect(job.errors[0]!.message).toContain('下载中断');
    expect(await exists(path.join(dir, 'bad.bin'))).toBe(false);
    expect(await exists(path.join(dir, 'bad.bin.part'))).toBe(false);
    expect(await exists(path.join(dir, 'ok1.bin'))).toBe(true);
    expect(await exists(path.join(dir, 'ok2.bin'))).toBe(true);
  });

  it('同时最多 3 个文件在下载', async () => {
    const files = Array.from({ length: 10 }, (_, i) => ({ key: `p/f${i}.bin`, size: 3 }));
    let active = 0;
    let peak = 0;
    const downloader: PullDeps['downloader'] = async () => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 25));
      active--;
      return { stream: Readable.from([Buffer.from('xyz')]) };
    };
    const job = await startLocalPull('bucket', 'p/', '', { root: dir, lister: listerOf(files), downloader });
    await waitDone(job);
    expect(job.done).toBe(10);
    expect(job.failed).toBe(0);
    expect(peak).toBeLessThanOrEqual(3);
    expect(peak).toBeGreaterThan(1);
  });

  it('进度字段（done / bytesDone）单调不减', async () => {
    const files = Array.from({ length: 12 }, (_, i) => ({ key: `p/f${i}.bin`, size: 4 }));
    const downloader: PullDeps['downloader'] = async () => {
      await new Promise((r) => setTimeout(r, 15));
      return { stream: Readable.from([Buffer.from('abcd')]) };
    };
    const job = await startLocalPull('bucket', 'p/', '', { root: dir, lister: listerOf(files), downloader });
    const samples: { done: number; bytes: number }[] = [];
    while (job.status === 'running') {
      samples.push({ done: job.done, bytes: job.bytesDone ?? 0 });
      await new Promise((r) => setTimeout(r, 5));
    }
    samples.push({ done: job.done, bytes: job.bytesDone ?? 0 });
    for (let i = 1; i < samples.length; i++) {
      expect(samples[i]!.done).toBeGreaterThanOrEqual(samples[i - 1]!.done);
      expect(samples[i]!.bytes).toBeGreaterThanOrEqual(samples[i - 1]!.bytes);
    }
    expect(job.done).toBe(12);
    expect(job.bytesDone).toBe(48);
    expect(job.bytesTotal).toBe(48);
  });

  it('下载中途取消：标记 canceled、无 .part 残留、已完成文件保留', async () => {
    const files = Array.from({ length: 40 }, (_, i) => ({ key: `p/f${String(i).padStart(2, '0')}.bin`, size: 4 }));
    const downloader: PullDeps['downloader'] = async () => {
      await new Promise((r) => setTimeout(r, 20));
      return { stream: Readable.from([Buffer.from('abcd')]) };
    };
    const job = await startLocalPull('bucket', 'p/', '', { root: dir, lister: listerOf(files), downloader });
    // 跑几个文件后取消
    for (let i = 0; i < 200 && job.done < 4; i++) await new Promise((r) => setTimeout(r, 5));
    cancelJob(job.id);
    await waitDone(job);

    expect(job.canceled).toBe(true);
    expect(job.done).toBeLessThan(40);
    // 没有任何 .part 残留
    const { globSync } = await import('node:fs');
    const parts = globSync('**/*.part', { cwd: dir });
    expect(parts.length).toBe(0);
    // 已完成的文件确实落盘了（至少一个）
    const done = globSync('**/*.bin', { cwd: dir });
    expect(done.length).toBeGreaterThanOrEqual(1);
  });
});

describe('选中文件下载（items 模式）', () => {
  const forbidLister: PullDeps['lister'] = async () => {
    throw new Error('选中模式不应列举整个前缀');
  };

  it('只按传入的 key 生成预演，不列举整个前缀', async () => {
    const items = [
      { key: 'p/a.mp4', size: 10 },
      { key: 'p/sub/b.bin', size: 5 },
      { key: 'p/a.mp4', size: 10 }, // 重复项去重
      { key: 'p/_download/page.html', size: 3 }, // 生成物排除
    ];
    const plan = await planLocalPull('bucket', 'p/', '', { root: dir, lister: forbidLister }, items);
    expect(plan.files.map((f) => f.key)).toEqual(['p/a.mp4', 'p/sub/b.bin']);
    expect(plan.files.map((f) => f.rel)).toEqual(['a.mp4', 'sub/b.bin']);
    expect(plan.totalBytes).toBe(15);
  });

  it('只下载选中的文件，同前缀其他文件不落盘', async () => {
    const opened: string[] = [];
    const downloader: PullDeps['downloader'] = async (_bucket, key) => {
      opened.push(key);
      return { stream: Readable.from([Buffer.from('abcd')]) };
    };
    const job = await startLocalPull(
      'bucket',
      'p/',
      'only',
      { root: dir, lister: forbidLister, downloader },
      [
        { key: 'p/a.mp4', size: 4 },
        { key: 'p/sub/b.bin', size: 4 },
      ],
    );
    await waitDone(job);
    expect(job.failed).toBe(0);
    expect(job.done).toBe(2);
    expect(opened.sort()).toEqual(['p/a.mp4', 'p/sub/b.bin']);
    expect(await readFile(path.join(dir, 'only', 'a.mp4'), 'utf8')).toBe('abcd');
    expect(await readFile(path.join(dir, 'only', 'sub', 'b.bin'), 'utf8')).toBe('abcd');
    expect(await exists(path.join(dir, 'only', 'other.mp4'))).toBe(false);
  });

  it('拒绝不在当前前缀下的 key 与非法 size', async () => {
    await expect(
      planLocalPull('bucket', 'p/', '', { root: dir, lister: forbidLister }, [{ key: 'q/a.mp4', size: 4 }]),
    ).rejects.toThrow('不在当前目录');
    await expect(
      planLocalPull('bucket', 'p/', '', { root: dir, lister: forbidLister }, [{ key: 'p/a.mp4', size: -1 }]),
    ).rejects.toThrow('文件大小无效');
  });
});
