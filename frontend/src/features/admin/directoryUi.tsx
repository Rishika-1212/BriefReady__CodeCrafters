import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { ArrowLeft, ChevronLeft, ChevronRight, Database, Search as SearchIcon } from 'lucide-react';
import { Avatar, Button, Card, EmptyState, Pill } from '../../components/ui/primitives';
import { getApiMode, subscribeApiMode } from '../../lib/api';
import { useDebounced } from '../../lib/hooks';
import { formatINR } from '../../lib/utils';
import type { AdminDisputeRef, AdminProjectDispute, AdminUserReport, AdminWarning } from '../../types';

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

export function StatTile({ label, value, tone = 'default', hint }: { label: string; value: ReactNode; tone?: 'default' | 'sage' | 'blush'; hint?: string }) {
  return (
    <Card tone={tone} className="px-4 py-3">
      <p className="text-[11px] font-semibold uppercase tracking-wide text-muted">{label}</p>
      <p className="mt-1 font-display text-2xl font-bold text-ink">{value}</p>
      {hint && <p className="mt-0.5 text-[11px] text-muted">{hint}</p>}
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

/** "2 open · 1 resolved" caption under the Disputed tile (distinct projects, not dispute rows). */
export function disputeHint(s: { disputes_open?: number; disputes_resolved?: number }): string | undefined {
  const open = s.disputes_open ?? 0;
  const resolved = s.disputes_resolved ?? 0;
  return open + resolved === 0 ? undefined : `${open} open · ${resolved} resolved`;
}

const shortId = (id: string) => id.slice(0, 8);

/** Project title with its ID and the two parties, used by both profile pages' project tables. */
export function ProjectCell({ id, title, client, freelancer }: { id: string; title: string; client?: string | null; freelancer?: string | null }) {
  return (
    <>
      <p className="font-medium text-ink">{title}</p>
      <p className="mt-0.5 text-[11px] text-muted-soft">
        ID <span className="font-mono">{shortId(id)}</span>
        {client ? <> · Client: {client}</> : null}
        {freelancer ? <> · Freelancer: {freelancer}</> : null}
      </p>
    </>
  );
}

/** Status badge for a project row: shows a "Disputed" badge while a dispute is active, and the dispute history otherwise. */
export function ProjectDisputeNote({ p }: { p: AdminProjectDispute }) {
  if (!p.dispute_id && !p.is_disputed) return null;
  const open = Boolean(p.is_disputed);
  return (
    <div className="mt-1.5 max-w-[260px] space-y-1">
      <div className="flex flex-wrap items-center gap-1.5">
        {open ? <Pill tone="coral">Disputed</Pill> : <Pill tone="green">Dispute resolved</Pill>}
        {(p.disputes_total ?? 0) > 1 && <span className="text-[11px] text-muted">{p.disputes_total} disputes</span>}
      </div>
      {p.dispute_raised_at && <p className="text-[11px] text-muted-soft">Raised {fmtDate(p.dispute_raised_at)}</p>}
      {p.dispute_reason && <p className="line-clamp-3 text-[12px] text-muted">{p.dispute_reason}</p>}
      {!open && p.dispute_resolution && <p className="text-[11px] text-muted-soft">Resolution: {p.dispute_resolution}</p>}
    </div>
  );
}

/** Project disputes involving the user: raised by them or against them, open ones first. */
export function DisputeHistory({ disputes }: { disputes: AdminDisputeRef[] }) {
  return (
    <div className="space-y-2">
      {disputes.map((d) => (
        <Card key={d.id} className="p-4">
          <div className="flex flex-wrap items-center gap-2">
            <StatusPill status={d.status} />
            {d.direction && (
              <Pill tone={d.direction === 'raised_by_user' ? 'sand' : 'coral'}>
                {d.direction === 'raised_by_user' ? 'Raised by this user' : 'Raised against this user'}
              </Pill>
            )}
            <span className="font-medium text-ink">{d.ticket_title}</span>
            <span className="text-xs text-muted-soft">· ID <span className="font-mono">{shortId(d.ticket_id)}</span> · {fmtDate(d.created_at)}</span>
          </div>
          <p className="mt-1 text-xs text-muted">
            {d.raised_by_name ? `Raised by ${d.raised_by_name}${d.raised_by_role ? ` (${d.raised_by_role})` : ''}` : null}
            {d.other_party_name ? ` · Other party: ${d.other_party_name}` : null}
            {d.status === 'resolved' && d.resolution ? ` · Resolution: ${d.resolution}${d.resolved_at ? ` on ${fmtDate(d.resolved_at)}` : ''}` : null}
          </p>
          <p className="mt-2 text-sm text-muted">{d.reason}</p>
        </Card>
      ))}
      <Link to="/admin/disputes" className="inline-block text-sm font-semibold text-forest hover:underline">Open the dispute queue</Link>
    </div>
  );
}

/** Warnings issued to a user (or, with `showRecipient`, to anyone), newest first. */
export function WarningHistory({ warnings, showRecipient = false }: { warnings: AdminWarning[]; showRecipient?: boolean }) {
  return (
    <div className="space-y-2">
      {warnings.map((w) => (
        <Card key={w.id} className="p-4">
          <div className="flex flex-wrap items-center gap-2">
            {w.is_read ? <Pill tone="green">Read</Pill> : <Pill tone="amber">Unread</Pill>}
            <span className="font-medium text-ink">{w.title}</span>
            <span className="text-xs text-muted-soft">· {fmtDate(w.created_at)}</span>
          </div>
          <p className="mt-1 text-xs text-muted">
            {showRecipient && <>To <strong className="text-ink">{w.user_name ?? 'Unknown'}</strong>{w.user_role ? ` (${w.user_role})` : ''} · </>}
            Issued by {w.issued_by_name ?? 'an admin'}
            {w.source_kind ? ` · ${w.source_kind === 'general' ? 'Report' : 'Dispute'} #${(w.report_id ?? w.dispute_id ?? '').slice(0, 8)}` : ''}
            {w.ticket_title ? ` · Project: ${w.ticket_title}` : ''}
            {w.is_read && w.read_at ? ` · Read ${fmtDate(w.read_at)}` : ''}
          </p>
          <p className="mt-2 whitespace-pre-line text-sm text-muted">{w.message}</p>
          {w.admin_note && <p className="mt-2 rounded-lg bg-sand px-3 py-2 text-xs text-muted"><strong>Internal note:</strong> {w.admin_note}</p>}
        </Card>
      ))}
    </div>
  );
}

/** General reports (never counted as disputed projects) the user submitted or received. */
export function UserReports({ reports }: { reports: AdminUserReport[] }) {
  return (
    <div className="space-y-2">
      {reports.map((r) => (
        <Card key={r.id} className="p-4">
          <div className="flex flex-wrap items-center gap-2">
            <Pill tone={r.direction === 'received' ? 'coral' : 'sand'}>{r.direction === 'received' ? 'Received (against this user)' : 'Submitted by this user'}</Pill>
            <StatusPill status={r.status} />
            <span className="text-sm font-medium text-ink">{r.category}</span>
            <span className="text-xs text-muted-soft">· ID <span className="font-mono">{shortId(r.id)}</span> · {fmtDate(r.created_at)}</span>
          </div>
          <p className="mt-1 text-xs text-muted">
            {r.reporter_name ?? 'Unknown'}{r.reporter_role ? ` (${r.reporter_role})` : ''} reported {r.reported_name ?? 'Unknown'}{r.reported_role ? ` (${r.reported_role})` : ''}
            {r.ticket_id ? ` · Related project: ${r.ticket_title ?? shortId(r.ticket_id)}` : ' · No project associated'}
          </p>
          <p className="mt-2 text-sm text-muted">{r.reason}</p>
        </Card>
      ))}
    </div>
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
