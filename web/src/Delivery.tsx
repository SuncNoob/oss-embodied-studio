import { ArrowLeft, ArrowRight, Check, Copy, Download, File, FileArchive, Folder, Link2, Loader2, PackageCheck, Send, Undo2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { LINK_EXPIRY_MAX, LINK_EXPIRY_OPTIONS, defaultDeliveryPrefix, normalizeDeliveryPrefix, planPublish } from '../../shared/delivery';
import type { DeliveryLink, DeliveryLinks as Links, DeliverySummary, JobState, ObjectItem } from '../../shared/types';
import { api, waitForJob } from './api';
import { copyText, cx, formatSize, formatTime } from './lib';
import { Button, IconButton, Input, Label, Modal, Segmented } from './ui';

/** 可以逐个改名的条目数；选得更多时其余的按原路径发布 */
const EDITABLE = 200;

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

  /** 改过名字的条目：源 → 在交付目录里的新路径 */
  const [renames, setRenames] = useState<Record<string, string>>({});

  const prefix = normalizeDeliveryPrefix(input);
  const plan = useMemo(
    () => planPublish([...folders, ...items.map((i) => i.key)].map((source) => ({ source, target: renames[source] }))),
    [items, folders, renames],
  );
  const invalid = plan.some((p) => p.problem);
  const totalSize = useMemo(() => items.reduce((n, i) => n + i.size, 0), [items]);
  const running = job?.status === 'running';

  const rename = (source: string, target: string | null) =>
    setRenames((prev) => {
      const next = { ...prev };
      if (target === null) delete next[source];
      else next[source] = target;
      return next;
    });

  const submit = async () => {
    if (!prefix || invalid) return;
    setError('');
    try {
      const started = await api.publish(
        bucket,
        prefix,
        plan.map((p) => (p.target === p.original ? { source: p.source } : { source: p.source, target: p.target })),
      );
      setJob(started);
      setJob(await waitForJob(started, setJob));
      window.dispatchEvent(new Event('oes:refresh'));
    } catch (err) {
      setError((err as Error).message);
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
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {job ? '关闭' : '取消'}
          </Button>
          <Button variant="primary" disabled={!prefix || invalid || running || job !== null} onClick={() => void submit()}>
            {running ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />}
            {running ? `${job.done} / ${job.total}` : folders.length > 0 ? '发布' : `发布 ${items.length.toLocaleString()} 个文件`}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <section>
          <Label>交付目录</Label>
          <div className="flex items-center gap-1.5">
            <span className="shrink-0 font-mono text-xs text-faint">{bucket}/</span>
            <Input mono aria-label="交付目录" value={input} disabled={job !== null} onChange={(e) => setInput(e.target.value)} />
          </div>
          <p className="mt-1.5 text-xs text-faint">
            复制到交付目录，原文件保留{folders.length === 0 && ` · ${formatSize(totalSize)}`}
          </p>
        </section>
        <section>
          <Label>发布后的名字</Label>
          <ul className="max-h-64 space-y-1 overflow-y-auto rounded-lg border border-line bg-bg p-1.5">
            {plan.slice(0, EDITABLE).map((p) => {
              const folder = p.source.endsWith('/');
              const changed = renames[p.source] !== undefined && p.target !== p.original;
              const Icon = folder ? Folder : File;
              return (
                <li key={p.source}>
                  <div className="flex items-center gap-1.5">
                    <Icon size={12} className="shrink-0 text-faint" />
                    <span className="w-2/5 shrink-0 truncate font-mono text-[11px] text-dim" title={p.source}>
                      {p.original}
                      {folder && '/'}
                    </span>
                    <ArrowRight size={11} className="shrink-0 text-faint" />
                    <Input
                      mono
                      aria-label={`${p.original} 发布后的名字`}
                      className={cx(p.problem ? 'border-danger' : changed && 'border-accent/60')}
                      value={renames[p.source] ?? p.original}
                      disabled={job !== null}
                      onChange={(e) => rename(p.source, e.target.value)}
                    />
                    <IconButton label="恢复原名" className={cx('size-7 shrink-0', !changed && !p.problem && 'invisible')} onClick={() => rename(p.source, null)}>
                      <Undo2 size={12} />
                    </IconButton>
                  </div>
                  {p.problem && <p className="mt-0.5 pl-[calc(40%+2.25rem)] text-[11px] text-danger">{p.problem}</p>}
                </li>
              );
            })}
            {plan.length > EDITABLE && <li className="px-1.5 py-1 text-[11px] text-faint">还有 {(plan.length - EDITABLE).toLocaleString()} 个按原路径发布</li>}
          </ul>
        </section>
        {running && (
          <div className="h-1 overflow-hidden rounded-full bg-raised">
            <div className="h-full bg-accent transition-[width]" style={{ width: `${(job.done / Math.max(job.total, 1)) * 100}%` }} />
          </div>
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
