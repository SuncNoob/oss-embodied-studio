import { useVirtualizer } from '@tanstack/react-virtual';
import { Folder } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { splitKey } from '../../shared/filters';
import type { ObjectItem, Tags } from '../../shared/types';
import { cx, formatSize, formatTime, modalityOf } from './lib';
import { Checkbox, TagChip } from './ui';

const GRID = 'grid grid-cols-[36px_minmax(260px,1fr)_minmax(160px,340px)_92px_140px] items-center gap-x-3 px-4';
const ROW_HEIGHT = 38;

export function ObjectTable({
  prefix,
  folders,
  rows,
  tags,
  selection,
  activeKey,
  onToggle,
  onToggleAll,
  onOpenFolder,
  onOpen,
  onReachEnd,
  activeTags,
  onTagClick,
}: {
  prefix: string;
  folders: string[];
  rows: ObjectItem[];
  tags: Record<string, Tags>;
  selection: Set<string>;
  activeKey: string | null;
  onToggle: (index: number, shift: boolean) => void;
  onToggleAll: () => void;
  onOpenFolder: (prefix: string) => void;
  onOpen: (key: string) => void;
  onReachEnd: () => void;
  /** 当前标签条件，命中的标签高亮 */
  activeTags: Record<string, string[]>;
  /** 点标签切换对应的筛选条件 */
  onTagClick: (key: string, value: string) => void;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const count = folders.length + rows.length;
  const virtualizer = useVirtualizer({
    count,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 14,
  });
  const items = virtualizer.getVirtualItems();
  const lastIndex = items.at(-1)?.index ?? -1;

  useEffect(() => {
    if (count > 0 && lastIndex >= count - 20) onReachEnd();
  }, [lastIndex, count, onReachEnd]);

  // 文件夹和文件一起参与全选；selection 里文件夹以 / 结尾
  const selectedVisible =
    folders.reduce((n, f) => n + (selection.has(f) ? 1 : 0), 0) + rows.reduce((n, r) => n + (selection.has(r.key) ? 1 : 0), 0);

  return (
    <div ref={scrollRef} className="min-h-0 flex-1 overflow-auto">
      <div className="min-w-[760px]">
        <div className={cx(GRID, 'sticky top-0 z-10 h-9 border-b border-line bg-panel/95 text-[11px] font-medium tracking-wide text-faint uppercase backdrop-blur')}>
          <Checkbox
            label="全选"
            checked={count > 0 && selectedVisible === count}
            indeterminate={selectedVisible > 0 && selectedVisible < count}
            onChange={onToggleAll}
          />
          <span>名称</span>
          <span>标签</span>
          <span className="text-right">大小</span>
          <span>修改时间</span>
        </div>
        <div className="relative" style={{ height: virtualizer.getTotalSize() }}>
          {items.map((v) => {
            const style = { height: ROW_HEIGHT, transform: `translateY(${v.start}px)` };
            if (v.index < folders.length) {
              const folder = folders[v.index]!;
              const name = folder.slice(prefix.length);
              const picked = selection.has(folder);
              return (
                <div
                  key={folder}
                  style={style}
                  onClick={() => onOpenFolder(folder)}
                  className={cx(
                    GRID,
                    'absolute inset-x-0 top-0 cursor-pointer border-b border-line/50',
                    picked ? 'bg-accent-soft' : 'hover:bg-hover',
                  )}
                >
                  <Checkbox label={`选择 ${name}`} checked={picked} onChange={(_c, e) => onToggle(v.index, e.shiftKey)} />
                  <button type="button" className="flex min-w-0 items-center gap-2.5 text-left">
                    <Folder size={15} className="shrink-0 fill-accent/15 text-accent" />
                    <span className="truncate font-mono text-xs">{name}</span>
                  </button>
                </div>
              );
            }
            const row = rows[v.index - folders.length]!;
            const selected = selection.has(row.key);
            const relative = splitKey(row.key.slice(prefix.length));
            const modality = modalityOf(relative.name);
            const rowTags = tags[row.key];
            // 命中当前标签条件的排在前面，保证能看到
            const entries = rowTags ? Object.entries(rowTags).sort(([a], [b]) => Number(b in activeTags) - Number(a in activeTags)) : [];
            return (
              <div
                key={row.key}
                style={style}
                onClick={() => onOpen(row.key)}
                className={cx(
                  GRID,
                  'absolute inset-x-0 top-0 cursor-default border-b border-line/50 transition-colors',
                  selected ? 'bg-accent-soft' : row.key === activeKey ? 'bg-hover' : 'hover:bg-hover/60',
                )}
              >
                <Checkbox label={`选择 ${relative.name}`} checked={selected} onChange={(_c, e) => onToggle(v.index, e.shiftKey)} />
                <span className="flex min-w-0 items-center gap-2.5" title={row.key}>
                  <modality.icon size={15} className="shrink-0" style={{ color: modality.color }} />
                  <span className="truncate font-mono text-xs">
                    {relative.dir && <span className="text-faint">{relative.dir}/</span>}
                    {relative.name}
                  </span>
                </span>
                <span className="flex min-w-0 items-center gap-1 overflow-hidden">
                  {!rowTags ? (
                    <span className="skeleton h-3.5 w-20 rounded" />
                  ) : entries.length === 0 ? (
                    <span className="text-faint">—</span>
                  ) : (
                    <>
                      {entries.slice(0, 2).map(([k, val]) => (
                        <button
                          key={k}
                          type="button"
                          title={`按 ${k}=${val} 筛选`}
                          className={cx('min-w-0 rounded-md', activeTags[k]?.includes(val) && 'ring-1 ring-accent')}
                          onClick={(e) => {
                            e.stopPropagation();
                            onTagClick(k, val);
                          }}
                        >
                          <TagChip k={k} v={val} />
                        </button>
                      ))}
                      {entries.length > 2 && <span className="shrink-0 text-[11px] text-faint">+{entries.length - 2}</span>}
                    </>
                  )}
                </span>
                <span className="text-right font-mono text-xs text-dim">{formatSize(row.size)}</span>
                <span className="font-mono text-xs text-dim">{formatTime(row.lastModified)}</span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
