import { Check, Copy, Download, Link2, Loader2, Plus, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { LINK_EXPIRY_MAX, LINK_EXPIRY_OPTIONS } from '../../shared/delivery';
import { splitKey } from '../../shared/filters';
import { TAG_SCHEMA, tagSpec, validateTagValue } from '../../shared/tag-schema';
import type { ObjectItem, Tags } from '../../shared/types';
import { api, waitForJob } from './api';
import { copyText, cx, formatSize, formatTime, modalityOf, previewKind } from './lib';
import { Button, IconButton, Input, Label, Segmented, TagChip } from './ui';

const TEXT_PREVIEW_BYTES = 64 * 1024;

/** 原文件的签名下载链接：给外部的人直接下载这一个文件，不用先发布交付 */
function ShareLink({ bucket, objectKey }: { bucket: string; objectKey: string }) {
  const [expires, setExpires] = useState<number>(LINK_EXPIRY_MAX);
  const [link, setLink] = useState<{ url: string; until: string; copied: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    setLink(null);
    setError('');
  }, [objectKey, expires]);

  const make = async () => {
    setBusy(true);
    setError('');
    try {
      const url = new URL(await api.fileLink(bucket, objectKey, expires), window.location.origin).toString();
      setLink({ url, until: formatTime(new Date(Date.now() + expires * 1000).toISOString()), copied: await copyText(url) });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section>
      <Label>下载链接</Label>
      <div className="flex items-center gap-2">
        <Segmented<string>
          label="链接有效期"
          value={String(expires)}
          onChange={(v) => setExpires(Number(v))}
          options={LINK_EXPIRY_OPTIONS.map((o) => ({ value: String(o.seconds), label: o.label }))}
        />
        <Button size="sm" className="ml-auto" disabled={busy} onClick={() => void make()}>
          {busy ? <Loader2 size={12} className="animate-spin" /> : <Link2 size={12} />}
          复制链接
        </Button>
      </div>
      {link && (
        <div className="mt-2 flex items-center gap-1.5 rounded-lg border border-line bg-bg py-1 pr-1 pl-2.5">
          <code className="min-w-0 flex-1 truncate font-mono text-[11px] text-dim" title={link.url}>
            {link.url}
          </code>
          <IconButton label="复制链接" className="-my-1" onClick={() => void copyText(link.url).then((ok) => ok && setLink({ ...link, copied: true }))}>
            {link.copied ? <Check size={13} className="text-accent" /> : <Copy size={13} />}
          </IconButton>
        </div>
      )}
      {link && <p className="mt-1 text-[11px] text-faint">有效至 {link.until}</p>}
      {error && <p className="mt-1 text-xs text-danger">{error}</p>}
    </section>
  );
}

const QC_VERDICTS = tagSpec('qc')!.values;
const QC_REASONS = tagSpec('qc_reason')!.values;

/** 质检：点一下就写成约定好的 qc / qc_reason / qc_by 标签，脚本和 AI 读到的是同一套取值 */
function Qc({ tags, busy, onApply }: { tags: Tags | undefined; busy: boolean; onApply: (set: Tags, remove: string[]) => void }) {
  const verdict = tags?.qc ?? '';
  return (
    <section>
      <Label>质检</Label>
      <fieldset disabled={busy || !tags} className="space-y-2">
        <Segmented<string>
          label="质检结论"
          value={verdict}
          onChange={(v) => onApply({ qc: v, qc_by: 'human' }, v === 'pass' ? ['qc_reason'] : [])}
          options={QC_VERDICTS}
        />
        {(verdict === 'fail' || verdict === 'review') && (
          <div className="flex flex-wrap gap-1">
            {QC_REASONS.map((r) => {
              const on = tags?.qc_reason === r.value;
              return (
                <button
                  key={r.value}
                  type="button"
                  aria-pressed={on}
                  title={r.value}
                  onClick={() => onApply({ qc_reason: r.value }, [])}
                  className={cx(
                    'h-6 rounded-full border px-2 text-[11px] transition-colors',
                    on ? 'border-accent/60 bg-accent-soft text-fg' : 'border-line text-dim hover:border-faint hover:text-fg',
                  )}
                >
                  {r.label}
                </button>
              );
            })}
          </div>
        )}
      </fieldset>
    </section>
  );
}

function Preview({ bucket, item }: { bucket: string; item: ObjectItem }) {
  const kind = previewKind(item.key);
  const url = api.rawUrl(bucket, item.key);
  const [text, setText] = useState<string | null>(null);

  useEffect(() => {
    if (kind !== 'text') return;
    setText(null);
    const controller = new AbortController();
    fetch(url, { headers: { Range: `bytes=0-${TEXT_PREVIEW_BYTES - 1}` }, signal: controller.signal })
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error(`预览失败（${r.status}）`))))
      .then(setText)
      .catch((err: Error) => {
        if (err.name !== 'AbortError') setText(err.message);
      });
    return () => controller.abort();
  }, [kind, url]);

  if (kind === 'image') return <img src={url} alt="" className="max-h-64 w-full rounded-lg border border-line bg-bg object-contain" />;
  if (kind === 'video') return <video key={url} src={url} controls preload="metadata" className="max-h-64 w-full rounded-lg border border-line bg-black" />;
  if (kind === 'text') {
    return (
      <pre className="max-h-64 overflow-auto rounded-lg border border-line bg-bg p-3 font-mono text-[11px] leading-relaxed whitespace-pre-wrap text-dim">
        {text ?? '加载中…'}
        {text !== null && item.size > TEXT_PREVIEW_BYTES && '\n…'}
      </pre>
    );
  }
  const modality = modalityOf(item.key);
  return (
    <div className="flex h-28 items-center justify-center rounded-lg border border-dashed border-line">
      <modality.icon size={28} style={{ color: modality.color }} />
    </div>
  );
}

export function DetailPanel({
  bucket,
  item,
  tags,
  onClose,
  onTagsChanged,
}: {
  bucket: string;
  item: ObjectItem;
  tags: Tags | undefined;
  onClose: () => void;
  onTagsChanged: () => void;
}) {
  const { name } = splitKey(item.key);
  const [k, setK] = useState('');
  const [v, setV] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setError('');
    setCopied(false);
  }, [item.key]);

  const apply = async (set: Tags, remove: string[]) => {
    setBusy(true);
    setError('');
    try {
      const job = await waitForJob(await api.applyTags(bucket, { keys: [item.key], set, remove, replace: false }));
      if (job.failed > 0) throw new Error(job.errors[0]?.message ?? '保存失败');
      onTagsChanged();
      setK('');
      setV('');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const add = (e: FormEvent) => {
    e.preventDefault();
    const problem = validateTagValue(k.trim(), v.trim());
    if (problem) setError(problem);
    else void apply({ [k.trim()]: v.trim() }, []);
  };

  return (
    <aside className="flex w-[340px] shrink-0 animate-slide flex-col border-l border-line bg-panel">
      <header className="flex items-center gap-2 border-b border-line px-4 py-2.5">
        <span className="min-w-0 flex-1 truncate font-mono text-xs font-medium" title={name}>
          {name}
        </span>
        <a
          href={api.rawUrl(bucket, item.key, true)}
          aria-label="下载"
          title="下载"
          className="inline-flex size-7 items-center justify-center rounded-md text-dim hover:bg-hover hover:text-fg"
        >
          <Download size={14} />
        </a>
        <IconButton label="关闭" onClick={onClose}>
          <X size={15} />
        </IconButton>
      </header>
      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-4">
        <Preview bucket={bucket} item={item} />

        <section>
          <Label>对象</Label>
          <div className="flex items-start gap-1.5 rounded-lg border border-line bg-bg p-2.5">
            <code className="min-w-0 flex-1 font-mono text-[11px] leading-relaxed break-all text-dim">{item.key}</code>
            <IconButton
              label="复制 key"
              className="-m-1"
              onClick={() => {
                void copyText(item.key).then(setCopied);
              }}
            >
              {copied ? <Check size={13} className="text-accent" /> : <Copy size={13} />}
            </IconButton>
          </div>
          <dl className="mt-3 grid grid-cols-[72px_1fr] gap-y-1.5 text-xs">
            <dt className="text-faint">大小</dt>
            <dd className="font-mono">{formatSize(item.size)}</dd>
            <dt className="text-faint">修改时间</dt>
            <dd className="font-mono">{formatTime(item.lastModified)}</dd>
            <dt className="text-faint">存储类型</dt>
            <dd className="font-mono">{item.storageClass ?? '—'}</dd>
          </dl>
        </section>

        <Qc tags={tags} busy={busy} onApply={(set, remove) => void apply(set, remove)} />

        <ShareLink bucket={bucket} objectKey={item.key} />

        <section>
          <Label>标签</Label>
          <div className="flex min-h-5 flex-wrap gap-1.5">
            {!tags ? (
              <span className="skeleton h-5 w-28 rounded" />
            ) : (
              Object.entries(tags).map(([tk, tv]) => (
                <TagChip key={tk} k={tk} v={tv} onRemove={busy ? undefined : () => void apply({}, [tk])} />
              ))
            )}
          </div>
          <form onSubmit={add} className="mt-2.5 flex items-center gap-1.5">
            <Input mono list="oes-tag-keys" aria-label="标签键" placeholder="键" value={k} onChange={(e) => setK(e.target.value)} />
            <Input mono aria-label="标签值" placeholder="值" value={v} onChange={(e) => setV(e.target.value)} />
            <Button type="submit" size="md" disabled={busy || !k.trim() || !v.trim()} aria-label="添加标签" className="px-2">
              {busy ? <Loader2 size={14} className="animate-spin" /> : <Plus size={14} />}
            </Button>
          </form>
          <datalist id="oes-tag-keys">
            {TAG_SCHEMA.map((p) => (
              <option key={p.key} value={p.key} label={p.label} />
            ))}
          </datalist>
          {error && <p className="mt-2 text-xs text-danger">{error}</p>}
        </section>
      </div>
    </aside>
  );
}
