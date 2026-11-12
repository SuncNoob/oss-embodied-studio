import { CalendarRange, FileSearch, FolderSearch, Tags as TagsIcon, X } from 'lucide-react';
import type { ClipboardEvent } from 'react';
import { compileFilter, parsePatterns } from '../../shared/filters';
import { EMPTY_TAG_QUERY, MISSING, isTagQueryActive } from '../../shared/tag-filter';
import type { TagQuery } from '../../shared/tag-filter';
import type { ListFilter, MatchMode } from '../../shared/types';
import { MODALITIES, cx, isoToLocal, localToIso } from './lib';
import { Button, Input, Segmented } from './ui';

export type TimePreset = 'all' | 'today' | '7d' | '30d' | 'custom';

export interface FilterState {
  path: string;
  name: string;
  mode: MatchMode;
  modalities: string[];
  time: TimePreset;
  from: string;
  to: string;
  /** 标签条件在浏览器里筛（列举接口不返回标签） */
  tags: TagQuery;
}

export const EMPTY_FILTER: FilterState = {
  path: '',
  name: '',
  mode: 'glob',
  modalities: [],
  time: 'all',
  from: '',
  to: '',
  tags: EMPTY_TAG_QUERY,
};

/** 服务端执行的部分：路径、文件名、类型、时间。正则非法时返回 error */
export function toListFilter(f: FilterState): { filter: ListFilter; error: string | null } {
  let from: string | undefined;
  let to: string | undefined;
  if (f.time === 'custom') {
    from = localToIso(f.from);
    to = localToIso(f.to);
  } else if (f.time !== 'all') {
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    if (f.time === '7d') start.setDate(start.getDate() - 6);
    if (f.time === '30d') start.setDate(start.getDate() - 29);
    from = start.toISOString();
  }
  const filter: ListFilter = {
    pathPatterns: parsePatterns(f.path, f.mode),
    namePatterns: parsePatterns(f.name, f.mode),
    mode: f.mode,
    exts: MODALITIES.filter((m) => f.modalities.includes(m.id)).flatMap((m) => m.exts),
    from,
    to,
  };
  try {
    compileFilter(filter);
    return { filter, error: null };
  } catch (err) {
    return { filter, error: `正则表达式无效：${(err as Error).message}` };
  }
}

const PLACEHOLDER: Record<MatchMode, { path: string; name: string }> = {
  contains: { path: '路径包含，逗号分隔多个', name: '文件名包含，逗号分隔多个' },
  glob: { path: 'teleop/**, !**/tmp', name: '*.mp4, episode_0*, !*_bad*' },
  regex: { path: '^teleop/2026-11-0[3-5]$', name: '^episode_\\d{6}\\.(mp4|hdf5)$' },
};

export function FilterBar({
  value,
  onChange,
  error,
  tagPanel,
  onToggleTagPanel,
}: {
  value: FilterState;
  onChange: (next: FilterState) => void;
  error: string | null;
  tagPanel: boolean;
  onToggleTagPanel: () => void;
}) {
  const set = (patch: Partial<FilterState>) => onChange({ ...value, ...patch });
  const dirty = JSON.stringify(value) !== JSON.stringify({ ...EMPTY_FILTER, mode: value.mode });

  // 粘贴多行清单（比如一列文件名）时自动转成逗号分隔
  const pasteList = (field: 'path' | 'name') => (e: ClipboardEvent<HTMLInputElement>) => {
    const text = e.clipboardData.getData('text');
    if (value.mode === 'regex' || !text.includes('\n')) return;
    e.preventDefault();
    const merged = [value[field], ...text.split('\n')].map((s) => s.trim()).filter(Boolean);
    set({ [field]: merged.join(', ') });
  };

  return (
    <div className="space-y-2 border-b border-line px-4 py-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-52 flex-1">
          <FolderSearch size={14} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-faint" />
          <Input
            mono
            aria-label="按文件夹路径筛选"
            className="pl-8"
            placeholder={PLACEHOLDER[value.mode].path}
            value={value.path}
            onChange={(e) => set({ path: e.target.value })}
            onPaste={pasteList('path')}
          />
        </div>
        <div className="relative min-w-52 flex-1">
          <FileSearch size={14} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-faint" />
          <Input
            mono
            aria-label="按文件名筛选"
            className="pl-8"
            placeholder={PLACEHOLDER[value.mode].name}
            value={value.name}
            onChange={(e) => set({ name: e.target.value })}
            onPaste={pasteList('name')}
          />
        </div>
        <Segmented<MatchMode>
          label="匹配方式"
          value={value.mode}
          onChange={(mode) => set({ mode })}
          options={[
            { value: 'contains', label: '包含' },
            { value: 'glob', label: '通配符', title: '* 任意字符，** 跨目录，? 单个字符，! 开头表示排除' },
            { value: 'regex', label: '正则' },
          ]}
        />
        <button
          type="button"
          aria-pressed={tagPanel}
          onClick={onToggleTagPanel}
          className={cx(
            'inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border px-3 text-[13px] transition-colors',
            tagPanel ? 'border-accent/60 bg-accent-soft text-fg' : 'border-line text-dim hover:bg-hover hover:text-fg',
          )}
        >
          <TagsIcon size={14} />
          标签
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div className="flex items-center gap-1.5">
          <CalendarRange size={14} className="text-faint" />
          <Segmented<TimePreset>
            label="修改时间"
            value={value.time}
            onChange={(time) => {
              if (time === 'custom' && !value.from) {
                const start = new Date();
                start.setHours(0, 0, 0, 0);
                set({ time, from: isoToLocal(start) });
              } else set({ time });
            }}
            options={[
              { value: 'all', label: '全部时间' },
              { value: 'today', label: '今天' },
              { value: '7d', label: '7 天' },
              { value: '30d', label: '30 天' },
              { value: 'custom', label: '自定义' },
            ]}
          />
          {value.time === 'custom' && (
            <>
              <Input
                type="datetime-local"
                aria-label="开始时间"
                className="w-44"
                value={value.from}
                onChange={(e) => set({ from: e.target.value })}
              />
              <span className="text-faint">–</span>
              <Input
                type="datetime-local"
                aria-label="结束时间"
                className="w-44"
                value={value.to}
                onChange={(e) => set({ to: e.target.value })}
              />
            </>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1" role="group" aria-label="文件类型">
          {MODALITIES.map((m) => {
            const on = value.modalities.includes(m.id);
            return (
              <button
                key={m.id}
                type="button"
                aria-pressed={on}
                title={m.exts.map((e) => `.${e}`).join(' ')}
                onClick={() => set({ modalities: on ? value.modalities.filter((x) => x !== m.id) : [...value.modalities, m.id] })}
                className={cx(
                  'inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-xs transition-colors',
                  on ? 'border-accent/60 bg-accent-soft text-fg' : 'border-line text-dim hover:bg-hover hover:text-fg',
                )}
              >
                <m.icon size={12} style={{ color: m.color }} />
                {m.label}
              </button>
            );
          })}
        </div>

        {isTagQueryActive(value.tags) && <ActiveTags query={value.tags} onChange={(tags) => set({ tags })} />}

        {dirty && (
          <Button size="sm" variant="ghost" onClick={() => onChange({ ...EMPTY_FILTER, mode: value.mode })}>
            <X size={13} />
            清空筛选
          </Button>
        )}
        {error && <span className="text-xs text-danger">{error}</span>}
      </div>
    </div>
  );
}

export const tagValueLabel = (v: string) => (v === MISSING ? '（无）' : v);

/** 当前生效的标签条件，每个键一枚，点 × 去掉 */
function ActiveTags({ query, onChange }: { query: TagQuery; onChange: (next: TagQuery) => void }) {
  const chip = 'inline-flex h-7 max-w-72 items-center gap-1 rounded-full border border-accent/60 bg-accent-soft pr-1 pl-2.5 font-mono text-xs';
  const remove = (label: string, onClick: () => void) => (
    <button type="button" aria-label={`去掉 ${label}`} onClick={onClick} className="rounded-full p-0.5 text-faint hover:text-fg">
      <X size={12} />
    </button>
  );
  return (
    <div className="flex flex-wrap items-center gap-1" role="group" aria-label="标签条件">
      {query.untagged && (
        <span className={chip}>
          未标注
          {remove('未标注', () => onChange({ ...query, untagged: false }))}
        </span>
      )}
      {Object.entries(query.filter).map(([key, values]) => {
        const text = `${key} = ${values.map(tagValueLabel).join(' | ')}`;
        return (
          <span key={key} className={chip} title={text}>
            <span className="truncate">
              <span className="text-accent">{key}</span>
              <span className="text-faint"> = </span>
              {values.map(tagValueLabel).join(' | ')}
            </span>
            {remove(key, () => {
              const filter = { ...query.filter };
              delete filter[key];
              onChange({ ...query, filter });
            })}
          </span>
        );
      })}
    </div>
  );
}
