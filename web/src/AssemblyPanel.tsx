import { AlertTriangle, Check, ClipboardList, FileText, Info, Loader2, LockKeyhole, Send, ShieldCheck, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { assemblePublishItems } from '../../shared/delivery';
import type { JobState } from '../../shared/types';
import {
  api,
  waitForJob,
  type AssemblePlanResponse,
  type PlanItem,
  type ProfileDetail,
  type ProfileSummary,
  type RenamePlanResponse,
} from './api';
import { copyText, cx } from './lib';
import { Button, IconButton, Input, Label, Modal } from './ui';

const PREFIX_HINT: Record<ProfileSummary['mode'], string> = {
  assemble: '站点根前缀（如 CSX_228/）',
  rename: '会话目录前缀（如 SESSION/）',
  passthrough: '源前缀',
};

interface ViewModel {
  /** 展示用的清单项（target 是会话内相对路径） */
  items: PlanItem[];
  /** 发布用的清单项：补上会话子目录，避免多会话同名文件撞交付 key */
  publishItems: { source: string; target: string }[];
  digest: string;
  groups: { title: string; sub: string; items: PlanItem[] }[];
  warnings: string[];
  notes: string[];
  blocking: string[];
}

/** 把后端返回的只读清单归一成统一的展示模型 */
function toViewModel(profile: ProfileDetail, assemble: AssemblePlanResponse | null, rename: RenamePlanResponse | null): ViewModel | null {
  if (assemble) {
    const batches = assemble.plan?.batches ?? [];
    const groups = batches.map((b) => ({
      title: b.session,
      sub: `${b.branch ?? '—'} · ${b.device ?? '未知设备'} · ${b.items.length} 文件 · ${b.deliveryPrefix}`,
      items: b.items,
    }));
    return {
      items: groups.flatMap((g) => g.items),
      publishItems: assemblePublishItems(batches),
      digest: assemble.plan?.siteDigest ?? '',
      groups,
      warnings: [...assemble.warnings, ...(assemble.plan?.warnings ?? [])],
      notes: [...assemble.notes, ...(assemble.plan?.notes ?? [])],
      blocking: assemble.blocking,
    };
  }
  if (rename) {
    const items = rename.plan?.items ?? [];
    const ego = items.filter((i) => i.target.startsWith('ego/'));
    const wrist = items.filter((i) => i.target.startsWith('wrist'));
    const exo = items.filter((i) => i.target.startsWith('exo'));
    const groups = [
      { title: 'ego/ · 规范命名', sub: `${ego.length} 文件`, items: ego },
      ...(wrist.length ? [{ title: 'wrist · 腕带', sub: `${wrist.length} 文件`, items: wrist }] : []),
      ...(exo.length ? [{ title: 'exo · 身外相机', sub: `${exo.length} 文件`, items: exo }] : []),
    ].filter((g) => g.items.length);
    return {
      items,
      // rename 档是单会话，target 已含完整相对目录，原样发布
      publishItems: items.map((i) => ({ source: i.source, target: i.target })),
      digest: rename.plan?.digest ?? '',
      groups,
      warnings: [...rename.result.warnings, ...(rename.plan?.warnings ?? [])],
      notes: [...rename.result.notes, ...(rename.plan?.notes ?? [])],
      blocking: rename.result.blocking,
    };
  }
  return null;
}

/** 交付清单面板：选规范 → 生成只读清单 → 人工核对 → 才发布（源只读、不删源） */
export function AssemblyPanel({ bucket, initialPrefix, onClose }: { bucket: string; initialPrefix: string; onClose: () => void }) {
  const [profiles, setProfiles] = useState<ProfileSummary[]>([]);
  const [profileId, setProfileId] = useState('');
  const [detail, setDetail] = useState<ProfileDetail | null>(null);
  const [prefix, setPrefix] = useState(initialPrefix);
  const [deliveryRoot, setDeliveryRoot] = useState('');
  const [vm, setVm] = useState<ViewModel | null>(null);
  const [loading, setLoading] = useState(false);
  const [planning, setPlanning] = useState(false);
  const [error, setError] = useState('');
  const [job, setJob] = useState<JobState | null>(null);
  const [copied, setCopied] = useState(false);
  const [canceling, setCanceling] = useState(false);

  useEffect(() => {
    let live = true;
    api.profiles().then(
      (rows) => {
        if (!live) return;
        setProfiles(rows);
        const first = rows[0];
        if (first) setProfileId(`${first.profileId}@${first.version}`);
      },
      (err: Error) => live && setError(err.message),
    );
    return () => { live = false; };
  }, []);

  const selected = useMemo(() => profiles.find((p) => `${p.profileId}@${p.version}` === profileId) ?? null, [profiles, profileId]);

  useEffect(() => {
    if (!selected) { setDetail(null); return; }
    let live = true;
    api.profile(selected.profileId, selected.version).then(
      (p) => live && setDetail(p),
      () => live && setDetail(null),
    );
    return () => { live = false; };
  }, [selected]);

  const mode = selected?.mode ?? 'assemble';
  const locked = job !== null;
  const canPlan = Boolean(selected && prefix.trim() && deliveryRoot.trim() && mode !== 'passthrough' && !planning && !locked);

  const generate = async () => {
    if (!canPlan || !selected) return;
    setPlanning(true);
    setError('');
    setVm(null);
    try {
      if (selected.mode === 'assemble') {
        const res = await api.assemblePlan(bucket, { sitePrefix: prefix, deliveryRoot });
        setVm(toViewModel(detail!, res, null));
      } else if (selected.mode === 'rename') {
        const res = await api.renamePlan(bucket, { profileId: selected.profileId, sessionPrefix: prefix, deliveryPrefix: deliveryRoot });
        setVm(toViewModel(detail!, null, res));
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setPlanning(false);
    }
  };

  const publish = async () => {
    if (!vm || !vm.items.length || vm.blocking.length || locked) return;
    setError('');
    try {
      // 用带会话子目录的 target 发布：交付根 + 会话名/ + target 才等于规则层算的交付 key
      const started = await api.publish(bucket, deliveryRoot, vm.publishItems);
      setJob(started);
      setJob(await waitForJob(started, setJob));
      window.dispatchEvent(new Event('oes:refresh'));
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const copyManifest = async () => {
    if (!vm) return;
    const text = vm.items.map((i) => `${i.source}\t->\t${i.target}`).join('\n');
    if (await copyText(text)) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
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

  const done = job?.status === 'done' && !job.canceled;
  const canceled = job?.canceled === true;

  return (
    <Modal title="交付清单 · 规则包组装" width="max-w-3xl" onClose={onClose}>
      <div className="space-y-4">
        {/* 红线提示 */}
        <div className="flex gap-2 rounded-lg border border-accent/40 bg-accent-soft px-3 py-2 text-xs">
          <ShieldCheck size={15} className="mt-0.5 shrink-0 text-accent" />
          <div className="text-dim">
            <b className="text-fg">源只读 · 绝不删源</b>：清单只做复制规划，源对象一个不改、一个不删。生成后必须人工核对，才点发布。
          </div>
        </div>

        {/* 配置区 */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div>
            <Label>规则包</Label>
            <select
              aria-label="规则包"
              value={profileId}
              onChange={(e) => { setProfileId(e.target.value); setVm(null); }}
              className="h-8 w-full rounded-lg border border-line bg-bg px-2 text-[13px] text-fg focus:border-accent focus:outline-none"
            >
              {profiles.map((p) => (
                <option key={`${p.profileId}@${p.version}`} value={`${p.profileId}@${p.version}`}>
                  {p.label}（{p.mode}）
                </option>
              ))}
            </select>
          </div>
          <div>
            <Label>{PREFIX_HINT[mode]}</Label>
            <Input mono value={prefix} onChange={(e) => { setPrefix(e.target.value); setVm(null); }} placeholder={PREFIX_HINT[mode]} />
          </div>
          <div>
            <Label>交付根（delivery/&lt;池&gt;/&lt;项目&gt;/）</Label>
            <Input mono value={deliveryRoot} onChange={(e) => { setDeliveryRoot(e.target.value); setVm(null); }} placeholder="delivery/BKK/projOrbiTH/" />
          </div>
        </div>

        {detail?.note && <p className="text-xs text-faint">{detail.note}</p>}
        {mode === 'passthrough' && (
          <div className="flex gap-2 rounded-lg border border-line bg-bg px-3 py-2 text-xs text-dim">
            <Info size={14} className="mt-0.5 shrink-0" />
            原样交付档不生成改名清单；请在文件列表里直接选源文件夹，用「发布交付」原样 copy。
          </div>
        )}

        <div className="flex items-center gap-2">
          <Button variant="primary" disabled={!canPlan} onClick={() => void generate()}>
            {planning ? <Loader2 size={14} className="animate-spin" /> : <ClipboardList size={14} />}
            {planning ? '生成中…' : '生成只读清单'}
          </Button>
          {vm && (
            <Button onClick={() => void copyManifest()}>
              <FileText size={14} />
              {copied ? <Check size={13} className="text-accent" /> : null}
              复制清单
            </Button>
          )}
          <span className="text-xs text-faint">{selected && `${selected.profileId}@${selected.version}`}</span>
        </div>

        {error && <p className="break-words text-xs text-danger">{error}</p>}

        {/* 清单核对区 */}
        {vm && (
          <div className="rounded-lg border border-line bg-bg">
            <div className="flex flex-wrap items-center gap-3 border-b border-line px-3 py-2 text-xs">
              <span className="font-medium text-fg">待发布 {vm.items.length} 文件</span>
              {vm.digest && <span className="font-mono text-faint" title="源快照指纹">摘要 {vm.digest.slice(0, 16)}…</span>}
              {vm.blocking.length > 0 && (
                <span className="flex items-center gap-1 text-danger"><AlertTriangle size={13} />{vm.blocking.length} 阻塞</span>
              )}
              {vm.warnings.length > 0 && <span className="text-warn">{vm.warnings.length} 告警</span>}
              <span className="ml-auto flex items-center gap-1 text-faint"><LockKeyhole size={12} />清单只读</span>
            </div>

            {vm.blocking.length > 0 && (
              <ul className="space-y-1 border-b border-line bg-danger/5 px-3 py-2 text-xs text-danger">
                {vm.blocking.map((b, i) => <li key={i}>• {b}</li>)}
              </ul>
            )}

            <div className="max-h-64 overflow-y-auto px-3 py-2">
              {vm.groups.map((g) => (
                <div key={g.title} className="mb-3">
                  <div className="mb-1 flex items-baseline gap-2">
                    <span className="text-xs font-medium text-fg">{g.title}</span>
                    <span className="text-[11px] text-faint">{g.sub}</span>
                  </div>
                  <div className="space-y-0.5 font-mono text-[11px]">
                    {g.items.map((it, i) => (
                      <div key={i} className="flex gap-2 rounded px-1.5 py-0.5 hover:bg-hover">
                        <span className="min-w-0 flex-1 truncate text-faint" title={it.source}>{it.source}</span>
                        <span className="shrink-0 text-faint">→</span>
                        <span className="min-w-0 flex-1 truncate text-accent" title={it.target}>{it.target}</span>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>

            {(vm.notes.length > 0 || vm.warnings.length > 0) && (
              <details className="border-t border-line px-3 py-2 text-[11px] text-dim">
                <summary className="cursor-pointer">规则说明与告警（{vm.notes.length + vm.warnings.length}）</summary>
                <ul className="mt-1 space-y-0.5">
                  {vm.warnings.map((w, i) => <li key={`w${i}`} className="text-warn">⚠ {w}</li>)}
                  {vm.notes.map((n, i) => <li key={`n${i}`}>· {n}</li>)}
                </ul>
              </details>
            )}
          </div>
        )}

        {/* 发布区：必须人工核对后手动触发 */}
        {vm && vm.items.length > 0 && (
          <div className="flex items-center gap-2 border-t border-line pt-3">
            <Button variant="primary" disabled={vm.blocking.length > 0 || locked || done} onClick={() => void publish()}>
              {locked && !done ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />}
              {done ? '已发布' : canceled ? '已取消' : locked ? '发布中…' : '确认无误，发布交付'}
            </Button>
            {job?.status === 'running' && (
              <Button size="sm" variant="ghost" disabled={canceling || job.cancelRequested} onClick={() => void cancel()}>
                <X size={13} />
                {canceling ? '取消中…' : job.cancelRequested ? '正在取消…' : '取消交付'}
              </Button>
            )}
            <span className="text-xs text-faint">发布仅复制清单内对象到交付根，源数据不动</span>
            {done && <span className="flex items-center gap-1 text-xs text-accent"><Check size={13} />交付完成，可在「交付记录」查看链接</span>}
            {canceled && <span className="flex items-center gap-1 text-xs text-warn"><AlertTriangle size={13} />已取消，已复制副本已清理</span>}
          </div>
        )}
      </div>
    </Modal>
  );
}
