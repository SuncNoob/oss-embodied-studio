import { useVirtualizer } from '@tanstack/react-virtual';
import { AlertTriangle, ArrowLeft, ArrowRight, Check, ChevronDown, Copy, Download, File, FileArchive, Folder, Link2, Loader2, PackageCheck, Send, Undo2, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { GENERATED_DIR, LINK_EXPIRY_MAX, LINK_EXPIRY_OPTIONS, defaultDeliveryPrefix, normalizeDeliveryPrefix } from '../../shared/delivery';
import { buildTree, resolveTree, toggleInclude } from '../../shared/publish-tree';
import type { TreeNode, TreeState } from '../../shared/publish-tree';
import type { DeliveryLink, DeliveryLinks as Links, DeliverySummary, JobState, ObjectItem } from '../../shared/types';
import { api, waitForJob } from './api';
import { copyText, cx, formatSize, formatTime } from './lib';
import { Button, Checkbox, IconButton, Input, Label, Modal, Segmented } from './ui';

/** 选中的文件夹里最多列出这么多文件；更多的不显示，跟着所在的文件夹按原名发布 */
const MAX_LISTED = 5000;
const ROW_HEIGHT = 38;
const VISIBLE_ROWS = 8;

/** 演示模式返回的是本服务的相对地址，交出去之前补成完整 URL */
const absolute = (url: string) => new URL(url, window.location.origin).toString();

function CopyButton({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState(false);
  return (
    <IconButton
      label={label}
      onClick={() => {
        void copyText(text).then((ok) => {
          if (!ok) return;
          setDone(true);
          setTimeout(() => setDone(false), 1500);
        });
      }}
    >
      {done ? <Check size={13} className="text-accent" /> : <Copy size={13} />}
    </IconButton>
  );
}

function downloadCsv(name: string, links: DeliveryLink[], prefix: string) {
  const quote = (v: string) => `"${v.replace(/"/g, '""')}"`;
  const rows = links.map((l) => [quote(l.key.slice(prefix.length)), String(l.size), quote(absolute(l.url))].join(','));
  // BOM 让 Excel 按 UTF-8 打开中文文件名
  const blob = new Blob(['﻿', ['path,size,url', ...rows].join('\n')], { type: 'text/csv' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}

/** 链接每次打开都重新签名，所以过期了重新打开交付记录就行 */
export function DeliveryLinks({ id, prefix }: { id: string; prefix: string }) {
  const [expires, setExpires] = useState<number>(LINK_EXPIRY_MAX);
  const [data, setData] = useState<Links | null>(null);
  const links = data?.links ?? null;
  const [reload, setReload] = useState(0);
  /** 正在打包 zip 时的进度 */
  const [zipJob, setZipJob] = useState<JobState | null>(null);
  const [until, setUntil] = useState('');
  const [error, setError] = useState('');
  /** 总链接：一个下载页，里面是全部文件的链接 */
  const [page, setPage] = useState<{ url: string; copied: boolean } | null>(null);
  const [pageBusy, setPageBusy] = useState(false);

  useEffect(() => {
    let live = true;
    setData(null);
    setPage(null);
    api.deliveryLinks(id, expires).then(
      (next) => {
        if (!live) return;
        setData(next);
        setUntil(formatTime(new Date(Date.now() + expires * 1000).toISOString()));
      },
      (err: Error) => live && setError(err.message),
    );
    return () => {
      live = false;
    };
  }, [id, expires, reload]);

  const all = useMemo(() => (links ?? []).map((l) => absolute(l.url)).join('\n'), [links]);

  const makePage = async () => {
    setPageBusy(true);
    setError('');
    try {
      const url = absolute(await api.deliveryPage(id, expires));
      setPage({ url, copied: await copyText(url) });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setPageBusy(false);
    }
  };
  const pack = async () => {
    setError('');
    try {
      const started = await api.zip(id);
      setZipJob(started);
      const done = await waitForJob(started, setZipJob);
      if (done.failed > 0) setError(done.errors[0]?.message ?? '打包失败');
      else setReload((n) => n + 1);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setZipJob(null);
    }
  };

  const totalSize = useMemo(() => (links ?? []).reduce((n, l) => n + l.size, 0), [links]);
  const name = `${prefix.replace(/\/$/, '').replace(/\//g, '_')}.csv`;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Segmented<string>
          label="链接有效期"
          value={String(expires)}
          onChange={(v) => setExpires(Number(v))}
          options={LINK_EXPIRY_OPTIONS.map((o) => ({ value: String(o.seconds), label: o.label }))}
        />
        {links && <span className="text-xs text-faint">有效至 {until}</span>}
        <div className="ml-auto flex flex-wrap gap-1.5">
          <Button size="sm" variant="primary" disabled={!links || pageBusy} onClick={() => void makePage()}>
            {pageBusy ? <Loader2 size={12} className="animate-spin" /> : <Link2 size={12} />}
            总链接
          </Button>
          {data && !data.zip && (
            <Button size="sm" disabled={zipJob !== null} onClick={() => void pack()} title={`打包后多占用 ${formatSize(totalSize)} 存储`}>
              {zipJob ? <Loader2 size={12} className="animate-spin" /> : <FileArchive size={12} />}
              {zipJob ? `打包中 ${zipJob.done} / ${zipJob.total}` : '打包 zip'}
            </Button>
          )}
          <Button size="sm" disabled={!links} onClick={() => void copyText(all)}>
            <Copy size={12} />
            复制全部链接
          </Button>
          <Button size="sm" disabled={!links} onClick={() => links && downloadCsv(name, links, prefix)}>
            <Download size={12} />
            导出 CSV
          </Button>
        </div>
      </div>
      {page && (
        <div className="flex items-center gap-2 rounded-lg border border-accent/50 bg-accent-soft py-1 pr-1 pl-3">
          <span className="shrink-0 text-xs font-medium">{page.copied ? '已复制总链接' : '总链接'}</span>
          <code className="min-w-0 flex-1 truncate font-mono text-[11px] text-dim" title={page.url}>
            {page.url}
          </code>
          <CopyButton text={page.url} label="复制总链接" />
        </div>
      )}
      {data?.zip && (
        <div className="flex items-center gap-2 rounded-lg border border-line bg-bg py-1 pr-1 pl-3">
          <FileArchive size={13} className="shrink-0 text-faint" />
          <a href={absolute(data.zip.url)} className="shrink-0 text-xs font-medium hover:text-accent">
            zip · {formatSize(data.zip.size)}
          </a>
          <code className="min-w-0 flex-1 truncate font-mono text-[11px] text-faint" title={data.zip.url}>
            {absolute(data.zip.url)}
          </code>
          <CopyButton text={absolute(data.zip.url)} label="复制 zip 链接" />
        </div>
      )}
      {error && <p className="text-xs text-danger">{error}</p>}
      {!links ? (
        !error && <div className="flex justify-center py-6">
          <Loader2 size={16} className="animate-spin text-dim" />
        </div>
      ) : (
        <ul className="max-h-72 divide-y divide-line overflow-y-auto rounded-lg border border-line bg-bg">
          {links.map((l) => (
            <li key={l.key} className="flex items-center gap-3 py-1 pr-1 pl-3 font-mono text-[11px]">
              <a href={absolute(l.url)} target="_blank" rel="noreferrer" className="min-w-0 flex-1 truncate hover:text-accent" title={l.key}>
                {l.key.slice(prefix.length)}
              </a>
              <span className="shrink-0 text-faint">{formatSize(l.size)}</span>
              <CopyButton text={absolute(l.url)} label="复制链接" />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

type Listed = { contents: Map<string, { key: string; size: number }[]>; loading: boolean; truncated: boolean; error: string };

/** 列出选中文件夹里的全部文件，发布前可以逐个取消或改名 */
function useFolderContents(bucket: string, folders: string[]): Listed {
  const [listed, setListed] = useState<Listed>({ contents: new Map(), loading: folders.length > 0, truncated: false, error: '' });
  useEffect(() => {
    let live = true;
    const contents: Listed['contents'] = new Map();
    let count = 0;
    let truncated = false;
    const load = async () => {
      for (const folder of folders) {
        const files: { key: string; size: number }[] = [];
        contents.set(folder, files);
        let token: string | undefined;
        do {
          const page = await api.list(bucket, { prefix: folder, recursive: true, limit: MAX_LISTED, token });
          for (const o of page.objects) {
            if (GENERATED_DIR.test(o.key)) continue;
            if (count >= MAX_LISTED) {
              truncated = true;
              break;
            }
            files.push({ key: o.key, size: o.size });
            count++;
          }
          token = page.nextToken ?? undefined;
        } while (token && !truncated && live);
        if (truncated || !live) break;
      }
    };
    load().then(
      () => live && setListed({ contents, loading: false, truncated, error: '' }),
      (err: Error) => live && setListed({ contents, loading: false, truncated: true, error: err.message }),
    );
    return () => {
      live = false;
    };
  }, [bucket, folders]);
  return listed;
}

export function PublishDialog({
  bucket,
  items,
  folders,
  onClose,
}: {
  bucket: string;
  items: ObjectItem[];
  folders: string[];
  onClose: () => void;
}) {
  const [input, setInput] = useState(() => defaultDeliveryPrefix());
  const [job, setJob] = useState<JobState | null>(null);
  const [error, setError] = useState('');
  const [canceling, setCanceling] = useState(false);
  const [state, setState] = useState<TreeState>({ renames: {}, include: {} });
  /** 收起的文件夹 */
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const scrollRef = useRef<HTMLDivElement>(null);

  const listed = useFolderContents(bucket, folders);
  const prefix = normalizeDeliveryPrefix(input);
  const tree = useMemo(
    () => buildTree([...folders.map((source) => ({ source, size: 0 })), ...items.map((i) => ({ source: i.key, size: i.size }))], listed.contents),
    [items, folders, listed.contents],
  );
  const resolved = useMemo(() => resolveTree(tree, state), [tree, state]);
  const visible = useMemo(() => {
    const out: TreeNode[] = [];
    const walk = (nodes: TreeNode[]) => {
      for (const node of nodes) {
        out.push(node);
        if (!closed.has(node.source)) walk(node.children);
      }
    };
    walk(tree);
    return out;
  }, [tree, closed]);
  const problems = useMemo(() => [...resolved.rows.values()].filter((r) => r.problem), [resolved]);
  const running = job?.status === 'running';
  const locked = job !== null;
  /** 文件夹里的文件都列出来了，数量和大小才是准的 */
  const exact = !listed.loading && !listed.truncated;
  const blocked = !prefix || problems.length > 0 || listed.loading || resolved.items.length === 0;

  const virtualizer = useVirtualizer({ count: visible.length, getScrollElement: () => scrollRef.current, estimateSize: () => ROW_HEIGHT, overscan: 10 });

  const rename = (node: TreeNode, name: string | null) =>
    setState((prev) => {
      const renames = { ...prev.renames };
      if (name === null || name === node.name) delete renames[node.source];
      else renames[node.source] = name;
      return { ...prev, renames };
    });
  const toggleOpen = (source: string) =>
    setClosed((prev) => {
      const next = new Set(prev);
      if (next.has(source)) next.delete(source);
      else next.add(source);
      return next;
    });

  const submit = async () => {
    if (blocked) return;
    setError('');
    try {
      const started = await api.publish(bucket, prefix, resolved.items);
      setJob(started);
      setJob(await waitForJob(started, setJob));
      window.dispatchEvent(new Event('oes:refresh'));
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const cancel = async () => {
    if (!job || canceling) return;
    if (!window.confirm('取消交付？将停止后续复制并清理本次已复制的交付副本；源数据不会改动。')) return;
    setCanceling(true);
    try {
      setJob(await api.cancelJob(job.id));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setCanceling(false);
    }
  };

  if (job?.status === 'done' && job.deliveryId && prefix) {
    return (
      <Modal title="交付链接" width="max-w-2xl" onClose={onClose}>
        <div className="space-y-3">
          <p className="text-xs text-dim">
            已发布 {(job.done - job.failed).toLocaleString()} 个文件到 <code className="font-mono text-fg">{prefix}</code>
          </p>
          {job.failed > 0 && <FailedList job={job} />}
          <DeliveryLinks id={job.deliveryId} prefix={prefix} />
        </div>
      </Modal>
    );
  }

  return (
    <Modal
      title="发布交付"
      width="max-w-2xl"
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {job ? '关闭' : '取消'}
          </Button>
          <Button variant="primary" disabled={blocked || running || locked} onClick={() => void submit()}>
            {running ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />}
            {running ? `${job.done} / ${job.total}` : exact ? `发布 ${resolved.files.toLocaleString()} 个文件` : '发布'}
          </Button>
          {running && (
            <Button variant="ghost" disabled={canceling || job?.cancelRequested} onClick={() => void cancel()}>
              <X size={14} />
              {canceling ? '取消中…' : job?.cancelRequested ? '正在取消…' : '取消交付'}
            </Button>
          )}
        </>
      }
    >
      <div className="space-y-4">
        <section>
          <Label>交付目录</Label>
          <div className="flex items-center gap-1.5">
            <span className="shrink-0 font-mono text-xs text-faint">{bucket}/</span>
            <Input mono aria-label="交付目录" value={input} disabled={locked} onChange={(e) => setInput(e.target.value)} />
          </div>
          <p className="mt-1.5 text-xs text-faint">
            复制到交付目录，原文件保留{exact && ` · ${formatSize(resolved.size)}`}
          </p>
        </section>
        <section>
          <Label>发布的内容和名字</Label>
          <div
            ref={scrollRef}
            className="overflow-y-auto rounded-lg border border-line bg-bg"
            style={{ height: Math.min(visible.length, VISIBLE_ROWS) * ROW_HEIGHT + 2 }}
          >
            <div className="relative" style={{ height: virtualizer.getTotalSize() }}>
              {virtualizer.getVirtualItems().map((v) => {
                const node = visible[v.index]!;
                const row = resolved.rows.get(node.source)!;
                const Icon = node.folder ? Folder : File;
                const open = !closed.has(node.source);
                return (
                  <div
                    key={node.source}
                    className="absolute inset-x-0 flex items-center gap-1.5 pr-1 pl-2"
                    style={{ top: v.start, height: ROW_HEIGHT }}
                  >
                    <div className="flex w-[45%] shrink-0 items-center gap-1.5" style={{ paddingLeft: node.depth * 14 }}>
                      {node.children.length > 0 ? (
                        <button
                          type="button"
                          aria-expanded={open}
                          aria-label={`${open ? '收起' : '展开'} ${node.name}`}
                          onClick={() => toggleOpen(node.source)}
                          className="inline-flex size-4 shrink-0 items-center justify-center rounded text-faint hover:text-fg"
                        >
                          <ChevronDown size={12} className={cx('transition-transform', !open && '-rotate-90')} />
                        </button>
                      ) : (
                        <span className="size-4 shrink-0" />
                      )}
                      <Checkbox
                        label={`发布 ${node.name}`}
                        checked={row.check === 'on'}
                        indeterminate={row.check === 'mixed'}
                        onChange={(checked) => !locked && setState((prev) => toggleInclude(prev, node.source, checked))}
                      />
                      <Icon size={12} className="shrink-0 text-faint" />
                      <span className={cx('min-w-0 truncate font-mono text-[11px]', row.check === 'off' ? 'text-faint line-through' : 'text-dim')} title={node.source}>
                        {node.name}
                        {node.folder && '/'}
                      </span>
                    </div>
                    <ArrowRight size={11} className="shrink-0 text-faint" />
                    <Input
                      mono
                      aria-label={`${node.name} 发布后的名字`}
                      title={row.problem ?? row.target}
                      className={cx(row.problem ? 'border-danger!' : row.changed && row.check !== 'off' && 'border-accent/60!')}
                      value={state.renames[node.source] ?? node.name}
                      disabled={locked || row.check === 'off'}
                      onChange={(e) => rename(node, e.target.value)}
                    />
                    <IconButton label="恢复原名" className={cx('size-7 shrink-0', !row.changed && 'invisible')} onClick={() => rename(node, null)}>
                      <Undo2 size={12} />
                    </IconButton>
                  </div>
                );
              })}
            </div>
          </div>
          {listed.loading && (
            <p className="mt-1.5 flex items-center gap-1.5 text-xs text-faint">
              <Loader2 size={11} className="animate-spin" />
              正在列出文件夹里的文件
            </p>
          )}
          {listed.error ? (
            <p className="mt-1.5 text-xs text-warn">文件夹里的文件没有列全（{listed.error}），没列出的按原名发布</p>
          ) : (
            listed.truncated && <p className="mt-1.5 text-xs text-faint">只列出前 {MAX_LISTED.toLocaleString()} 个文件，其余的按原名发布</p>
          )}
          {problems.length > 0 && (
            <p className="mt-1.5 text-xs text-danger">
              {problems[0]!.target}：{problems[0]!.problem}
              {problems.length > 1 && `，另有 ${problems.length - 1} 项有问题`}
            </p>
          )}
        </section>
        {running && (
          <div className="space-y-1.5">
            <div className="h-1 overflow-hidden rounded-full bg-raised">
              <div className="h-full bg-accent transition-[width]" style={{ width: `${(job.done / Math.max(job.total, 1)) * 100}%` }} />
            </div>
            {job.cancelRequested && <p className="text-xs text-warn">正在取消：停止后续复制并清理已复制副本…</p>}
          </div>
        )}
        {job?.canceled && (
          <p className="flex items-center gap-1.5 text-xs text-warn">
            <AlertTriangle size={14} />
            交付已取消：本次已复制副本已清理，源数据未改动。
          </p>
        )}
        {job?.status === 'done' && <FailedList job={job} />}
        {!prefix && <p className="text-xs text-danger">交付目录无效</p>}
        {error && <p className="text-xs text-danger">{error}</p>}
      </div>
    </Modal>
  );
}

function FailedList({ job }: { job: JobState }) {
  if (job.failed === 0) return null;
  return (
    <div className="rounded-lg border border-danger/40 p-2 text-xs">
      <p className="text-danger">{job.failed} 个文件没有发布</p>
      <ul className="mt-1 space-y-0.5 font-mono text-[11px] text-dim">
        {job.errors.slice(0, 5).map((e) => (
          <li key={e.key} className="truncate" title={e.key}>
            {e.key} · {e.message}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function DeliveriesDialog({ bucket, onClose }: { bucket: string; onClose: () => void }) {
  const [list, setList] = useState<DeliverySummary[] | null>(null);
  const [open, setOpen] = useState<DeliverySummary | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    api.deliveries(bucket).then(setList, (err: Error) => setError(err.message));
  }, [bucket]);

  return (
    <Modal
      title={
        open ? (
          <span className="flex min-w-0 items-center gap-1.5">
            <IconButton label="返回" className="-ml-1.5" onClick={() => setOpen(null)}>
              <ArrowLeft size={14} />
            </IconButton>
            <code className="truncate font-mono text-[13px]">{open.prefix}</code>
          </span>
        ) : (
          '交付记录'
        )
      }
      width="max-w-2xl"
      onClose={onClose}
    >
      {open ? (
        <DeliveryLinks id={open.id} prefix={open.prefix} />
      ) : error ? (
        <p className="text-xs text-danger">{error}</p>
      ) : !list ? (
        <div className="flex justify-center py-6">
          <Loader2 size={16} className="animate-spin text-dim" />
        </div>
      ) : list.length === 0 ? (
        <p className="py-6 text-center text-dim">还没有交付记录</p>
      ) : (
        <ul className="divide-y divide-line rounded-lg border border-line">
          {list.map((d) => (
            <li key={d.id}>
              <button type="button" onClick={() => setOpen(d)} className="flex w-full items-center gap-3 px-3 py-2.5 text-left hover:bg-hover">
                <PackageCheck size={14} className="shrink-0 text-faint" />
                <code className="min-w-0 flex-1 truncate font-mono text-xs">{d.prefix}</code>
                <span className="shrink-0 font-mono text-[11px] text-faint">
                  {d.count.toLocaleString()} 个 · {formatSize(d.size)} · {formatTime(d.at)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}
