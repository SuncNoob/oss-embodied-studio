import { ArrowRight, History, Save, Trash2, Undo2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { splitKey } from '../../shared/filters';
import { BUILTIN_RULES, RuleError, TEMPLATE_TOKENS, planRename } from '../../shared/rules';
import type { RenamePlanItem, RenameRule, RenameScope, SavedRule } from '../../shared/rules';
import type { JournalEntry, ObjectItem, Tags } from '../../shared/types';
import { api } from './api';
import { useJobs } from './jobs';
import { cx, formatTime } from './lib';
import { Button, Drawer, IconButton, Input, Label, Segmented } from './ui';

const PREVIEW_LIMIT = 300;

const STATUS: Record<RenamePlanItem['status'], { label: string; className: string }> = {
  ok: { label: '', className: 'text-fg' },
  unchanged: { label: '不变', className: 'text-faint' },
  conflict: { label: '冲突', className: 'text-danger' },
  invalid: { label: '无效', className: 'text-danger' },
};

const DEFAULTS: Record<RenameRule['type'], RenameRule> = {
  clean: { type: 'clean', style: 'snake', scope: 'name' },
  template: { type: 'template', template: 'episode_{seq:6}{ext}', scope: 'name' },
  regex: { type: 'regex', pattern: '', flags: 'g', replacement: '', scope: 'name' },
};

/** 长路径从目录部分截断，保证文件名始终可见 */
function KeyText({ value, className }: { value: string; className?: string }) {
  const { dir, name } = splitKey(value);
  return (
    <span className={cx('flex min-w-0', className)} title={value}>
      {dir && <span className="truncate opacity-60">{dir}</span>}
      {dir && <span className="opacity-60">/</span>}
      <span className={dir ? 'shrink-0' : 'truncate'}>{name || '—'}</span>
    </span>
  );
}

function ScopeSwitch({ value, onChange }: { value: RenameScope; onChange: (scope: RenameScope) => void }) {
  return (
    <Segmented<RenameScope>
      label="作用范围"
      value={value}
      onChange={onChange}
      options={[
        { value: 'name', label: '仅文件名' },
        { value: 'path', label: '完整路径' },
      ]}
    />
  );
}

function RuleEditor({ rule, onChange }: { rule: RenameRule; onChange: (rule: RenameRule) => void }) {
  return (
    <div className="space-y-3">
      <Segmented<RenameRule['type']>
        label="规则类型"
        value={rule.type}
        onChange={(type) => onChange(DEFAULTS[type])}
        options={[
          { value: 'clean', label: '清洗' },
          { value: 'template', label: '模板' },
          { value: 'regex', label: '正则' },
        ]}
      />

      {rule.type === 'clean' && (
        <Segmented
          label="命名风格"
          value={rule.style}
          onChange={(style) => onChange({ ...rule, style })}
          options={[
            { value: 'snake', label: 'snake_case' },
            { value: 'kebab', label: 'kebab-case' },
          ]}
        />
      )}

      {rule.type === 'template' && (
        <div>
          <Input
            mono
            aria-label="命名模板"
            placeholder="episode_{seq:6}{ext}"
            value={rule.template}
            onChange={(e) => onChange({ ...rule, template: e.target.value })}
          />
          <div className="mt-2 flex flex-wrap gap-1">
            {TEMPLATE_TOKENS.map((t) => (
              <button
                key={t.token}
                type="button"
                title={t.label}
                onClick={() => onChange({ ...rule, template: rule.template + t.token })}
                className="rounded border border-line px-1.5 py-0.5 font-mono text-[11px] text-dim transition-colors hover:border-accent/60 hover:text-fg"
              >
                {t.token}
              </button>
            ))}
          </div>
        </div>
      )}

      {rule.type === 'regex' && (
        <div className="space-y-1.5">
          <div className="flex gap-1.5">
            <Input
              mono
              aria-label="正则表达式"
              placeholder="^.*?(\d+)(\.\w+)$"
              value={rule.pattern}
              onChange={(e) => onChange({ ...rule, pattern: e.target.value })}
            />
            <Input
              mono
              aria-label="正则标志"
              placeholder="gi"
              className="w-14"
              value={rule.flags}
              onChange={(e) => onChange({ ...rule, flags: e.target.value })}
            />
          </div>
          <Input
            mono
            aria-label="替换为"
            placeholder="替换为，例如 episode_$1$2"
            value={rule.replacement}
            onChange={(e) => onChange({ ...rule, replacement: e.target.value })}
          />
        </div>
      )}

      <ScopeSwitch value={rule.scope} onChange={(scope) => onChange({ ...rule, scope })} />
    </div>
  );
}

export function RenameDrawer({
  bucket,
  items,
  tags,
  existingKeys,
  onClose,
  onRenamed,
}: {
  bucket: string;
  items: ObjectItem[];
  tags: Record<string, Tags>;
  existingKeys: ObjectItem[];
  onClose: () => void;
  onRenamed: () => void;
}) {
  const jobs = useJobs();
  const [custom, setCustom] = useState<SavedRule[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(BUILTIN_RULES[0]!.id);
  const [draft, setDraft] = useState<RenameRule>(BUILTIN_RULES[0]!.rule);
  const [seqStart, setSeqStart] = useState(1);
  const [saveName, setSaveName] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [history, setHistory] = useState<JournalEntry[]>([]);

  useEffect(() => {
    void api.rules().then(setCustom).catch(() => undefined);
    void api.history().then(setHistory).catch(() => undefined);
  }, []);

  const usesTags = draft.type === 'template' && draft.template.includes('{tag:');
  const usesSeq = draft.type === 'template' && draft.template.includes('{seq');
  const tagsLoading = usesTags && items.some((i) => !(i.key in tags));

  const { plan, error } = useMemo(() => {
    try {
      const inputs = items.map((i) => ({ key: i.key, lastModified: i.lastModified, size: i.size, tags: tags[i.key] }));
      return { plan: planRename(inputs, draft, { seqStart, existingKeys: existingKeys.map((r) => r.key) }), error: null };
    } catch (err) {
      if (err instanceof RuleError) return { plan: [] as RenamePlanItem[], error: err.message };
      throw err;
    }
  }, [items, tags, draft, seqStart, existingKeys]);

  const counts = useMemo(() => {
    const c = { ok: 0, unchanged: 0, conflict: 0, invalid: 0 };
    for (const p of plan) c[p.status]++;
    return c;
  }, [plan]);
  const preview = useMemo(() => {
    const rank = { conflict: 0, invalid: 0, ok: 1, unchanged: 2 };
    return [...plan].sort((a, b) => rank[a.status] - rank[b.status]).slice(0, PREVIEW_LIMIT);
  }, [plan]);

  const editDraft = (rule: RenameRule) => {
    setDraft(rule);
    setSelectedId(null);
    setConfirming(false);
  };
  const pick = (saved: SavedRule) => {
    setDraft(saved.rule);
    setSelectedId(saved.id);
    setConfirming(false);
  };

  const persist = (next: SavedRule[]) => {
    setCustom(next);
    api.saveRules(next).catch((err) => jobs.notifyError('保存规则失败', err));
  };
  const saveRule = () => {
    const rule: SavedRule = { id: `custom:${crypto.randomUUID()}`, name: saveName.trim(), rule: draft };
    persist([...custom, rule]);
    setSelectedId(rule.id);
    setSaveName('');
  };

  const run = () => {
    const pairs = plan.filter((p) => p.status === 'ok').map((p) => ({ from: p.from, to: p.to }));
    void jobs.track(`重命名 ${pairs.length} 个文件`, () => api.rename(bucket, pairs), onRenamed);
    onClose();
  };

  const undo = (entry: JournalEntry) => {
    void jobs.track('撤销重命名', () => api.undo(entry.id), onRenamed);
    onClose();
  };

  const bucketHistory = history.filter((h) => h.bucket === bucket && !h.undone).slice(0, 5);

  return (
    <Drawer
      title={`规范化命名 · ${items.length.toLocaleString()} 个文件`}
      onClose={onClose}
      footer={
        <>
          <span className="text-xs text-dim">
            <b className="font-semibold text-fg">{counts.ok.toLocaleString()}</b> 个将重命名
            {counts.unchanged > 0 && <span className="text-faint"> · {counts.unchanged} 个不变</span>}
            {counts.conflict + counts.invalid > 0 && (
              <span className="text-danger"> · {counts.conflict + counts.invalid} 个有问题，会跳过</span>
            )}
            {tagsLoading && <span className="text-warn"> · 标签还在加载</span>}
          </span>
          <span className="flex-1" />
          {confirming && <span className="text-xs text-warn">OSS 重命名会复制到新名称再删除原文件</span>}
          <Button variant="ghost" onClick={onClose}>
            取消
          </Button>
          {confirming ? (
            <Button variant="danger" onClick={run}>
              确认重命名 {counts.ok.toLocaleString()} 个文件
            </Button>
          ) : (
            <Button variant="primary" disabled={counts.ok === 0 || Boolean(error) || tagsLoading} onClick={() => setConfirming(true)}>
              执行重命名
            </Button>
          )}
        </>
      }
    >
      <div className="flex w-[340px] shrink-0 flex-col gap-5 overflow-y-auto border-r border-line p-4">
        <section>
          <Label>规则</Label>
          <div className="space-y-1">
            {[...BUILTIN_RULES, ...custom].map((saved) => {
              const on = saved.id === selectedId;
              return (
                <div
                  key={saved.id}
                  className={cx(
                    'group flex items-center rounded-lg border transition-colors',
                    on ? 'border-accent/60 bg-accent-soft' : 'border-transparent hover:bg-hover',
                  )}
                >
                  <button type="button" aria-pressed={on} onClick={() => pick(saved)} className="min-w-0 flex-1 px-2.5 py-1.5 text-left">
                    <div className="truncate text-[13px] font-medium">{saved.name}</div>
                    <div className="truncate font-mono text-[11px] text-faint">
                      {saved.description ??
                        (saved.rule.type === 'template'
                          ? saved.rule.template
                          : saved.rule.type === 'regex'
                            ? `/${saved.rule.pattern}/ → ${saved.rule.replacement}`
                            : saved.rule.style)}
                    </div>
                  </button>
                  {!saved.builtin && (
                    <IconButton
                      label={`删除规则 ${saved.name}`}
                      className="mr-1 opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
                      onClick={() => persist(custom.filter((r) => r.id !== saved.id))}
                    >
                      <Trash2 size={13} />
                    </IconButton>
                  )}
                </div>
              );
            })}
          </div>
        </section>

        <section>
          <Label>自定义</Label>
          <RuleEditor rule={draft} onChange={editDraft} />
          {usesSeq && (
            <label className="mt-3 flex items-center gap-2 text-xs whitespace-nowrap text-dim">
              起始序号
              <Input
                type="number"
                min={0}
                className="w-24"
                value={seqStart}
                onChange={(e) => setSeqStart(Math.max(0, Math.floor(Number(e.target.value)) || 0))}
              />
            </label>
          )}
          {selectedId === null && (
            <div className="mt-3 flex gap-1.5">
              <Input aria-label="规则名称" placeholder="规则名称" value={saveName} onChange={(e) => setSaveName(e.target.value)} />
              <Button disabled={!saveName.trim() || Boolean(error)} onClick={saveRule}>
                <Save size={13} />
                保存
              </Button>
            </div>
          )}
        </section>

        {bucketHistory.length > 0 && (
          <section>
            <Label>
              <span className="inline-flex items-center gap-1">
                <History size={11} />
                最近的重命名
              </span>
            </Label>
            <ul className="space-y-1">
              {bucketHistory.map((h) => (
                <li key={h.id} className="flex items-center gap-2 rounded-lg border border-line px-2.5 py-1.5">
                  <div className="min-w-0 flex-1">
                    <div className="text-xs">
                      {h.count} 个文件 <span className="text-faint">· {formatTime(h.at)}</span>
                    </div>
                    <div className="truncate font-mono text-[11px] text-faint">{h.sample[0]?.to}</div>
                  </div>
                  <Button size="sm" variant="ghost" onClick={() => undo(h)}>
                    <Undo2 size={12} />
                    撤销
                  </Button>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>

      <div className="flex min-w-0 flex-1 flex-col">
        {error ? (
          <div className="flex flex-1 items-center justify-center p-6 text-danger">{error}</div>
        ) : (
          <div className="min-h-0 flex-1 overflow-auto">
            <div className="sticky top-0 grid grid-cols-[minmax(0,2fr)_20px_minmax(0,3fr)_110px] gap-x-2 border-b border-line bg-panel px-4 py-2 text-[11px] font-medium tracking-wide text-faint uppercase">
              <span>原名称</span>
              <span />
              <span>新名称</span>
              <span />
            </div>
            {preview.map((p) => (
              <div
                key={p.from}
                className="grid grid-cols-[minmax(0,2fr)_20px_minmax(0,3fr)_110px] items-center gap-x-2 border-b border-line/50 px-4 py-1.5 font-mono text-xs"
              >
                <KeyText value={p.from} className="text-dim" />
                <ArrowRight size={12} className="text-faint" />
                <KeyText value={p.to} className={cx(STATUS[p.status].className, p.status === 'ok' && 'text-accent')} />
                <span className={cx('truncate text-right font-sans text-[11px]', STATUS[p.status].className)} title={p.reason}>
                  {p.reason ?? STATUS[p.status].label}
                </span>
              </div>
            ))}
            {plan.length > PREVIEW_LIMIT && (
              <p className="px-4 py-3 text-xs text-faint">
                只预览前 {PREVIEW_LIMIT} 个，其余 {(plan.length - PREVIEW_LIMIT).toLocaleString()} 个按同一规则处理
              </p>
            )}
          </div>
        )}
      </div>
    </Drawer>
  );
}
