import { Plus, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { MAX_TAGS, validateTag } from '../../shared/types';
import type { ObjectItem, Tags } from '../../shared/types';
import { api } from './api';
import { useJobs } from './jobs';
import { cx } from './lib';
import { Button, IconButton, Input, Label, Modal, Segmented, TagChip } from './ui';

/** 具身智能数据常用的标注维度 */
export const PRESET_KEYS: { key: string; values: string[] }[] = [
  { key: 'task', values: ['pick_place', 'open_drawer', 'fold_cloth', 'pour', 'navigation'] },
  { key: 'robot', values: ['franka', 'ur5', 'aloha', 'unitree_g1', 'agibot_g1'] },
  { key: 'scene', values: ['tabletop', 'kitchen', 'warehouse', 'household', 'sim'] },
  { key: 'quality', values: ['good', 'bad', 'review'] },
  { key: 'success', values: ['true', 'false'] },
  { key: 'split', values: ['train', 'val', 'test'] },
  { key: 'operator', values: [] },
];

interface Row {
  id: number;
  key: string;
  value: string;
}

let rowId = 0;
const newRow = (key = '', value = ''): Row => ({ id: ++rowId, key, value });

export function TagDialog({
  bucket,
  items,
  tags,
  onClose,
  onApplied,
}: {
  bucket: string;
  items: ObjectItem[];
  tags: Record<string, Tags>;
  onClose: () => void;
  onApplied: (keys: string[]) => void;
}) {
  const jobs = useJobs();
  const [rows, setRows] = useState<Row[]>([newRow()]);
  const [remove, setRemove] = useState<Set<string>>(new Set());
  const [replace, setReplace] = useState(false);

  // 选中文件上已有的标签及出现次数
  const existing = useMemo(() => {
    const counts = new Map<string, { key: string; value: string; count: number }>();
    for (const item of items) {
      for (const [key, value] of Object.entries(tags[item.key] ?? {})) {
        const id = `${key}=${value}`;
        const entry = counts.get(id);
        if (entry) entry.count++;
        else counts.set(id, { key, value, count: 1 });
      }
    }
    return [...counts.values()].sort((a, b) => b.count - a.count);
  }, [items, tags]);

  const filled = rows.filter((r) => r.key.trim() || r.value.trim());
  const problems = new Map<number, string>();
  const seen = new Set<string>();
  for (const r of filled) {
    const key = r.key.trim();
    const problem = validateTag(key, r.value.trim()) ?? (seen.has(key) ? '标签键重复' : null);
    if (problem) problems.set(r.id, problem);
    seen.add(key);
  }
  const tooMany = filled.length > MAX_TAGS;
  const nothing = filled.length === 0 && remove.size === 0 && !replace;
  const invalid = problems.size > 0 || tooMany || nothing;

  const update = (id: number, patch: Partial<Row>) => setRows((list) => list.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  const addPreset = (key: string) =>
    setRows((list) => {
      if (list.some((r) => r.key === key)) return list;
      const blank = list.find((r) => !r.key && !r.value);
      return blank ? list.map((r) => (r === blank ? { ...r, key } : r)) : [...list, newRow(key)];
    });

  const submit = () => {
    const keys = items.map((i) => i.key);
    const set = Object.fromEntries(filled.map((r) => [r.key.trim(), r.value.trim()]));
    void jobs.track(
      `为 ${keys.length} 个文件打标签`,
      () => api.applyTags(bucket, { keys, set, remove: replace ? [] : [...remove], replace }),
      () => onApplied(keys),
    );
    onClose();
  };

  return (
    <Modal
      title={`为 ${items.length.toLocaleString()} 个文件打标签`}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            取消
          </Button>
          <Button variant="primary" disabled={invalid} onClick={submit}>
            应用
          </Button>
        </>
      }
    >
      <div className="space-y-5">
        <section>
          <div className="mb-2 flex flex-wrap gap-1">
            {PRESET_KEYS.map((p) => (
              <button
                key={p.key}
                type="button"
                onClick={() => addPreset(p.key)}
                className="inline-flex h-6 items-center gap-1 rounded-full border border-line px-2 font-mono text-[11px] text-dim transition-colors hover:border-accent/60 hover:text-fg"
              >
                <Plus size={10} />
                {p.key}
              </button>
            ))}
          </div>
          <div className="space-y-1.5">
            {rows.map((r) => {
              const preset = PRESET_KEYS.find((p) => p.key === r.key.trim());
              const problem = problems.get(r.id);
              return (
                <div key={r.id}>
                  <div className="flex items-center gap-1.5">
                    <Input
                      mono
                      aria-label="标签键"
                      placeholder="键"
                      className={cx('w-2/5', problem && 'border-danger')}
                      value={r.key}
                      onChange={(e) => update(r.id, { key: e.target.value })}
                    />
                    <Input
                      mono
                      aria-label="标签值"
                      placeholder="值"
                      list={preset?.values.length ? `oes-values-${r.id}` : undefined}
                      className={cx(problem && 'border-danger')}
                      value={r.value}
                      onChange={(e) => update(r.id, { value: e.target.value })}
                    />
                    {preset && preset.values.length > 0 && (
                      <datalist id={`oes-values-${r.id}`}>
                        {preset.values.map((val) => (
                          <option key={val} value={val} />
                        ))}
                      </datalist>
                    )}
                    <IconButton
                      label="删除这一行"
                      onClick={() => setRows((list) => (list.length > 1 ? list.filter((x) => x.id !== r.id) : [newRow()]))}
                    >
                      <Trash2 size={13} />
                    </IconButton>
                  </div>
                  {preset && preset.values.length > 0 && !r.value && (
                    <div className="mt-1 flex flex-wrap gap-1 pl-[calc(40%+6px)]">
                      {preset.values.map((val) => (
                        <button
                          key={val}
                          type="button"
                          onClick={() => update(r.id, { value: val })}
                          className="rounded px-1.5 py-0.5 font-mono text-[11px] text-faint hover:bg-hover hover:text-fg"
                        >
                          {val}
                        </button>
                      ))}
                    </div>
                  )}
                  {problem && <p className="mt-1 text-xs text-danger">{problem}</p>}
                </div>
              );
            })}
          </div>
          <Button size="sm" variant="ghost" className="mt-2 -ml-1.5" onClick={() => setRows((list) => [...list, newRow()])}>
            <Plus size={13} />
            添加一行
          </Button>
          {tooMany && <p className="mt-1 text-xs text-danger">每个对象最多 {MAX_TAGS} 个标签</p>}
        </section>

        {existing.length > 0 && (
          <section>
            <Label>{replace ? '已有标签（将被全部替换）' : '已有标签 · 点击标记为移除'}</Label>
            <div className="flex max-h-28 flex-wrap gap-1.5 overflow-y-auto">
              {existing.map((e) => {
                const removing = replace || remove.has(e.key);
                return (
                  <button
                    key={`${e.key}=${e.value}`}
                    type="button"
                    disabled={replace}
                    aria-pressed={removing}
                    onClick={() =>
                      setRemove((prev) => {
                        const next = new Set(prev);
                        if (next.has(e.key)) next.delete(e.key);
                        else next.add(e.key);
                        return next;
                      })
                    }
                    className="inline-flex items-center gap-1"
                  >
                    <TagChip k={e.key} v={e.value} muted={removing} />
                    <span className="font-mono text-[10px] text-faint">×{e.count}</span>
                  </button>
                );
              })}
            </div>
          </section>
        )}

        <section className="flex items-center justify-between">
          <Segmented
            label="写入方式"
            value={replace ? 'replace' : 'merge'}
            onChange={(v) => setReplace(v === 'replace')}
            options={[
              { value: 'merge', label: '合并', title: '保留原有标签，同名键被新值覆盖' },
              { value: 'replace', label: '替换全部', title: '清掉原有标签，只保留这里填写的' },
            ]}
          />
          <span className="text-xs text-faint">字母、数字、空格和 + - = . _ : /</span>
        </section>
      </div>
    </Modal>
  );
}
