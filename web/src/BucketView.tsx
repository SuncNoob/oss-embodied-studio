import { ChevronRight, ClipboardList, FolderTree, HardDriveDownload, Loader2, PackageCheck, RefreshCw, Send, Tags as TagsIcon, UploadCloud, Wand2, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { BucketInfo, ObjectItem, PullKeyItem, Tags } from '../../shared/types';
import { api } from './api';
import { AssemblyPanel } from './AssemblyPanel';
import { DeliveriesDialog, PublishDialog } from './Delivery';
import { DetailPanel } from './DetailPanel';
import { LocalPullDialog } from './LocalPullDialog';
import { buildFacets, isTagQueryActive, matchTags, toggleTagValue } from '../../shared/tag-filter';
import { TAG_SCHEMA } from '../../shared/tag-schema';
import { EMPTY_FILTER, FilterBar, toListFilter } from './FilterBar';
import type { FilterState } from './FilterBar';
import { cx, formatSize } from './lib';
import { ObjectTable } from './ObjectTable';
import { RenameDrawer } from './RenameDrawer';
import { TagDialog } from './TagDialog';
import { TagPanel } from './TagPanel';
import { Button, IconButton } from './ui';
import { collectDropped } from './upload';
import type { UploadItem } from './upload';
import { UploadDialog } from './UploadDialog';

interface Listing {
  rows: ObjectItem[];
  folders: string[];
  nextToken: string | null;
  scanned: number;
}

const EMPTY: Listing = { rows: [], folders: [], nextToken: null, scanned: 0 };
const PAGE = 500;
const LOAD_ALL_CAP = 50_000;
const TAG_CHUNK = 200;
const TAG_ORDER = TAG_SCHEMA.map((p) => p.key);
const PANEL_KEY = 'oes-tag-panel';

function readPanelPref(): boolean {
  try {
    return localStorage.getItem(PANEL_KEY) === '1';
  } catch {
    return false;
  }
}

function useDebounced<T>(value: T, ms: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return debounced;
}

export function BucketView({ bucket, epoch, active }: { bucket: BucketInfo; epoch: number; active: boolean }) {
  const [prefix, setPrefix] = useState('');
  const [recursive, setRecursive] = useState(false);
  const [filter, setFilter] = useState<FilterState>(EMPTY_FILTER);
  const [listing, setListing] = useState<Listing>(EMPTY);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');
  const [tags, setTags] = useState<Record<string, Tags>>({});
  const [tagError, setTagError] = useState('');
  /** 重试后仍读不到标签的文件，不再自动请求，等用户点重试 */
  const [tagFailed, setTagFailed] = useState<Set<string>>(new Set());
  const [tagRetry, setTagRetry] = useState(0);
  const [tagPanel, setTagPanel] = useState(readPanelPref);
  const [selection, setSelection] = useState<Set<string>>(new Set());
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [dialog, setDialog] = useState<'tag' | 'rename' | 'upload' | 'publish' | 'deliveries' | 'assembly' | 'localPull' | null>(null);
  /** 选中文件下载时带上具体 key；工具栏「下载到本机」按前缀下载时为 null */
  const [pullItems, setPullItems] = useState<PullKeyItem[] | null>(null);
  const [dropped, setDropped] = useState<UploadItem[]>([]);
  const [dragging, setDragging] = useState(false);
  const [tick, setTick] = useState(0);

  // 标签和"未标注"在浏览器里筛，其余条件交给服务端，所以只对服务端部分做防抖
  const { path, name, mode, modalities, time, from, to } = filter;
  const serverPart = useMemo(
    () => ({ ...EMPTY_FILTER, path, name, mode, modalities, time, from, to }),
    [path, name, mode, modalities, time, from, to],
  );
  const applied = useDebounced(serverPart, 350);
  const { filter: listFilter, error: filterError } = useMemo(() => toListFilter(applied), [applied]);
  const query = useMemo(() => ({ prefix, recursive, filter: listFilter }), [prefix, recursive, listFilter]);

  const generation = useRef(0);
  const latest = useRef({ listing, query, busy: false });
  latest.current.listing = listing;
  latest.current.query = query;

  useEffect(() => {
    if (filterError) return;
    const id = ++generation.current;
    latest.current.busy = false;
    setListing(EMPTY);
    setSelection(new Set());
    setError('');
    setLoading(true);
    api
      .list(bucket.name, { ...query, limit: PAGE })
      .then((res) => {
        if (generation.current !== id) return;
        setListing({ rows: res.objects, folders: res.folders, nextToken: res.nextToken, scanned: res.scanned });
      })
      .catch((err: Error) => {
        if (generation.current === id) setError(err.message);
      })
      .finally(() => {
        if (generation.current === id) setLoading(false);
      });
  }, [bucket.name, query, filterError, epoch, tick]);

  const loadMore = useCallback(
    async (all = false) => {
      const state = latest.current;
      if (state.busy || !state.listing.nextToken) return;
      const id = generation.current;
      state.busy = true;
      setLoadingMore(true);
      try {
        do {
          const current = latest.current.listing;
          const res = await api.list(bucket.name, { ...state.query, token: current.nextToken!, limit: all ? 5000 : PAGE });
          if (generation.current !== id) return;
          const next: Listing = {
            rows: [...current.rows, ...res.objects],
            folders: [...current.folders, ...res.folders],
            nextToken: res.nextToken,
            scanned: current.scanned + res.scanned,
          };
          latest.current.listing = next;
          setListing(next);
        } while (all && latest.current.listing.nextToken && latest.current.listing.rows.length < LOAD_ALL_CAP);
      } catch (err) {
        if (generation.current === id) setError((err as Error).message);
      } finally {
        if (generation.current === id) {
          state.busy = false;
          setLoadingMore(false);
        }
      }
    },
    [bucket.name],
  );

  // 标签请求的代次：刷新后丢弃旧请求的结果
  const tagGen = useRef(0);
  const tagBusy = useRef(false);
  const tagAttempts = useRef(0);
  const resetTags = useCallback(() => {
    tagGen.current++;
    tagBusy.current = false;
    tagAttempts.current = 0;
    setTagFailed(new Set());
    setTagError('');
  }, []);

  const refresh = useCallback(() => {
    resetTags();
    setTags({});
    setTick((n) => n + 1);
  }, [resetTags]);

  useEffect(() => {
    window.addEventListener('oes:refresh', refresh);
    return () => window.removeEventListener('oes:refresh', refresh);
  }, [refresh]);

  // 列表不带标签，按块补齐已加载文件的标签。整批请求失败时退避重试 3 次，单个文件失败记下来不再重复请求
  useEffect(() => {
    if (tagBusy.current || tagError) return;
    const missing: string[] = [];
    for (const row of listing.rows) {
      if (!(row.key in tags) && !tagFailed.has(row.key)) {
        missing.push(row.key);
        if (missing.length >= TAG_CHUNK) break;
      }
    }
    if (missing.length === 0) return;
    const gen = tagGen.current;
    tagBusy.current = true;
    api
      .queryTags(bucket.name, missing)
      .then((res) => {
        if (gen !== tagGen.current) return;
        tagBusy.current = false;
        tagAttempts.current = 0;
        setTags((t) => ({ ...t, ...res.tags }));
        if (res.failed.length > 0) setTagFailed((f) => new Set([...f, ...res.failed]));
      })
      .catch((err: Error) => {
        if (gen !== tagGen.current) return;
        tagBusy.current = false;
        if (++tagAttempts.current < 3) setTimeout(() => gen === tagGen.current && setTagRetry((n) => n + 1), 1000 * tagAttempts.current);
        else setTagError(err.message);
      });
  }, [bucket.name, listing.rows, tags, tagError, tagFailed, tagRetry]);

  const tagQuery = filter.tags;
  const tagActive = isTagQueryActive(tagQuery);
  const rows = useMemo(() => {
    if (!tagActive) return listing.rows;
    return listing.rows.filter((r) => {
      const t = tags[r.key];
      return t !== undefined && matchTags(t, tagQuery);
    });
  }, [listing.rows, tags, tagActive, tagQuery]);

  const tagLoaded = useMemo(() => listing.rows.reduce((n, r) => n + (r.key in tags ? 1 : 0), 0), [listing.rows, tags]);
  const facets = useMemo(
    () => (tagPanel ? buildFacets(listing.rows.flatMap((r) => (tags[r.key] ? [tags[r.key]!] : [])), tagQuery, TAG_ORDER) : null),
    [tagPanel, listing.rows, tags, tagQuery],
  );
  const setTagQuery = useCallback((next: typeof tagQuery) => setFilter((f) => ({ ...f, tags: next })), []);
  const toggleTagPanel = useCallback(() => {
    setTagPanel((open) => {
      try {
        localStorage.setItem(PANEL_KEY, open ? '0' : '1');
      } catch {
        // 无痕模式下存不了，只影响下次打开时的默认状态
      }
      return !open;
    });
  }, []);
  const onTagClick = useCallback(
    (k: string, v: string) => {
      setFilter((f) => ({ ...f, tags: toggleTagValue(f.tags, k, v) }));
    },
    [],
  );

  /** 表格里的顺序：先文件夹（以 / 结尾），再文件；勾选和 shift 连选都按这个顺序 */
  const entries = useMemo(() => [...listing.folders, ...rows.map((r) => r.key)], [listing.folders, rows]);
  const selected = useMemo(() => rows.filter((r) => selection.has(r.key)), [rows, selection]);
  const selectedFolders = useMemo(() => listing.folders.filter((f) => selection.has(f)), [listing.folders, selection]);
  const selectedSize = useMemo(() => selected.reduce((n, r) => n + r.size, 0), [selected]);
  const activeItem = useMemo(() => listing.rows.find((r) => r.key === activeKey) ?? null, [listing.rows, activeKey]);

  const anchor = useRef<number | null>(null);
  const toggle = useCallback(
    (index: number, shift: boolean) => {
      setSelection((prev) => {
        const next = new Set(prev);
        const key = entries[index]!;
        if (shift && anchor.current !== null) {
          const [a, b] = [Math.min(anchor.current, index), Math.max(anchor.current, index)];
          for (let i = a; i <= b; i++) next.add(entries[i]!);
        } else if (next.has(key)) next.delete(key);
        else next.add(key);
        return next;
      });
      anchor.current = index;
    },
    [entries],
  );
  const toggleAll = useCallback(() => {
    setSelection((prev) => (entries.length > 0 && entries.every((k) => prev.has(k)) ? new Set() : new Set(entries)));
  }, [entries]);

  const openFolder = useCallback((next: string) => {
    setPrefix(next);
    setActiveKey(null);
  }, []);
  const onReachEnd = useCallback(() => void loadMore(), [loadMore]);

  const forgetTags = useCallback((keys: string[]) => {
    setTags((t) => {
      const next = { ...t };
      for (const k of keys) delete next[k];
      return next;
    });
  }, []);

  const openUpload = (items: UploadItem[]) => {
    setDropped(items);
    setDialog('upload');
  };

  const crumbs = prefix.split('/').filter(Boolean);
  const tagsPending = tagActive && tagLoaded + tagFailed.size < listing.rows.length && !tagError;

  return (
    <div
      className="relative flex h-full"
      onDragOver={(e) => {
        if (dialog || !e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={(e) => {
        if (dialog || !e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        setDragging(false);
        void collectDropped(e.dataTransfer).then(openUpload);
      }}
    >
      {dragging && (
        <div className="pointer-events-none absolute inset-2 z-20 flex items-center justify-center rounded-2xl border-2 border-dashed border-accent bg-accent-soft backdrop-blur-sm">
          <span className="flex items-center gap-2 text-sm font-medium">
            <UploadCloud size={18} className="text-accent" />
            松开上传到 <code className="font-mono">{bucket.name}/{prefix}</code>
          </span>
        </div>
      )}
      {tagPanel && facets && (
        <TagPanel
          facets={facets}
          query={tagQuery}
          onChange={setTagQuery}
          load={{
            loaded: tagLoaded,
            total: listing.rows.length,
            failed: tagFailed.size,
            error: tagError,
            hasMore: Boolean(listing.nextToken),
            loadingMore,
          }}
          onLoadAll={() => void loadMore(true)}
          onRetry={resetTags}
          onClose={toggleTagPanel}
        />
      )}
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex items-center gap-2 border-b border-line px-4 py-2">
          <nav aria-label="路径" className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto font-mono text-xs">
            <button type="button" onClick={() => openFolder('')} className={cx('shrink-0 rounded px-1.5 py-1 hover:bg-hover', crumbs.length ? 'text-dim' : 'text-fg')}>
              {bucket.name}
            </button>
            {crumbs.map((part, i) => (
              <span key={i} className="flex shrink-0 items-center gap-0.5">
                <ChevronRight size={12} className="text-faint" />
                <button
                  type="button"
                  onClick={() => openFolder(`${crumbs.slice(0, i + 1).join('/')}/`)}
                  className={cx('rounded px-1.5 py-1 hover:bg-hover', i === crumbs.length - 1 ? 'text-fg' : 'text-dim')}
                >
                  {part}
                </button>
              </span>
            ))}
          </nav>
          <button
            type="button"
            role="switch"
            aria-checked={recursive}
            onClick={() => setRecursive((r) => !r)}
            className={cx(
              'inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full border px-2.5 text-xs transition-colors',
              recursive ? 'border-accent/60 bg-accent-soft text-fg' : 'border-line text-dim hover:bg-hover hover:text-fg',
            )}
          >
            <FolderTree size={13} />
            包含子目录
          </button>
          <Button size="sm" onClick={() => openUpload([])}>
            <UploadCloud size={13} />
            上传
          </Button>
          <IconButton label="交付清单（按规则包组装）" onClick={() => setDialog('assembly')}>
            <ClipboardList size={14} />
          </IconButton>
          <IconButton label="交付记录" onClick={() => setDialog('deliveries')}>
            <PackageCheck size={14} />
          </IconButton>
          <IconButton
            label="下载到本机（整个目录）"
            onClick={() => {
              setPullItems(null);
              setDialog('localPull');
            }}
          >
            <HardDriveDownload size={14} />
          </IconButton>
          <IconButton label="刷新" onClick={refresh}>
            <RefreshCw size={14} className={loading ? 'animate-spin' : undefined} />
          </IconButton>
        </div>

        <FilterBar
          value={filter}
          error={filterError}
          tagPanel={tagPanel}
          onToggleTagPanel={toggleTagPanel}
          onChange={(next) => {
            // 路径筛选只有跨目录才有意义
            if (next.path && !filter.path) setRecursive(true);
            setFilter(next);
          }}
        />

        {error ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6">
            <p className="max-w-lg text-center break-words text-danger">{error}</p>
            <Button onClick={refresh}>
              <RefreshCw size={13} />
              重试
            </Button>
          </div>
        ) : loading ? (
          <div className="flex-1 space-y-px overflow-hidden px-4 pt-3">
            {Array.from({ length: 14 }, (_, i) => (
              <div key={i} className="skeleton h-8 rounded" style={{ opacity: 1 - i * 0.065 }} />
            ))}
          </div>
        ) : rows.length === 0 && listing.folders.length === 0 ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 text-dim">
            {tagsPending || loadingMore ? <Loader2 className="animate-spin" /> : <p>没有匹配的文件</p>}
            {listing.nextToken && !loadingMore && (
              <Button size="sm" onClick={() => void loadMore()}>
                继续扫描
              </Button>
            )}
          </div>
        ) : (
          <ObjectTable
            prefix={prefix}
            folders={listing.folders}
            rows={rows}
            tags={tags}
            selection={selection}
            activeKey={activeKey}
            onToggle={toggle}
            onToggleAll={toggleAll}
            onOpenFolder={openFolder}
            onOpen={setActiveKey}
            onReachEnd={onReachEnd}
            activeTags={tagQuery.filter}
            onTagClick={onTagClick}
          />
        )}

        <footer className="flex h-9 shrink-0 items-center gap-3 border-t border-line px-4 text-xs text-dim">
          <span>
            {rows.length.toLocaleString()} 个文件
            {listing.scanned > rows.length && <span className="text-faint"> · 已扫描 {listing.scanned.toLocaleString()} 个对象</span>}
          </span>
          {tagActive && tagsPending && (
            <span className="flex items-center gap-1.5 text-faint">
              <Loader2 size={12} className="animate-spin" />
              正在读取标签 {tagLoaded.toLocaleString()} / {listing.rows.length.toLocaleString()}
            </span>
          )}
          {(tagError || tagFailed.size > 0) && !tagPanel && (
            <button type="button" className="text-warn hover:underline" onClick={resetTags} title={tagError}>
              {tagError ? '标签读取中断' : `${tagFailed.size} 个文件标签读取失败`}，点击重试
            </button>
          )}
          <span className="flex-1" />
          {loadingMore && <Loader2 size={13} className="animate-spin" />}
          {listing.nextToken && !loadingMore && (
            <>
              <span className="text-faint">还有更多</span>
              <Button size="sm" variant="ghost" onClick={() => void loadMore(true)}>
                加载全部
              </Button>
            </>
          )}
        </footer>
      </div>

      {activeItem && (
        <DetailPanel
          bucket={bucket.name}
          item={activeItem}
          tags={tags[activeItem.key]}
          onClose={() => setActiveKey(null)}
          onTagsChanged={() => forgetTags([activeItem.key])}
        />
      )}

      {active && selected.length + selectedFolders.length > 0 && !dialog && (
        <div className="pointer-events-none fixed inset-x-0 bottom-14 z-30 flex justify-center">
          <div className="pointer-events-auto flex animate-rise items-center gap-1.5 rounded-2xl border border-line bg-raised p-1.5 pl-4 shadow-[var(--shadow)]">
            <span className="mr-2 text-[13px]">
              已选
              {selectedFolders.length > 0 && (
                <>
                  {' '}
                  <b className="font-semibold text-accent">{selectedFolders.length.toLocaleString()}</b> 个文件夹
                </>
              )}
              {selected.length > 0 && (
                <>
                  {' '}
                  <b className="font-semibold text-accent">{selected.length.toLocaleString()}</b> 个文件
                  <span className="ml-2 font-mono text-xs text-faint">{formatSize(selectedSize)}</span>
                </>
              )}
            </span>
            {selectedFolders.length === 0 && (
              <>
                <Button variant="primary" onClick={() => setDialog('tag')}>
                  <TagsIcon size={14} />
                  批量标签
                </Button>
                <Button onClick={() => setDialog('rename')}>
                  <Wand2 size={14} />
                  规范化命名
                </Button>
                <Button
                  onClick={() => {
                    setPullItems(selected.map((i) => ({ key: i.key, size: i.size })));
                    setDialog('localPull');
                  }}
                >
                  <HardDriveDownload size={14} />
                  下载
                </Button>
              </>
            )}
            <Button variant={selectedFolders.length > 0 ? 'primary' : 'outline'} onClick={() => setDialog('publish')}>
              <Send size={14} />
              发布交付
            </Button>
            <IconButton label="取消选择" onClick={() => setSelection(new Set())}>
              <X size={15} />
            </IconButton>
          </div>
        </div>
      )}

      {dialog === 'tag' && (
        <TagDialog
          bucket={bucket.name}
          items={selected}
          tags={tags}
          onClose={() => setDialog(null)}
          onApplied={(keys) => {
            forgetTags(keys);
            setDialog(null);
          }}
        />
      )}
      {dialog === 'publish' && <PublishDialog bucket={bucket.name} items={selected} folders={selectedFolders} onClose={() => setDialog(null)} />}
      {dialog === 'deliveries' && <DeliveriesDialog bucket={bucket.name} onClose={() => setDialog(null)} />}
      {dialog === 'assembly' && (
        <AssemblyPanel bucket={bucket.name} initialPrefix={prefix} onClose={() => setDialog(null)} />
      )}
      {dialog === 'localPull' && (
        <LocalPullDialog
          bucket={bucket.name}
          initialPrefix={prefix}
          items={pullItems ?? undefined}
          onClose={() => {
            setPullItems(null);
            setDialog(null);
          }}
        />
      )}
      {dialog === 'upload' && <UploadDialog bucket={bucket.name} prefix={prefix} initial={dropped} onClose={() => setDialog(null)} />}
      {dialog === 'rename' && (
        <RenameDrawer
          bucket={bucket.name}
          items={selected}
          tags={tags}
          existingKeys={listing.rows}
          onClose={() => setDialog(null)}
          onRenamed={() => {
            setDialog(null);
            refresh();
          }}
        />
      )}
    </div>
  );
}
