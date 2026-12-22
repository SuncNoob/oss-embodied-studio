import { AlertTriangle, CheckCircle2, Loader2, Undo2, X } from 'lucide-react';
import { createContext, useCallback, useContext, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import type { JobState } from '../../shared/types';
import { api, waitForJob } from './api';
import { Button, IconButton } from './ui';

interface Toast {
  id: string;
  label: string;
  running: boolean;
  done: number;
  total: number;
  /** 进度条百分比；上传按字节算，所以和 done/total 分开 */
  pct: number;
  errors: { key: string; message: string }[];
  failed: number;
  error?: string;
  journalId?: string;
  undone?: boolean;
  cancel?: () => void;
}

export interface TaskContext {
  signal: AbortSignal;
  progress: (done: number, pct: number) => void;
  fail: (key: string, message: string) => void;
}

interface JobsApi {
  /** 跟踪一个服务端后台任务，右下角显示进度；任务结束后调用 onDone */
  track: (label: string, start: () => Promise<JobState>, onDone?: (job: JobState) => void) => Promise<void>;
  /** 在浏览器里执行的任务（上传），可以取消 */
  run: (label: string, total: number, task: (ctx: TaskContext) => Promise<void>, onDone?: () => void) => Promise<void>;
  notifyError: (label: string, error: unknown) => void;
}

const JobsContext = createContext<JobsApi | null>(null);
const MAX_ERRORS = 200;

export function useJobs(): JobsApi {
  const ctx = useContext(JobsContext);
  if (!ctx) throw new Error('JobsProvider missing');
  return ctx;
}

const blank = (label: string): Toast => ({
  id: crypto.randomUUID(),
  label,
  running: true,
  done: 0,
  total: 0,
  pct: 0,
  errors: [],
  failed: 0,
});

export function JobsProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);

  const patch = useCallback((id: string, next: Partial<Toast> | ((t: Toast) => Partial<Toast>)) => {
    setToasts((list) => list.map((t) => (t.id === id ? { ...t, ...(typeof next === 'function' ? next(t) : next) } : t)));
  }, []);
  const dismiss = useCallback((id: string) => setToasts((list) => list.filter((t) => t.id !== id)), []);
  const settle = useCallback(
    (id: string, clean: boolean) => {
      if (clean) setTimeout(() => dismiss(id), 4000);
    },
    [dismiss],
  );

  const track = useCallback<JobsApi['track']>(
    async (label, start, onDone) => {
      const toast = blank(label);
      setToasts((list) => [...list, toast]);
      let serverJobId: string | null = null;
      const show = (job: JobState) =>
        patch(toast.id, {
          running: job.status === 'running',
          done: job.done,
          total: job.total,
          pct: job.total > 0 ? (job.done / job.total) * 100 : 0,
          errors: job.errors,
          failed: job.failed,
          journalId: job.journalId,
        });
      try {
        const job = await start();
        serverJobId = job.id;
        // 服务端任务可取消：点按钮调用 cancel 接口，轮询会在任务收尾后看到 canceled
        patch(toast.id, {
          cancel: () => {
            if (!serverJobId) return;
            void api
              .cancelJob(serverJobId)
              .then((c) => patch(toast.id, { running: c.status === 'running' }))
              .catch((err: Error) => patch(toast.id, { error: err.message }));
          },
        });
        show(job);
        const done = await waitForJob(job, show);
        show(done);
        if (done.canceled) {
          patch(toast.id, { running: false, cancel: undefined, error: '已取消：已完成的改动保留，未执行的不再进行' });
          return;
        }
        patch(toast.id, { cancel: undefined });
        onDone?.(done);
        settle(toast.id, done.failed === 0 && !done.journalId);
      } catch (err) {
        patch(toast.id, { running: false, cancel: undefined, error: (err as Error).message });
      }
    },
    [patch, settle],
  );

  const run = useCallback<JobsApi['run']>(
    async (label, total, task, onDone) => {
      const controller = new AbortController();
      const toast = { ...blank(label), total, cancel: () => controller.abort() };
      setToasts((list) => [...list, toast]);
      let failed = 0;
      try {
        await task({
          signal: controller.signal,
          progress: (done, pct) => patch(toast.id, { done, pct }),
          fail: (key, message) => {
            failed++;
            patch(toast.id, (t) => ({
              failed: t.failed + 1,
              errors: t.errors.length < MAX_ERRORS ? [...t.errors, { key, message }] : t.errors,
            }));
          },
        });
        patch(toast.id, { running: false, cancel: undefined, error: controller.signal.aborted ? '已取消' : undefined });
        settle(toast.id, failed === 0 && !controller.signal.aborted);
      } catch (err) {
        patch(toast.id, { running: false, cancel: undefined, error: (err as Error).message });
      }
      onDone?.();
    },
    [patch, settle],
  );

  const notifyError = useCallback<JobsApi['notifyError']>((label, error) => {
    setToasts((list) => [...list, { ...blank(label), running: false, error: (error as Error).message }]);
  }, []);

  const value = useMemo(() => ({ track, run, notifyError }), [track, run, notifyError]);

  const undo = (toast: Toast) => {
    const journalId = toast.journalId;
    if (!journalId) return;
    dismiss(toast.id);
    void track('撤销重命名', () => api.undo(journalId), () => window.dispatchEvent(new Event('oes:refresh')));
  };

  return (
    <JobsContext.Provider value={value}>
      {children}
      <div className="pointer-events-none fixed right-4 bottom-4 z-50 flex w-80 flex-col gap-2" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className="pointer-events-auto animate-rise rounded-xl border border-line bg-raised p-3 shadow-[var(--shadow)]">
            <div className="flex items-center gap-2">
              {t.running ? (
                <Loader2 size={15} className="animate-spin text-accent" />
              ) : t.error || t.failed > 0 ? (
                <AlertTriangle size={15} className="text-warn" />
              ) : (
                <CheckCircle2 size={15} className="text-accent" />
              )}
              <span className="min-w-0 flex-1 truncate text-[13px] font-medium">{t.label}</span>
              {t.total > 0 && (
                <span className="font-mono text-[11px] text-dim">
                  {t.done}/{t.total}
                </span>
              )}
              {t.running && t.cancel && (
                <IconButton label="取消" className="-mr-1 size-6" onClick={t.cancel}>
                  <X size={13} />
                </IconButton>
              )}
              {!t.running && (
                <IconButton label="关闭" className="-mr-1 size-6" onClick={() => dismiss(t.id)}>
                  <X size={13} />
                </IconButton>
              )}
            </div>
            {t.total > 0 && (
              <div className="mt-2.5 h-1 overflow-hidden rounded-full bg-line">
                <div className="h-full rounded-full bg-accent transition-[width] duration-300" style={{ width: `${Math.min(100, t.pct)}%` }} />
              </div>
            )}
            {t.error && <p className="mt-2 text-xs break-words text-danger">{t.error}</p>}
            {t.failed > 0 && (
              <details className="mt-2 text-xs text-dim">
                <summary className="cursor-pointer text-warn">{t.failed} 个失败</summary>
                <ul className="mt-1.5 max-h-32 space-y-1 overflow-y-auto font-mono text-[11px]">
                  {t.errors.map((e, i) => (
                    <li key={i} className="break-all">
                      <span className="text-fg">{e.key}</span> {e.message}
                    </li>
                  ))}
                </ul>
              </details>
            )}
            {!t.running && t.journalId && (
              <Button size="sm" variant="ghost" className="mt-2 -ml-1.5" onClick={() => undo(t)}>
                <Undo2 size={13} />
                撤销
              </Button>
            )}
          </div>
        ))}
      </div>
    </JobsContext.Provider>
  );
}
