import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { ArrowLeft, ChevronLeft, ChevronRight, Database, Search as SearchIcon } from 'lucide-react';
import { Avatar, Button, Card, EmptyState, Pill } from '../../components/ui/primitives';
import { getApiMode, subscribeApiMode } from '../../lib/api';
import { useDebounced } from '../../lib/hooks';
import { formatINR } from '../../lib/utils';

/* Shared building blocks for the admin Clients / Freelancers directory pages. */

export const PAGE_SIZE = 24;

export function useIsLiveApi(): boolean {
  return useSyncExternalStore(subscribeApiMode, getApiMode, getApiMode) === 'live';
}

/** Search text + page kept in the URL so Back from a detail page restores the list. */
export function useDirectoryQuery() {
  const [params, setParams] = useSearchParams();
  const q = (params.get('q') ?? '').trim();
  const page = Math.max(1, Math.floor(Number(params.get('page'))) || 1);
  const [draft, setDraft] = useState(q);
  const debounced = useDebounced(draft, 300).trim();

  useEffect(() => {
    if (debounced !== q) setParams(debounced ? { q: debounced } : {}, { replace: true });
    // Only react to typing; URL-driven changes are read directly above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debounced]);

  const setPage = (next: number) => {
    const sp = new URLSearchParams(params);
    if (next > 1) sp.set('page', String(next));
    else sp.delete('page');
    setParams(sp);
  };
  return { q, page, draft, setDraft, setPage };
}

export function fmtDate(iso: string | null | undefined): string {
  if (!iso) return 'Not available';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? 'Not available' : d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
}

export function ratingLabel(rating: number | null, reviews: number): string {
  return rating === null || reviews === 0 ? 'No reviews' : `${rating.toFixed(1)} ★`;
}

/** 404s and malformed ids both mean "no such person" to the admin. */
export function isNotFound(error: string): boolean {
  return /not found|valid uuid/i.test(error);
}

export function fmtMoney(v: number | string | null | undefined): string {
  if (v === null || v === undefined || v === '') return 'Not set';
  const n = Number(v);
  return Number.isFinite(n) ? formatINR(n) : 'Not set';
}

/** Profile image when a usable URL loads; otherwise the existing initials avatar. */
export function PersonAvatar({ name, url, size = 44 }: { name: string; url: string | null | undefined; size?: number }) {
  const [failed, setFailed] = useState(false);
  if (url && /^https?:\/\//i.test(url) && !failed) {
    return (
      <img
        src={url}
        alt=""
        width={size}
        height={size}
        loading="lazy"
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
        className="shrink-0 rounded-full border border-line object-cover"
        style={{ width: size, height: size }}
      />
    );
  }
  return <Avatar name={name} size={size} className="!bg-forest" />;
}

export function AdminHeader({ icon, title, subtitle, actions }: { icon: ReactNode; title: string; subtitle: string; actions?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="flex items-center gap-2 font-display text-2xl font-bold text-ink">
          {icon}
          {title}
        </h1>
        <p className="mt-1 text-sm text-muted">{subtitle}</p>
      </div>
      {actions}
    </div>
  );
}

export function SearchBox({ value, onChange, label }: { value: string; onChange: (v: string) => void; label: string }) {
  return (
    <div className="relative w-full sm:max-w-sm">
      <SearchIcon className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-soft" />
      <input className="field !pl-10" type="search" placeholder="Search by name or email" aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} />
    </div>
  );
}

export function Pager({ page, total, pageSize, onPage }: { page: number; total: number; pageSize: number; onPage: (p: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (pages <= 1) return null;
  return (
    <nav className="flex items-center justify-between gap-3 pt-2 text-sm text-muted" aria-label="Pagination">
      <span>
        Page {page} of {pages}
      </span>
      <div className="flex gap-2">
        <Button size="sm" variant="secondary" disabled={page <= 1} onClick={() => onPage(page - 1)} icon={<ChevronLeft className="h-4 w-4" />}>
          Previous
        </Button>
        <Button size="sm" variant="secondary" disabled={page >= pages} onClick={() => onPage(page + 1)} icon={<ChevronRight className="h-4 w-4" />}>
          Next
        </Button>
      </div>
    </nav>
  );
}

export function StatTile({ label, value, tone = 'default' }: { label: string; value: ReactNode; tone?: 'default' | 'sage' | 'blush' }) {
  return (
    <Card tone={tone} className="px-4 py-3">
      <p className="text-[11px] font-semibold uppercase tracking-wide text-muted">{label}</p>
      <p className="mt-1 font-display text-2xl font-bold text-ink">{value}</p>
    </Card>
  );
}

export function MiniStat({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="min-w-0">
      <p className="text-base font-bold text-ink">{value}</p>
      <p className="truncate text-[11px] text-muted">{label}</p>
    </div>
  );
}

const STATUS_TONE: Record<string, 'green' | 'amber' | 'coral' | 'sand' | 'neutral'> = {
  completed: 'green',
  accepted: 'green',
  resolved: 'green',
  active: 'amber',
  open: 'amber',
  assigned: 'amber',
  in_progress: 'amber',
  delivered: 'amber',
  pending: 'amber',
  disputed: 'coral',
  cancelled: 'coral',
  rejected: 'coral',
  draft: 'sand',
  archived: 'sand',
  withdrawn: 'sand',
};

export function StatusPill({ status }: { status: string | null | undefined }) {
  if (!status) return <Pill>Unknown</Pill>;
  const label = status.replace(/_/g, ' ');
  return <Pill tone={STATUS_TONE[status] ?? 'neutral'} className="capitalize">{label}</Pill>;
}

export function Section({ title, count, children }: { title: string; count?: number; children: ReactNode }) {
  return (
    <section className="space-y-3">
      <h2 className="flex items-center gap-2 font-sans text-lg font-bold text-ink">
        {title}
        {count !== undefined && <Pill>{count}</Pill>}
      </h2>
      {children}
    </section>
  );
}

export function NoneYet({ text }: { text: string }) {
  return <p className="rounded-xl border border-dashed border-line bg-white/40 px-4 py-5 text-center text-sm text-muted">{text}</p>;
}

export function LiveOnlyNotice() {
  return (
    <EmptyState
      icon={<Database className="h-6 w-6" />}
      title="Live data only"
      body="The client and freelancer directory reads real accounts from the backend. Demo mode has no registered users to show."
    />
  );
}

/** Back link that returns to the list with its previous search and page. */
export function BackLink({ to, label }: { to: string; label: string }) {
  const location = useLocation();
  const from = (location.state as { from?: string } | null)?.from;
  return (
    <Link to={from && from.startsWith(to) ? from : to} className="inline-flex items-center gap-1.5 text-sm font-semibold text-forest hover:underline">
      <ArrowLeft className="h-4 w-4" />
      {label}
    </Link>
  );
}

export function PersonCardLink({ to, children, label }: { to: string; children: ReactNode; label: string }) {
  const location = useLocation();
  return (
    <Link
      to={to}
      state={{ from: `${location.pathname}${location.search}` }}
      aria-label={label}
      className="block h-full rounded-2xl focus:outline-none focus-visible:ring-2 focus-visible:ring-forest/40"
    >
      <Card className="h-full p-4 transition-colors hover:border-forest/40 hover:bg-white">{children}</Card>
    </Link>
  );
}
