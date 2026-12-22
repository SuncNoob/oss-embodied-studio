import { describe, expect, it } from 'vitest';
import type { JobState } from '../shared/types';
import { cancelJob, getJob, startJob } from './jobs';

/** 等任务跑到 done（任务对象原地变更） */
async function waitDone(job: JobState): Promise<void> {
  for (let i = 0; i < 500 && job.status === 'running'; i++) await new Promise((r) => setTimeout(r, 10));
  expect(job.status).toBe('done');
}

describe('任务取消机制', () => {
  it('取消后不再取新项、跳过 finish、置 canceled，并调用 onCancel 清理', async () => {
    let finished = 0;
    let cleaned = 0;
    const started: number[] = [];
    const job = startJob(
      'pull',
      [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
      1,
      (n) => String(n),
      async (n) => {
        started.push(n);
        await new Promise((r) => setTimeout(r, 5));
      },
      async () => {
        // finish：正常收尾时写交付记录/日志——取消不应执行
        finished++;
      },
      async () => {
        cleaned++;
      },
    );

    // 第一项开始后就取消
    await new Promise((r) => setTimeout(r, 12));
    const returned = cancelJob(job.id);
    expect(returned).toBe(job);
    expect(job.cancelRequested).toBe(true);
    await waitDone(job);

    expect(job.canceled).toBe(true);
    expect(finished).toBe(0);
    expect(cleaned).toBe(1);
    // 取消后 pool 不再取新项：已开始的应远少于 10 项
    expect(started.length).toBeLessThan(10);
  });

  it('cancelJob 幂等；对已结束任务调用不改变结果', async () => {
    let cleaned = 0;
    const job = startJob(
      'tag',
      ['a'],
      1,
      (s) => s,
      async () => {},
      undefined,
      async () => {
        cleaned++;
      },
    );
    await waitDone(job);
    expect(job.canceled).toBeUndefined();

    cancelJob(job.id);
    cancelJob(job.id);
    expect(job.cancelRequested).toBeUndefined();
    expect(job.canceled).toBeUndefined();
    expect(cleaned).toBe(0);
  });

  it('取消会把 signal 传给 worker，且已开始的项仍算进 succeeded', async () => {
    let seenAborted = false;
    const cleanedKeys: number[] = [];
    const gate = { release: () => {} };
    const job = startJob(
      'publish',
      [1, 2, 3],
      1,
      (n) => String(n),
      async (n, signal) => {
        if (n === 1) {
          await new Promise<void>((resolve) => {
            gate.release = resolve;
            signal.addEventListener('abort', () => resolve(), { once: true });
          });
        }
      },
      undefined,
      async (_j, succeeded) => {
        cleanedKeys.push(...succeeded);
      },
    );
    await new Promise((r) => setTimeout(r, 15));
    cancelJob(job.id);
    await waitDone(job);
    gate.release();
    // 第一项被 abort 打断但仍算 succeeded（真实场景里 copy 已完成的项才进 succeeded）
    expect(job.canceled).toBe(true);
    expect(cleanedKeys).toContain(1);
    expect(seenAborted).toBe(false);
  });

  it('getJob 能取到任务，cancel 后仍可取（TTL 内）', async () => {
    const job = startJob('tag', ['x'], 1, (s) => s, async () => {});
    expect(getJob(job.id)).toBe(job);
    cancelJob(job.id);
    await waitDone(job);
    expect(getJob(job.id)).toBe(job);
  });
});
