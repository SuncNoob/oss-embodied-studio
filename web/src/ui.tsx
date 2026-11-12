import { Check, Minus, X } from 'lucide-react';
import { useEffect } from 'react';
import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode } from 'react';
import { cx } from './lib';

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'ghost' | 'outline' | 'danger';
  size?: 'sm' | 'md';
};

export function Button({ variant = 'outline', size = 'md', className, ...props }: ButtonProps) {
  return (
    <button
      type="button"
      {...props}
      className={cx(
        'inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg font-medium whitespace-nowrap transition-colors disabled:pointer-events-none disabled:opacity-40',
        size === 'sm' ? 'h-7 px-2.5 text-xs' : 'h-8 px-3 text-[13px]',
        variant === 'primary' && 'bg-accent text-accent-ink hover:brightness-110',
        variant === 'outline' && 'border border-line bg-panel text-fg hover:bg-hover',
        variant === 'ghost' && 'text-dim hover:bg-hover hover:text-fg',
        variant === 'danger' && 'bg-danger text-white hover:brightness-110',
        className,
      )}
    />
  );
}

export function IconButton({ label, className, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      {...props}
      className={cx(
        'inline-flex size-7 shrink-0 items-center justify-center rounded-md text-dim transition-colors hover:bg-hover hover:text-fg disabled:opacity-40',
        className,
      )}
    />
  );
}

export function Input({ className, mono, ...props }: InputHTMLAttributes<HTMLInputElement> & { mono?: boolean }) {
  return (
    <input
      {...props}
      className={cx(
        'h-8 w-full min-w-0 rounded-lg border border-line bg-bg px-2.5 text-[13px] text-fg transition-colors placeholder:text-faint hover:border-faint focus:border-accent focus:outline-none',
        mono && 'font-mono text-xs',
        className,
      )}
    />
  );
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
}: {
  value: T;
  options: { value: T; label: ReactNode; title?: string }[];
  onChange: (value: T) => void;
  label: string;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex h-8 shrink-0 rounded-lg border border-line bg-bg p-0.5">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          title={o.title}
          onClick={() => onChange(o.value)}
          className={cx(
            'inline-flex items-center gap-1.5 rounded-md px-2.5 text-xs font-medium whitespace-nowrap transition-colors',
            o.value === value ? 'bg-raised text-fg shadow-sm ring-1 ring-line' : 'text-dim hover:text-fg',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Checkbox({
  checked,
  indeterminate,
  onChange,
  label,
}: {
  checked: boolean;
  indeterminate?: boolean;
  onChange: (checked: boolean, event: React.MouseEvent) => void;
  label: string;
}) {
  const on = checked || indeterminate;
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={indeterminate ? 'mixed' : checked}
      aria-label={label}
      onClick={(e) => {
        e.stopPropagation();
        onChange(!checked, e);
      }}
      className={cx(
        'inline-flex size-4 shrink-0 items-center justify-center rounded-[5px] border transition-colors',
        on ? 'border-accent bg-accent text-accent-ink' : 'border-faint/70 bg-transparent hover:border-dim',
      )}
    >
      {indeterminate ? <Minus size={11} strokeWidth={3.5} /> : checked ? <Check size={11} strokeWidth={3.5} /> : null}
    </button>
  );
}

export function TagChip({ k, v, onRemove, muted }: { k: string; v: string; onRemove?: () => void; muted?: boolean }) {
  return (
    <span
      className={cx(
        'inline-flex h-5 max-w-44 shrink-0 items-center rounded-md border px-1.5 font-mono text-[11px] leading-none',
        muted ? 'border-line text-faint line-through' : 'border-line bg-raised text-dim',
      )}
      title={`${k}=${v}`}
    >
      <span className="truncate">
        <span className={muted ? undefined : 'text-accent'}>{k}</span>
        <span className="text-faint">=</span>
        {v}
      </span>
      {onRemove && (
        <button type="button" aria-label={`移除 ${k}`} onClick={onRemove} className="-mr-0.5 ml-1 text-faint hover:text-danger">
          <X size={11} />
        </button>
      )}
    </span>
  );
}

function useEscape(onClose: () => void) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
}

export function Modal({
  title,
  onClose,
  children,
  footer,
  width = 'max-w-xl',
}: {
  title: ReactNode;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  width?: string;
}) {
  useEscape(onClose);
  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={onClose} />
      <div
        role="dialog"
        aria-modal="true"
        className={cx(
          'relative flex max-h-[86vh] w-full animate-rise flex-col rounded-2xl border border-line bg-panel shadow-[var(--shadow)]',
          width,
        )}
      >
        <header className="flex items-center justify-between border-b border-line px-5 py-3.5">
          <h2 className="text-sm font-semibold">{title}</h2>
          <IconButton label="关闭" onClick={onClose}>
            <X size={15} />
          </IconButton>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">{children}</div>
        {footer && <footer className="flex items-center justify-end gap-2 border-t border-line px-5 py-3">{footer}</footer>}
      </div>
    </div>
  );
}

export function Drawer({
  title,
  onClose,
  children,
  footer,
}: {
  title: ReactNode;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
}) {
  useEscape(onClose);
  return (
    <div className="fixed inset-0 z-40 flex justify-end">
      <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={onClose} />
      <div
        role="dialog"
        aria-modal="true"
        className="relative flex h-full w-[min(1180px,94vw)] animate-slide flex-col border-l border-line bg-panel shadow-[var(--shadow)]"
      >
        <header className="flex items-center justify-between border-b border-line px-5 py-3.5">
          <h2 className="text-sm font-semibold">{title}</h2>
          <IconButton label="关闭" onClick={onClose}>
            <X size={15} />
          </IconButton>
        </header>
        <div className="flex min-h-0 flex-1">{children}</div>
        {footer && <footer className="flex items-center gap-3 border-t border-line px-5 py-3">{footer}</footer>}
      </div>
    </div>
  );
}

export function Label({ children }: { children: ReactNode }) {
  return <div className="mb-1.5 text-[11px] font-medium tracking-wide text-faint uppercase">{children}</div>;
}
