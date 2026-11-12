import { Globe, KeyRound, Loader2, Lock, Moon, Network, RefreshCw, Sparkles, Sun } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import type { BucketInfo, EndpointMode, StatusResponse } from '../../shared/types';
import { ApiError, api } from './api';
import { BucketView } from './BucketView';
import { cx } from './lib';
import { Button, IconButton, Input, Label, Modal, Segmented } from './ui';

function Logo() {
  return (
    <div className="flex items-center gap-2.5">
      <svg viewBox="0 0 32 32" className="size-7" aria-hidden>
        <rect width="32" height="32" rx="8" className="fill-raised stroke-line" />
        <path d="M9 21V11l7-4 7 4v10l-7 4z" fill="none" className="stroke-accent" strokeWidth="2" strokeLinejoin="round" />
        <circle cx="16" cy="16" r="2.5" className="fill-accent" />
      </svg>
      <div className="leading-tight">
        <div className="text-[13px] font-semibold tracking-tight">OSS Embodied Studio</div>
        <div className="text-[11px] text-faint">具身智能数据标注</div>
      </div>
    </div>
  );
}

function useTheme(): ['dark' | 'light', () => void] {
  const [theme, setTheme] = useState<'dark' | 'light'>(() => (localStorage.getItem('oes-theme') === 'light' ? 'light' : 'dark'));
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('oes-theme', theme);
  }, [theme]);
  return [theme, () => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))];
}

function Dot({ ok }: { ok: boolean }) {
  return <span className={cx('size-1.5 rounded-full', ok ? 'bg-accent shadow-[0_0_6px_var(--accent)]' : 'bg-faint')} />;
}

function EndpointSwitch({ status, onChange, busy }: { status: StatusResponse; onChange: (mode: EndpointMode) => void; busy: boolean }) {
  if (status.customEndpoint) {
    return (
      <span className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line px-2.5 font-mono text-xs text-dim" title="由 OSS_ENDPOINT 固定">
        <Network size={13} />
        {status.customEndpoint.replace(/^https?:\/\//, '')}
      </span>
    );
  }
  const p = status.probes;
  return (
    <div className="flex items-center gap-2">
      {busy && <Loader2 size={14} className="animate-spin text-dim" />}
      <Segmented<EndpointMode>
        label="OSS endpoint"
        value={status.mode}
        onChange={onChange}
        options={[
          {
            value: 'auto',
            title: '内网可达时走内网，否则走公网',
            label: (
              <>
                <Sparkles size={12} />
                自动
                <span className="text-faint">{status.effective === 'internal' ? '内网' : '公网'}</span>
              </>
            ),
          },
          {
            value: 'public',
            title: p ? `${p.public.host}${p.public.ok ? ` · ${p.public.ms}ms` : ' · 不可达'}` : undefined,
            label: (
              <>
                <Dot ok={Boolean(p?.public.ok)} />
                <Globe size={12} />
                公网
              </>
            ),
          },
          {
            value: 'internal',
            title: p ? `${p.internal.host}${p.internal.ok ? ` · ${p.internal.ms}ms` : ' · 不可达'}` : undefined,
            label: (
              <>
                <Dot ok={Boolean(p?.internal.ok)} />
                <Network size={12} />
                内网
              </>
            ),
          },
        ]}
      />
    </div>
  );
}

function Centered({ children }: { children: React.ReactNode }) {
  return <div className="flex h-full items-center justify-center p-6">{children}</div>;
}

function Login({ onDone }: { onDone: () => void }) {
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api.login(password);
      onDone();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Centered>
      <form onSubmit={submit} className="w-80 animate-rise rounded-2xl border border-line bg-panel p-6 shadow-[var(--shadow)]">
        <Logo />
        <div className="mt-6 flex gap-2">
          <Input type="password" autoFocus placeholder="访问密码" value={password} onChange={(e) => setPassword(e.target.value)} />
          <Button type="submit" variant="primary" disabled={busy || !password}>
            <Lock size={13} />
            进入
          </Button>
        </div>
        {error && <p className="mt-2 text-xs text-danger">{error}</p>}
      </form>
    </Centered>
  );
}

/** 已配置时 Secret 可以留空：只改地域、沿用原来的 Secret */
function CredentialsForm({
  status,
  onSaved,
  onCancel,
}: {
  status: StatusResponse | null;
  onSaved: (status: StatusResponse) => void;
  onCancel?: () => void;
}) {
  const [accessKeyId, setAccessKeyId] = useState('');
  const [accessKeySecret, setAccessKeySecret] = useState('');
  const [region, setRegion] = useState(status?.region ?? 'oss-cn-hangzhou');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      onSaved(await api.saveCredentials({ accessKeyId, accessKeySecret, region }));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="space-y-3">
      <section>
        <Label>AccessKey ID</Label>
        <Input
          mono
          autoFocus
          autoComplete="off"
          spellCheck={false}
          placeholder={status?.accessKeyHint && status.configured ? `当前 ${status.accessKeyHint}` : undefined}
          value={accessKeyId}
          onChange={(e) => setAccessKeyId(e.target.value)}
        />
      </section>
      <section>
        <Label>AccessKey Secret</Label>
        <Input
          mono
          type="password"
          autoComplete="new-password"
          value={accessKeySecret}
          onChange={(e) => setAccessKeySecret(e.target.value)}
        />
      </section>
      <section>
        <Label>默认地域</Label>
        <Input mono spellCheck={false} placeholder="oss-cn-beijing" value={region} onChange={(e) => setRegion(e.target.value)} />
      </section>
      {error && <p className="text-xs text-danger">{error}</p>}
      <div className="flex justify-end gap-2 pt-1">
        {onCancel && (
          <Button variant="ghost" onClick={onCancel}>
            取消
          </Button>
        )}
        <Button type="submit" variant="primary" disabled={busy || !accessKeyId.trim()}>
          {busy ? <Loader2 size={13} className="animate-spin" /> : <KeyRound size={13} />}
          验证并保存
        </Button>
      </div>
    </form>
  );
}

function Setup({ status, onSaved }: { status: StatusResponse; onSaved: (status: StatusResponse) => void }) {
  return (
    <Centered>
      <div className="w-[26rem] animate-rise rounded-2xl border border-line bg-panel p-6 shadow-[var(--shadow)]">
        <div className="mb-4 flex items-center gap-2 text-sm font-semibold">
          <KeyRound size={16} className="text-accent" />
          配置 AccessKey
        </div>
        <CredentialsForm status={status} onSaved={onSaved} />
      </div>
    </Centered>
  );
}

export function App() {
  const [theme, toggleTheme] = useTheme();
  const [authed, setAuthed] = useState<boolean | null>(null);
  const [status, setStatus] = useState<StatusResponse | null>(null);
  const [buckets, setBuckets] = useState<BucketInfo[] | null>(null);
  const [error, setError] = useState('');
  const [active, setActive] = useState<string>(() => localStorage.getItem('oes-bucket') ?? '');
  const [opened, setOpened] = useState<string[]>([]);
  const [switching, setSwitching] = useState(false);
  const [editingKey, setEditingKey] = useState(false);
  /** endpoint 切换后递增，让各 bucket 视图重新拉取 */
  const [epoch, setEpoch] = useState(0);

  const load = useCallback(async () => {
    setError('');
    try {
      const session = await api.session();
      setAuthed(session.authed);
      if (!session.authed) return;
      const s = await api.status();
      setStatus(s);
      if (!s.configured) return;
      const list = await api.buckets();
      setBuckets(list);
      setActive((current) => (list.some((b) => b.name === current) ? current : (list[0]?.name ?? '')));
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) setAuthed(false);
      else setError((err as Error).message);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!active) return;
    localStorage.setItem('oes-bucket', active);
    setOpened((list) => (list.includes(active) ? list : [...list, active]));
  }, [active]);

  const changeEndpoint = async (mode: EndpointMode) => {
    setSwitching(true);
    try {
      setStatus(await api.setEndpoint(mode));
      setBuckets(await api.buckets());
      setEpoch((n) => n + 1);
      setError('');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSwitching(false);
    }
  };

  /** 换了 AccessKey，能看到的 bucket 可能不同，所有视图重新开始 */
  const credentialsSaved = (next: StatusResponse) => {
    setStatus(next);
    setEditingKey(false);
    setBuckets(null);
    setOpened([]);
    setEpoch((n) => n + 1);
    void load();
  };

  if (authed === false) {
    return (
      <Login
        onDone={() => void load()}
      />
    );
  }

  return (
    <div className="flex h-full flex-col">
      <header className="flex h-13 shrink-0 items-center justify-between gap-4 border-b border-line px-4">
        <Logo />
        <div className="flex items-center gap-2">
          {status?.configured && status.accessKeyHint !== '演示数据' ? (
            <Button variant="ghost" size="sm" className="hidden font-mono text-[11px] text-faint md:inline-flex" title="更换 AccessKey" onClick={() => setEditingKey(true)}>
              <KeyRound size={12} />
              {status.accessKeyHint}
            </Button>
          ) : (
            status?.accessKeyHint && (
              <span className="hidden items-center gap-1.5 font-mono text-[11px] text-faint md:inline-flex">
                <KeyRound size={12} />
                {status.accessKeyHint}
              </span>
            )
          )}
          {status?.configured && <EndpointSwitch status={status} onChange={changeEndpoint} busy={switching} />}
          <IconButton label={theme === 'dark' ? '切换到浅色' : '切换到深色'} onClick={toggleTheme}>
            {theme === 'dark' ? <Sun size={15} /> : <Moon size={15} />}
          </IconButton>
        </div>
      </header>

      {status && !status.configured ? (
        <Setup status={status} onSaved={credentialsSaved} />
      ) : error ? (
        <Centered>
          <div className="max-w-md text-center">
            <p className="break-words text-danger">{error}</p>
            <p className="mt-2 text-xs text-faint">如果 AccessKey 没有列举 bucket 的权限，可以在 .env 里用 OSS_BUCKETS 直接指定。</p>
            <div className="mt-4 flex justify-center gap-2">
              <Button onClick={() => void load()}>
                <RefreshCw size={13} />
                重试
              </Button>
              {status?.configured && (
                <Button onClick={() => setEditingKey(true)}>
                  <KeyRound size={13} />
                  更换 AccessKey
                </Button>
              )}
            </div>
          </div>
        </Centered>
      ) : !buckets ? (
        <Centered>
          <Loader2 className="animate-spin text-dim" />
        </Centered>
      ) : buckets.length === 0 ? (
        <Centered>
          <p className="text-dim">这个账号下没有 bucket</p>
        </Centered>
      ) : (
        <>
          <nav role="tablist" aria-label="Bucket" className="flex shrink-0 items-end gap-1 overflow-x-auto border-b border-line px-3 pt-2">
            {buckets.map((b) => {
              const on = b.name === active;
              return (
                <button
                  key={b.name}
                  role="tab"
                  aria-selected={on}
                  aria-label={b.name}
                  onClick={() => setActive(b.name)}
                  title={b.endpoint}
                  className={cx(
                    'group relative -mb-px flex h-9 shrink-0 items-center gap-2 rounded-t-lg border border-b-0 px-3.5 text-[13px] transition-colors',
                    on ? 'border-line bg-panel font-medium text-fg' : 'border-transparent text-dim hover:bg-hover hover:text-fg',
                  )}
                >
                  {on && <span className="absolute inset-x-3 top-0 h-0.5 rounded-full bg-accent" />}
                  {b.name}
                  <span className="rounded bg-raised px-1.5 py-0.5 font-mono text-[10px] text-faint">{b.region.replace(/^oss-/, '')}</span>
                </button>
              );
            })}
          </nav>
          <main className="relative min-h-0 flex-1 bg-panel">
            {buckets
              .filter((b) => opened.includes(b.name))
              .map((b) => (
                <div key={b.name} role="tabpanel" className={cx('absolute inset-0', b.name !== active && 'hidden')}>
                  <BucketView bucket={b} epoch={epoch} active={b.name === active} />
                </div>
              ))}
          </main>
        </>
      )}

      {editingKey && status && (
        <Modal title="更换 AccessKey" width="max-w-md" onClose={() => setEditingKey(false)}>
          <CredentialsForm status={status} onSaved={credentialsSaved} onCancel={() => setEditingKey(false)} />
        </Modal>
      )}
    </div>
  );
}
