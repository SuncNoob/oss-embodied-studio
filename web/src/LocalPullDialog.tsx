import { AlertTriangle, Check, HardDriveDownload, Info, Loader2, RefreshCw, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { JobState, PullKeyItem, PullPlan } from '../../shared/types';
import { api, waitForJob } from './api';
import { formatSize } from './lib';
import { Button, Input, Label, Modal } from './ui';

/**
 * 下载到本机：
 * - 传 items（选中文件）：只下载这些文件，打开即自动开始
 * - 不传 items：按 OSS 前缀统计全部文件，人工确认后开始
 */
export function LocalPullDialog({
  bucket,
  initialPrefix,
  items,
  onClose,
}: {
  bucket: string;
  initialPrefix: string;
  items?: PullKeyItem[];
  onClose: () => void;
}) {
  const [prefix, setPrefix] = useState(initialPrefix);
  const [sub, setSub] = useState('');
  const [plan, setPlan] = useState<PullPlan | null>(null);
  const [root, setRoot] = useState('');
  const [planning, setPlanning] = useState(false);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState('');
  const [job, setJob] = useState<JobState | null>(null);
  const [canceling, setCanceling] = useState(false);
  const startedOnce = useRef(false);

  // 选中模式：预演后直接启动下载；前缀模式：只统计一次，等用户点「开始下载」
  useEffect(() => {
    let live = true;
    setPlanning(true);
    api
      .pullLocalPlan(bucket, initialPrefix, '', items)
      .then(async (p) => {
        if (!live) return;
        setPlan(p);
        setRoot(p.root);
        setPlanning(false);
        if (!items || startedOnce.current) return;
        startedOnce.current = true;
        setStarting(true);
        try {
          const jobId = await api.pullLocalStart(bucket, initialPrefix, '', items);
          const started = await api.job(jobId);
          if (!live) return;
          setJob(started);
          await waitForJob(started, setJob);
        } catch (err) {
          if (live) setError((err as Error).message);
        } finally {
          if (live) setStarting(false);
        }
      })
      .catch((err: Error) => {
        if (live) setError(err.message);
      })
      .finally(() => {
        if (live) setPlanning(false);
      });
    return () => {
      live = false;
    };
  }, [bucket, initialPrefix, items]);

  const running = job?.status === 'running';
  const locked = job !== null;

  const planFiles = async () => {
    if (planning || locked) return;
    setPlanning(true);
    setError('');
    setPlan(null);
    try {
      const p = await api.pullLocalPlan(bucket, prefix, sub, items);
      setPlan(p);
      setRoot(p.root);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setPlanning(false);
    }
  };

  const start = async () => {
    if (!plan || plan.files.length === 0 || locked) return;
    setStarting(true);
    setError('');
    try {
      const jobId = await api.pullLocalStart(bucket, prefix, sub, items);
      const started = await api.job(jobId);
      setJob(started);
      await waitForJob(started, setJob);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setStarting(false);
    }
  };

  const cancel = async () => {
    if (!job || canceling) return;
    if (!window.confirm('取消下载？将停止后续传输并清理未完成的临时文件；已下载完成的文件会保留。')) return;
    setCanceling(true);
    try {
      setJob(await api.cancelJob(job.id));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setCanceling(false);
    }
  };

  const done = job?.status === 'done' && !job.canceled;
  const canceled = job?.canceled === true;
  const downloaded = done ? job!.done - job!.failed - (job!.skipped ?? 0) : 0;
  const sep = root.includes('\\') ? '\\' : '/';

  return (
    <Modal title={items ? '下载选中文件' : '下载到本机'} width="max-w-xl" onClose={onClose}>
      <div className="space-y-4">
        {/* 与 zip 交付的区别 */}
        <div className="flex gap-2 rounded-lg border border-line bg-bg px-3 py-2 text-xs">
          <Info size={14} className="mt-0.5 shrink-0" />
          <div className="text-dim">
            {items ? (
              <>
                只下载<b className="text-fg">选中的 {items.length.toLocaleString()} 个文件</b>到
                <b className="text-fg">运行 Studio 的这台机器</b>
                ：不产生 OSS 副本、不占额外存储，内网 endpoint 下免流量。本地已存在且大小相同的文件自动跳过。
              </>
            ) : (
              <>
                把前缀下的全部文件流式下载到<b className="text-fg">运行 Studio 的这台机器</b>
                ：不产生 OSS 副本、不占额外存储，内网 endpoint 下免流量。本地已存在且大小相同的文件自动跳过，目录里的 `_download/` 不下载。
              </>
            )}
          </div>
        </div>

        {!items && (
          <section>
            <Label>OSS 前缀</Label>
            <div className="flex items-center gap-1.5">
              <span className="shrink-0 font-mono text-xs text-faint">{bucket}/</span>
              <Input
                mono
                aria-label="OSS 前缀"
                placeholder="delivery/20261112-1630/"
                value={prefix}
                disabled={locked}
                onChange={(e) => {
                  setPrefix(e.target.value);
                  setPlan(null);
                }}
              />
            </div>
          </section>
        )}

        {!items && (
          <section>
            <Label>本地目录（下载根目录下的子目录，可留空）</Label>
            <div className="flex items-center gap-1.5">
              <span className="max-w-52 shrink-0 truncate font-mono text-xs text-faint" title={root}>
                {root ? root + sep : '…'}
              </span>
              <Input
                mono
                aria-label="本地子目录"
                placeholder="直接放根目录"
                value={sub}
                disabled={locked}
                onChange={(e) => {
                  setSub(e.target.value);
                  setPlan(null);
                }}
              />
            </div>
            {plan && (
              <p className="mt-1.5 break-all text-xs text-faint">
                落盘到 <code className="font-mono text-dim">{plan.target}</code>
              </p>
            )}
          </section>
        )}
        {items && plan && (
          <p className="break-all text-xs text-faint">
            落盘到 <code className="font-mono text-dim">{plan.target}</code>
          </p>
        )}

        {/* 预演结果 */}
        {planning && (
          <p className="flex items-center gap-1.5 text-xs text-faint">
            <Loader2 size={12} className="animate-spin" />
            {items ? '正在准备选中文件…' : '正在统计前缀下的文件'}
          </p>
        )}
        {plan && (
          <div className="rounded-lg border border-line bg-bg px-3 py-2 text-xs text-dim">
            共 <b className="text-fg">{plan.files.length.toLocaleString()}</b> 个文件 · {formatSize(plan.totalBytes)}
          </div>
        )}

        {error && <p className="break-words text-xs text-danger">{error}</p>}

        {/* 下载进度 */}
        {running && (
          <div className="space-y-1.5">
            <div className="h-1 overflow-hidden rounded-full bg-raised">
              <div className="h-full bg-accent transition-[width]" style={{ width: `${(job!.done / Math.max(job!.total, 1)) * 100}%` }} />
            </div>
            <p className="flex flex-wrap items-center gap-x-2 text-xs text-faint">
              <Loader2 size={12} className="animate-spin" />
              {job!.cancelRequested ? '正在取消…' : '正在下载'} {job!.done} / {job!.total} · {formatSize(job!.bytesDone ?? 0)} / {formatSize(job!.bytesTotal ?? 0)}
              {job!.skipped ? ` · 已跳过 ${job!.skipped}` : ''}
              {job!.failed ? ` · 失败 ${job!.failed}` : ''}
            </p>
            <Button size="sm" variant="ghost" disabled={canceling || job!.cancelRequested} onClick={() => void cancel()}>
              <X size={13} />
              {canceling ? '取消中…' : job!.cancelRequested ? '正在取消…' : '取消下载'}
            </Button>
          </div>
        )}

        {/* 取消结果 */}
        {canceled && (
          <div className="rounded-lg border border-warn/40 bg-warn-soft px-3 py-2 text-xs text-dim">
            <p className="flex items-center gap-1.5 text-warn">
              <AlertTriangle size={14} />
              下载已取消：未完成的临时文件已清理，已完成的文件保留在
              <code className="font-mono text-fg">{plan?.target}</code>
            </p>
          </div>
        )}

        {/* 结果统计 */}
        {done && (
          <div className="space-y-2 rounded-lg border border-accent/40 bg-accent-soft px-3 py-2 text-xs">
            <p className="flex items-center gap-1.5 text-dim">
              {job!.failed > 0 ? <AlertTriangle size={14} className="text-warn" /> : <Check size={14} className="text-accent" />}
              下载完成：{downloaded.toLocaleString()} 个 · 跳过 {(job!.skipped ?? 0).toLocaleString()} 个
              {job!.failed > 0 ? ` · 失败 ${job!.failed} 个` : ''}
            </p>
            <p className="break-all text-dim">
              本地目录 <code className="font-mono text-fg">{plan?.target}</code>
            </p>
          </div>
        )}
        {done && job!.failed > 0 && (
          <div className="rounded-lg border border-danger/40 p-2 text-xs">
            <p className="text-danger">以下文件没有下载成功</p>
            <ul className="mt-1 space-y-0.5 font-mono text-[11px] text-dim">
              {job!.errors.slice(0, 5).map((e) => (
                <li key={e.key} className="truncate" title={`${e.key} · ${e.message}`}>
                  {e.key} · {e.message}
                </li>
              ))}
              {job!.errors.length > 5 && <li>… 共 {job!.errors.length} 条</li>}
            </ul>
          </div>
        )}

        {!items && (
          <div className="flex items-center gap-2 border-t border-line pt-3">
            <Button disabled={planning || locked} onClick={() => void planFiles()}>
              {planning ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}
              {planning ? '统计中…' : '统计'}
            </Button>
            <Button variant="primary" disabled={!plan || plan.files.length === 0 || locked} onClick={() => void start()}>
              {running || starting ? <Loader2 size={14} className="animate-spin" /> : <HardDriveDownload size={14} />}
              {running ? '下载中…' : done ? '已下载' : starting ? '启动中…' : '开始下载'}
            </Button>
            <span className="text-xs text-faint">只从 OSS 读取，不改动云端文件</span>
          </div>
        )}
        {items && !planning && !job && !error && (
          <p className="border-t border-line pt-3 text-xs text-faint">正在启动下载…</p>
        )}
      </div>
    </Modal>
  );
}
