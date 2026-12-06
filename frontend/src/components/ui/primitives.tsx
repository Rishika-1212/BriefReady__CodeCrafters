import { forwardRef, useState, type ButtonHTMLAttributes, type HTMLAttributes, type KeyboardEvent, type ReactNode } from 'react';
import { AlertCircle, Check, HelpCircle, Loader2, Plus, Star, X } from 'lucide-react';
import { cn, hueFromString, initials } from '../../lib/utils';
import type { ItemStatus } from '../../types';

/* ───────── Button ───────── */

type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'butter' | 'danger' | 'soft';
type ButtonSize = 'sm' | 'md' | 'lg';

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  icon?: ReactNode;
  iconRight?: ReactNode;
}

const BUTTON_VARIANTS: Record<ButtonVariant, string> = {
  primary: 'bg-forest text-white hover:bg-forest-dark shadow-sm',
  secondary: 'border border-line bg-white text-ink hover:bg-sage',
  ghost: 'text-muted hover:bg-black/5 hover:text-ink',
  butter: 'bg-butter text-ink hover:bg-[#EFDCA6]',
  danger: 'bg-bad text-white hover:bg-[#BC372D]',
  soft: 'bg-forest-mist text-forest hover:bg-[#D6E3CE]',
};
const BUTTON_SIZES: Record<ButtonSize, string> = {
  sm: 'h-8 gap-1.5 rounded-lg px-3 text-xs',
  md: 'h-10 gap-2 rounded-xl px-4 text-sm',
  lg: 'h-12 gap-2 rounded-xl px-5 text-[15px]',
};

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'primary', size = 'md', loading, icon, iconRight, className, children, disabled, type = 'button', ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      disabled={disabled || loading}
      className={cn(
        'inline-flex select-none items-center justify-center whitespace-nowrap font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-55',
        BUTTON_VARIANTS[variant],
        BUTTON_SIZES[size],
        className,
      )}
      {...rest}
    >
      {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : icon}
      {children}
      {!loading && iconRight}
    </button>
  );
});

/* ───────── Card ───────── */

type CardTone = 'default' | 'sage' | 'sand' | 'blush' | 'forest';
const CARD_TONES: Record<CardTone, string> = {
  default: 'border-line bg-white/70',
  sage: 'border-[#E0E5D3] bg-sage',
  sand: 'border-[#EBE3D1] bg-sand',
  blush: 'border-[#F0D9D3] bg-blush',
  forest: 'border-forest bg-forest text-white',
};

export function Card({ tone = 'default', className, children, ...rest }: HTMLAttributes<HTMLDivElement> & { tone?: CardTone }) {
  return (
    <div className={cn('rounded-2xl border shadow-soft', CARD_TONES[tone], className)} {...rest}>
      {children}
    </div>
  );
}

/* ───────── Status visuals ───────── */

export const STATUS_META: Record<ItemStatus, { label: string; icon: typeof Check; solid: string; text: string; tint: string; border: string; underline: string }> = {
  confirmed: { label: 'Confirmed', icon: Check, solid: 'bg-ok', text: 'text-ok', tint: 'bg-sage', border: 'border-[#D5DEC6]', underline: '#2F8F5B' },
  unclear: { label: 'Unclear', icon: HelpCircle, solid: 'bg-warn', text: 'text-[#B86A0C]', tint: 'bg-[#FBF0DC]', border: 'border-[#F0DDB8]', underline: '#E58F2A' },
  missing: { label: 'Missing', icon: AlertCircle, solid: 'bg-bad', text: 'text-bad', tint: 'bg-blush', border: 'border-[#EFCFC8]', underline: '#D8453A' },
};

export function normalizeItemStatus(status: string | undefined, uiStatus?: string): ItemStatus {
  if (uiStatus === 'confirmed' || uiStatus === 'unclear' || uiStatus === 'missing') return uiStatus;
  if (status === 'confirmed' || status === 'unclear' || status === 'missing') return status;
  return 'unclear';
}

export function getStatusMeta(status: string | undefined, uiStatus?: string) {
  return STATUS_META[normalizeItemStatus(status, uiStatus)] ?? STATUS_META.unclear;
}

export function StatusIcon({ status, size = 'md' }: { status: ItemStatus | string; size?: 'sm' | 'md' | 'lg' }) {
  const { icon: Icon, solid } = getStatusMeta(status);
  const dim = size === 'lg' ? 'h-10 w-10' : size === 'md' ? 'h-7 w-7' : 'h-5 w-5';
  const ic = size === 'lg' ? 'h-5 w-5' : size === 'md' ? 'h-4 w-4' : 'h-3 w-3';
  return (
    <span className={cn('inline-flex shrink-0 items-center justify-center rounded-full text-white', solid, dim)}>
      <Icon className={ic} strokeWidth={2.6} />
    </span>
  );
}

export function StatusBadge({ status, count }: { status: ItemStatus | string; count?: number }) {
  const m = getStatusMeta(status);
  return (
    <span className={cn('inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-semibold', m.tint, m.border, m.text)}>
      <span className={cn('h-1.5 w-1.5 rounded-full', m.solid)} />
      {count !== undefined ? `${count} ` : ''}
      {m.label}
    </span>
  );
}

/* ───────── Pill ───────── */

type PillTone = 'neutral' | 'green' | 'amber' | 'coral' | 'sand' | 'dark';
const PILL_TONES: Record<PillTone, string> = {
  neutral: 'bg-white text-muted border-line',
  green: 'bg-forest-mist text-forest border-[#CFDDC6]',
  amber: 'bg-[#FBF0DC] text-[#9A5A08] border-[#F0DDB8]',
  coral: 'bg-blush text-bad border-[#EFCFC8]',
  sand: 'bg-sand text-[#6B5B34] border-[#E6DAC0]',
  dark: 'bg-forest text-white border-forest',
};

export function Pill({ tone = 'neutral', className, children, ...rest }: HTMLAttributes<HTMLSpanElement> & { tone?: PillTone }) {
  return (
    <span className={cn('inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-[11px] font-semibold', PILL_TONES[tone], className)} {...rest}>
      {children}
    </span>
  );
}

/* ───────── Avatar ───────── */

export function Avatar({ name, size = 36, className }: { name: string; size?: number; className?: string }) {
  const hue = hueFromString(name);
  return (
    <span
      className={cn('inline-flex shrink-0 items-center justify-center rounded-full font-semibold text-white', className)}
      style={{ width: size, height: size, fontSize: size * 0.38, background: `hsl(${hue} 28% 34%)` }}
      aria-hidden
    >
      {initials(name)}
    </span>
  );
}

/* ───────── Spinner / Empty / Skeleton ───────── */

export function Spinner({ className }: { className?: string }) {
  return <Loader2 className={cn('h-5 w-5 animate-spin text-forest', className)} />;
}

export function LoadingBlock({ label = 'Loading…' }: { label?: string }) {
  return (
    <div className="flex items-center justify-center gap-3 py-16 text-sm text-muted">
      <Spinner />
      {label}
    </div>
  );
}

export function EmptyState({ icon, title, body, action }: { icon?: ReactNode; title: string; body?: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center rounded-2xl border border-dashed border-[#D8D5C7] bg-white/40 px-6 py-12 text-center">
      {icon && <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-sage text-forest">{icon}</div>}
      <p className="font-display text-xl font-semibold text-ink">{title}</p>
      {body && <p className="mt-1.5 max-w-sm text-sm text-muted">{body}</p>}
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}

export function ErrorNotice({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="flex items-center justify-between gap-3 rounded-xl border border-[#EFCFC8] bg-blush px-4 py-3 text-sm text-bad">
      <span>{message}</span>
      {onRetry && (
        <Button variant="secondary" size="sm" onClick={onRetry}>
          Try again
        </Button>
      )}
    </div>
  );
}

/* ───────── Form bits ───────── */

export function Field({ label, hint, error, children }: { label: string; hint?: string; error?: string | null; children: ReactNode }) {
  return (
    <label className="block">
      <span className="label">{label}</span>
      {children}
      {hint && !error && <span className="mt-1 block text-xs text-muted-soft">{hint}</span>}
      {error && <span className="mt-1 block text-xs font-medium text-bad">{error}</span>}
    </label>
  );
}

export function Segmented<T extends string>({
  value,
  onChange,
  options,
  size = 'md',
  label,
}: {
  value: T;
  onChange: (v: T) => void;
  options: Array<{ value: T; label: string; count?: number }>;
  size?: 'sm' | 'md';
  label?: string;
}) {
  return (
    <div role="tablist" aria-label={label} className="inline-flex rounded-xl border border-line bg-white/80 p-0.5">
      {options.map((o) => (
        <button
          key={o.value}
          role="tab"
          aria-selected={value === o.value}
          onClick={() => onChange(o.value)}
          className={cn(
            'rounded-[10px] font-semibold transition-colors',
            size === 'sm' ? 'px-2.5 py-1 text-[11px]' : 'px-3.5 py-1.5 text-xs',
            value === o.value ? 'bg-forest text-white shadow-sm' : 'text-muted hover:text-ink',
          )}
        >
          {o.label}
          {o.count !== undefined && <span className={cn('ml-1.5', value === o.value ? 'text-white/70' : 'text-muted-soft')}>{o.count}</span>}
        </button>
      ))}
    </div>
  );
}

export function Switch({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={cn('relative h-6 w-11 shrink-0 rounded-full transition-colors', checked ? 'bg-forest' : 'bg-[#D3D0C3]')}
    >
      <span className={cn('absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all', checked ? 'left-[22px]' : 'left-0.5')} />
    </button>
  );
}

export function Stars({ value, onChange, size = 20 }: { value: number; onChange?: (v: number) => void; size?: number }) {
  const [hover, setHover] = useState(0);
  const shown = hover || value;
  return (
    <div className="inline-flex items-center gap-0.5" role={onChange ? 'radiogroup' : 'img'} aria-label={`${value} out of 5 stars`}>
      {[1, 2, 3, 4, 5].map((n) => {
        const filled = n <= Math.round(shown);
        const star = <Star width={size} height={size} className={cn(filled ? 'fill-[#E8A93A] text-[#E8A93A]' : 'text-[#CFCBBB]')} />;
        return onChange ? (
          <button key={n} type="button" role="radio" aria-checked={n === value} aria-label={`${n} star${n > 1 ? 's' : ''}`} onMouseEnter={() => setHover(n)} onMouseLeave={() => setHover(0)} onClick={() => onChange(n)}>
            {star}
          </button>
        ) : (
          <span key={n}>{star}</span>
        );
      })}
    </div>
  );
}

export function TagInput({ value, onChange, suggestions = [], placeholder = 'Add a skill and press Enter' }: { value: string[]; onChange: (v: string[]) => void; suggestions?: string[]; placeholder?: string }) {
  const [draft, setDraft] = useState('');
  const add = (raw: string) => {
    const tag = raw.trim();
    if (!tag || value.some((v) => v.toLowerCase() === tag.toLowerCase())) return;
    onChange([...value, tag]);
    setDraft('');
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault();
      add(draft);
    } else if (e.key === 'Backspace' && !draft && value.length > 0) {
      onChange(value.slice(0, -1));
    }
  };
  const open = suggestions.filter((s) => !value.some((v) => v.toLowerCase() === s.toLowerCase())).slice(0, 8);
  return (
    <div>
      <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-line bg-white/90 p-2 focus-within:border-forest focus-within:ring-2 focus-within:ring-forest/15">
        {value.map((t) => (
          <span key={t} className="inline-flex items-center gap-1 rounded-full bg-forest-mist px-2.5 py-1 text-xs font-semibold text-forest">
            {t}
            <button type="button" aria-label={`Remove ${t}`} onClick={() => onChange(value.filter((v) => v !== t))}>
              <X className="h-3 w-3" />
            </button>
          </span>
        ))}
        <input value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={onKey} onBlur={() => add(draft)} placeholder={value.length === 0 ? placeholder : ''} className="min-w-[120px] flex-1 bg-transparent px-1 py-1 text-sm outline-none placeholder:text-muted-soft" />
      </div>
      {open.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {open.map((s) => (
            <button key={s} type="button" onClick={() => add(s)} className="inline-flex items-center gap-1 rounded-full border border-line bg-white px-2.5 py-1 text-xs text-muted hover:border-forest hover:text-forest">
              <Plus className="h-3 w-3" />
              {s}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
