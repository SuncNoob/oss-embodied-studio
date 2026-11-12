import { AlertTriangle, ChevronDown, Loader2, Search, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { MISSING, toggleTagValue } from '../../shared/tag-filter';
import type { Facet, Facets, TagQuery } from '../../shared/tag-filter';
import { tagValueLabel } from './FilterBar';
import { cx } from './lib';
import { Button, IconButton } from './ui';

const VISIBLE_VALUES = 8;

export interface TagLoadState {
  /** 已读到标签的文件数 / 已加载的文件数 */
  loaded: number;
  total: number;
  failed: number;
  error: string;
  /** 列表还有没加载的部分 */
  hasMore: boolean;
  loadingMore: boolean;
}

function ValueRow({
  label,
  count,
  scope,
  on,
  muted,
  onClick,
}: {
  label: string;
  count: number;
  scope: number;
  on: boolean;
  muted?: boolean;
  onClick: () => void;
}) {
  const pct = scope > 0 ? (count / scope) * 100 : 0;
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={on}
      onClick={onClick}
      title={`${label} · ${count.toLocaleString()} 个文件`}
      className={cx(
        'group relative flex h-7 w-full items-center gap-2 overflow-hidden rounded-md px-2 text-left text-xs transition-colors',
        on ? 'bg-accent-soft text-fg ring-1 ring-accent/60 ring-inset' : 'text-dim hover:bg-hover hover:text-fg',
      )}
    >
      <span
        aria-hidden
        className={cx('absolute inset-y-1 left-0 rounded-r-sm transition-[width]', on ? 'bg-accent/30' : 'bg-line/70 group-hover:bg-line')}
        style={{ width: `${pct}%` }}
      />
      <span className={cx('relative min-w-0 flex-1 truncate font-mono', muted && 'text-faint italic')}>{label}</span>
      <span className="relative shrink-0 font-mono text-[11px] tabular-nums text-faint">{count.toLocaleString()}</span>
    </button>
  );
}

function FacetGroup({
  facet,
  query,
  search,
  onChange,
}: {
  facet: Facet;
  query: TagQuery;
  search: string;
  onChange: (next: TagQuery) => void;
}) {
  const [open, setOpen] = useState(true);
  const [all, setAll] = useState(false);
  const selected = query.filter[facet.key] ?? [];
  const keyHit = !search || facet.key.toLowerCase().includes(search);

  // 选中的值一直显示，即使当前已加载的文件里没有它
  const values = useMemo(() => {
    const list = [...facet.values];
    for (const v of selected) if (v !== MISSING && !list.some((x) => x.value === v)) list.push({ value: v, count: 0 });
    return keyHit ? list : list.filter((v) => v.value.toLowerCase().includes(search));
  }, [facet.values, selected, keyHit, search]);

  const shown = all || search ? values : values.slice(0, VISIBLE_VALUES);
  const present = facet.scope - facet.missing;
  const toggle = (value: string) => onChange(toggleTagValue(query, facet.key, value));

  return (
    <section className="border-b border-line/60 px-2 py-2">
      <div className="flex h-6 items-center gap-1 pl-1">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
          className="flex min-w-0 flex-1 items-center gap-1 text-left text-xs font-medium"
        >
          <ChevronDown size={12} className={cx('shrink-0 text-faint transition-transform', !open && '-rotate-90')} />
          <span className="truncate font-mono text-accent">{facet.key}</span>
          <span className="ml-auto shrink-0 pr-1 font-mono text-[11px] font-normal tabular-nums text-faint" title="有这个标签的文件 / 参与统计的文件">
            {present.toLocaleString()}/{facet.scope.toLocaleString()}
          </span>
        </button>
        {selected.length > 0 && (
          <IconButton label={`清除 ${facet.key} 条件`} className="size-6" onClick={() => onChange({ ...query, filter: omit(query.filter, facet.key) })}>
            <X size={12} />
          </IconButton>
        )}
      </div>
      {open && (
        <div className="mt-1 space-y-0.5">
          {shown.map((v) => (
            <ValueRow key={v.value} label={v.value} count={v.count} scope={facet.scope} on={selected.includes(v.value)} onClick={() => toggle(v.value)} />
          ))}
          {(facet.missing > 0 || selected.includes(MISSING)) && keyHit && (
            <ValueRow
              label={tagValueLabel(MISSING)}
              count={facet.missing}
              scope={facet.scope}
              muted
              on={selected.includes(MISSING)}
              onClick={() => toggle(MISSING)}
            />
          )}
          {!all && !search && values.length > VISIBLE_VALUES && (
            <button type="button" onClick={() => setAll(true)} className="h-6 w-full rounded-md px-2 text-left text-[11px] text-faint hover:text-fg">
              还有 {values.length - VISIBLE_VALUES} 个值
            </button>
          )}
        </div>
      )}
    </section>
  );
}

/** 当前范围里没人有这个键、也没选它时只剩一行"（无）"，不显示；搜索时只显示键名或某个值命中的 */
function isVisible(facet: Facet, query: TagQuery, term: string): boolean {
  const selected = query.filter[facet.key] ?? [];
  if (facet.scope === facet.missing && selected.length === 0) return false;
  if (!term || facet.key.toLowerCase().includes(term)) return true;
  return [...facet.values.map((v) => v.value), ...selected].some((v) => v.toLowerCase().includes(term));
}

function omit<T>(record: Record<string, T>, key: string): Record<string, T> {
  const next = { ...record };
  delete next[key];
  return next;
}

export function TagPanel({
  facets,
  query,
  onChange,
  load,
  onLoadAll,
  onRetry,
  onClose,
}: {
  facets: Facets;
  query: TagQuery;
  onChange: (next: TagQuery) => void;
  load: TagLoadState;
  onLoadAll: () => void;
  onRetry: () => void;
  onClose: () => void;
}) {
  const [search, setSearch] = useState('');
  const term = search.trim().toLowerCase();
  const reading = load.loaded + load.failed < load.total && !load.error;
  const visible = facets.facets.filter((f) => isVisible(f, query, term));

  return (
    <aside aria-label="标签" className="flex w-64 shrink-0 flex-col border-r border-line bg-panel">
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-line pr-2 pl-3">
        <div className="relative min-w-0 flex-1">
          <Search size={13} className="pointer-events-none absolute top-1/2 left-2 -translate-y-1/2 text-faint" />
          <input
            aria-label="搜索标签"
            placeholder="搜索标签"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="h-7 w-full rounded-md border border-line bg-bg pr-2 pl-7 font-mono text-xs placeholder:font-sans placeholder:text-faint focus:border-accent focus:outline-none"
          />
        </div>
        <IconButton label="收起标签面板" onClick={onClose}>
          <X size={14} />
        </IconButton>
      </div>

      {/* 统计范围：标签要逐个读取，只统计已读到的文件 */}
      <div className="space-y-1.5 border-b border-line px-3 py-2 text-[11px] text-faint">
        <div className="flex items-center gap-1.5">
          {reading && <Loader2 size={11} className="animate-spin" />}
          <span>
            已统计 <span className="font-mono tabular-nums text-dim">{load.loaded.toLocaleString()}</span> /{' '}
            <span className="font-mono tabular-nums">{load.total.toLocaleString()}</span> 个文件
          </span>
        </div>
        {reading && (
          <div className="h-0.5 overflow-hidden rounded-full bg-raised">
            <div className="h-full bg-accent transition-[width]" style={{ width: `${(load.loaded / Math.max(load.total, 1)) * 100}%` }} />
          </div>
        )}
        {(load.failed > 0 || load.error) && (
          <div className="flex items-center gap-1.5 text-warn">
            <AlertTriangle size={11} />
            <span className="min-w-0 flex-1 truncate" title={load.error}>
              {load.error ? '标签读取中断' : `${load.failed.toLocaleString()} 个读取失败`}
            </span>
            <button type="button" className="shrink-0 underline-offset-2 hover:underline" onClick={onRetry}>
              重试
            </button>
          </div>
        )}
        {load.hasMore && (
          <div className="flex items-center justify-between gap-2">
            <span>还有文件没加载</span>
            <Button size="sm" variant="ghost" className="-mr-2 h-6" disabled={load.loadingMore} onClick={onLoadAll}>
              {load.loadingMore && <Loader2 size={11} className="animate-spin" />}
              加载全部
            </Button>
          </div>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {(facets.untagged > 0 || query.untagged) && !term && (
          <div className="border-b border-line/60 p-2">
            <ValueRow
              label="未标注"
              count={facets.untagged}
              scope={facets.matched}
              on={query.untagged}
              onClick={() => onChange({ ...query, untagged: !query.untagged })}
            />
          </div>
        )}
        {visible.map((f) => (
          <FacetGroup key={f.key} facet={f} query={query} search={term} onChange={onChange} />
        ))}
        {visible.length === 0 && !reading && (
          <p className="px-3 py-6 text-center text-xs text-faint">{term ? '没有匹配的标签' : '没有标签'}</p>
        )}
      </div>
    </aside>
  );
}
