import { useState } from 'react';
import { CheckCircle2, Gavel, ShieldAlert } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { api, errorMessage, getApiMode } from '../../lib/api';
import { useAsync } from '../../lib/hooks';
import { formatDate } from '../../lib/utils';
import { Modal } from '../../components/ui/overlays';
import { Button, Card, EmptyState, ErrorNotice, Field, LoadingBlock, Pill } from '../../components/ui/primitives';
import { useToast } from '../../components/ui/Toast';
import { IssueWarningModal, canIssueWarning } from './IssueWarningModal';
import type { Dispute, DisputeResolution, ReportStatus } from '../../types';

const RESOLUTION_LABELS: Record<DisputeResolution, string> = {
  resume: 'Resume Project (In Progress)',
  complete: 'Complete Project (Award Freelancer)',
  cancel: 'Cancel Ticket (Refund / Close)',
};

const REPORT_STATUS_LABEL: Record<ReportStatus, string> = {
  open: 'open',
  under_review: 'under review',
  resolved: 'resolved',
  dismissed: 'dismissed',
};
const REPORT_STATUS_TONE: Record<ReportStatus, 'amber' | 'green' | 'neutral' | 'sand'> = {
  open: 'amber',
  under_review: 'sand',
  resolved: 'green',
  dismissed: 'neutral',
};
const roleText = (r?: string | null) => (r ? r.charAt(0).toUpperCase() + r.slice(1) : '');

export default function AdminDisputesPage() {
  const { user, viewRole } = useAuth();
  const toast = useToast();
  const [filter, setFilter] = useState<'open' | 'resolved' | 'all'>('open');
  const canAccess = user?.role === 'admin' || (getApiMode() === 'demo' && viewRole === 'admin');
  const { data, loading, error, reload } = useAsync(
    () => (canAccess ? api.admin.disputes(filter === 'all' ? undefined : filter) : Promise.resolve([])),
    [filter, canAccess],
  );
  const [selected, setSelected] = useState<Dispute | null>(null);
  const [review, setReview] = useState<Dispute | null>(null);
  const [warnTarget, setWarnTarget] = useState<Dispute | null>(null);
  const [reviewNotes, setReviewNotes] = useState('');
  const [resolution, setResolution] = useState<DisputeResolution>('resume');
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);

  if (!canAccess) {
    return (
      <div className="mx-auto max-w-3xl p-6">
        <EmptyState
          icon={<ShieldAlert className="h-8 w-8 text-warn" />}
          title="Admin access required"
          body="Only platform administrators can review and resolve project disputes."
        />
      </div>
    );
  }

  const handleResolve = async () => {
    if (!selected) return;
    if (note.trim().length < 5) {
      toast.error('Please enter a brief resolution note.');
      return;
    }
    setSaving(true);
    try {
      await api.admin.resolveDispute(selected.id, resolution, note.trim());
      toast.success('Dispute resolved.');
      setSelected(null);
      setNote('');
      reload();
    } catch (e) {
      toast.error(errorMessage(e, 'Could not resolve dispute.'));
    } finally {
      setSaving(false);
    }
  };

  const openReview = (d: Dispute) => {
    setReview(d);
    setReviewNotes(d.admin_notes ?? '');
  };

  const saveReview = async (status?: 'under_review' | 'resolved' | 'dismissed') => {
    if (!review) return;
    setSaving(true);
    try {
      await api.admin.reviewReport(review.id, { ...(status ? { status } : {}), admin_notes: reviewNotes.trim() });
      toast.success(status === 'resolved' ? 'Report resolved.' : status === 'dismissed' ? 'Report dismissed.' : status === 'under_review' ? 'Marked as under review.' : 'Notes saved.');
      setReview(null);
      reload();
    } catch (e) {
      toast.error(errorMessage(e, 'Could not update the report.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="mx-auto max-w-4xl space-y-5 p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 font-display text-2xl font-bold text-ink">
            <Gavel className="h-6 w-6 text-forest" />
            Dispute Resolution
          </h1>
          <p className="mt-1 text-sm text-muted">
            Review escalated project disputes and reports from clients and freelancers.
          </p>
        </div>
        <div className="flex gap-1.5 rounded-xl border border-line bg-surface p-1">
          {(['open', 'resolved', 'all'] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => setFilter(tab)}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold capitalize transition-colors ${
                filter === tab ? 'bg-forest text-white' : 'text-muted hover:text-ink'
              }`}
            >
              {tab}
            </button>
          ))}
        </div>
      </div>

      {loading && <LoadingBlock label="Loading disputes…" />}
      {error && <ErrorNotice message={error} onRetry={reload} />}
      {!loading && !error && (!data || data.length === 0) && (
        <EmptyState
          icon={<CheckCircle2 className="h-8 w-8 text-ok" />}
          title="No disputes in this queue"
          body="All active projects are running smoothly."
        />
      )}

      <div className="space-y-3">
        {(data ?? []).map((d) => {
          const general = d.kind === 'general';
          const finished = d.status === 'resolved' || d.status === 'dismissed';
          return (
            <Card key={d.id} className="p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Pill tone={general ? REPORT_STATUS_TONE[d.status] : d.status === 'open' ? 'amber' : 'green'}>
                      {REPORT_STATUS_LABEL[d.status]}
                    </Pill>
                    <Pill tone={general ? 'sand' : 'dark'}>{general ? 'General Report' : 'Project Dispute'}</Pill>
                    <span className="text-xs text-muted-soft">#{d.id.slice(0, 8)}</span>
                    <span className="text-xs text-muted-soft">· {formatDate(d.created_at)}</span>
                  </div>
                  {(d.reporter_name || d.reported_name) && (
                    <p className="mt-2 text-sm text-ink">
                      <strong>{d.reporter_name ?? 'Unknown'}</strong>
                      {d.reporter_role && <span className="text-muted"> ({roleText(d.reporter_role)})</span>}
                      <span className="text-muted"> reported </span>
                      <strong>{d.reported_name ?? 'Unknown'}</strong>
                      {d.reported_role && <span className="text-muted"> ({roleText(d.reported_role)})</span>}
                    </p>
                  )}
                  <p className="mt-1 text-xs text-muted">
                    Project: {d.ticket_id ? d.ticket_title ?? `Ticket ${d.ticket_id.slice(0, 8)}` : 'No project associated'}
                  </p>
                  <p className="mt-2 whitespace-pre-line text-sm text-ink">{d.reason}</p>
                  {d.resolution && (
                    <p className="mt-2 text-xs text-muted">
                      <strong>Resolution:</strong> {RESOLUTION_LABELS[d.resolution]} — {d.resolution_note}
                    </p>
                  )}
                  {general && d.admin_notes && (
                    <p className="mt-2 rounded-lg bg-sand px-3 py-2 text-xs text-muted">
                      <strong>Internal notes:</strong> {d.admin_notes}
                    </p>
                  )}
                </div>
                <div className="flex flex-col items-stretch gap-2">
                  {general ? (
                    <Button size="sm" variant={finished ? 'secondary' : 'primary'} onClick={() => openReview(d)}>
                      {finished ? 'View' : 'Review'}
                    </Button>
                  ) : (
                    d.status === 'open' && (
                      <Button size="sm" onClick={() => setSelected(d)}>
                        Resolve
                      </Button>
                    )
                  )}
                  {canIssueWarning(d) && (
                    <Button size="sm" variant="secondary" icon={<ShieldAlert className="h-3.5 w-3.5" />} onClick={() => setWarnTarget(d)}>
                      Issue Warning
                    </Button>
                  )}
                </div>
              </div>
            </Card>
          );
        })}
      </div>

      <IssueWarningModal dispute={warnTarget} onClose={() => setWarnTarget(null)} />

      <Modal
        open={Boolean(review)}
        onClose={() => setReview(null)}
        title="Review report"
        subtitle={review ? `${review.reporter_name ?? 'Unknown'} → ${review.reported_name ?? 'Unknown'}` : undefined}
        footer={
          review && (
            <div className="flex flex-wrap justify-end gap-2">
              <Button variant="ghost" onClick={() => setReview(null)}>Close</Button>
              {canIssueWarning(review) && (
                <Button variant="secondary" icon={<ShieldAlert className="h-3.5 w-3.5" />} onClick={() => { setWarnTarget(review); setReview(null); }}>Issue Warning</Button>
              )}
              <Button variant="secondary" loading={saving} onClick={() => void saveReview()}>Save notes</Button>
              {review.status === 'open' && (
                <Button variant="secondary" loading={saving} onClick={() => void saveReview('under_review')}>Mark under review</Button>
              )}
              {(review.status === 'open' || review.status === 'under_review') && (
                <>
                  <Button variant="danger" loading={saving} onClick={() => void saveReview('dismissed')}>Dismiss</Button>
                  <Button loading={saving} onClick={() => void saveReview('resolved')}>Resolve</Button>
                </>
              )}
            </div>
          )
        }
      >
        {review && (
          <div className="space-y-3 text-sm">
            <dl className="grid gap-x-4 gap-y-1 text-xs text-muted sm:grid-cols-2">
              <div><dt className="inline font-semibold">Type: </dt><dd className="inline">General Report</dd></div>
              <div><dt className="inline font-semibold">Status: </dt><dd className="inline">{REPORT_STATUS_LABEL[review.status]}</dd></div>
              <div><dt className="inline font-semibold">Reporter: </dt><dd className="inline">{review.reporter_name} ({roleText(review.reporter_role)})</dd></div>
              <div><dt className="inline font-semibold">Reported: </dt><dd className="inline">{review.reported_name}{review.reported_role ? ` (${roleText(review.reported_role)})` : ''}</dd></div>
              <div><dt className="inline font-semibold">Project: </dt><dd className="inline">{review.ticket_id ? review.ticket_title ?? review.ticket_id : 'No project associated'}</dd></div>
              <div><dt className="inline font-semibold">Submitted: </dt><dd className="inline">{formatDate(review.created_at)}</dd></div>
            </dl>
            <p className="whitespace-pre-line rounded-xl bg-sand p-3 text-ink">{review.reason}</p>
            <Field label="Internal notes (only admins see these)">
              <textarea
                rows={4}
                aria-label="Internal notes"
                className="w-full rounded-xl border border-line-strong bg-surface p-3 text-sm focus:border-forest focus:outline-none"
                placeholder="What you checked, who you contacted…"
                value={reviewNotes}
                onChange={(e) => setReviewNotes(e.target.value)}
              />
            </Field>
            <p className="text-xs text-muted-soft">General reports never change a project, milestone or account.</p>
          </div>
        )}
      </Modal>

      <Modal
        open={Boolean(selected)}
        onClose={() => setSelected(null)}
        title="Resolve Dispute"
        footer={
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setSelected(null)}>
              Cancel
            </Button>
            <Button loading={saving} onClick={() => void handleResolve()}>
              Apply Decision
            </Button>
          </div>
        }
      >
        <div className="space-y-3">
          <Field label="Decision">
            <select
              className="h-10 w-full rounded-xl border border-line-strong bg-surface px-3 text-sm focus:border-forest focus:outline-none"
              value={resolution}
              onChange={(e) => setResolution(e.target.value as typeof resolution)}
            >
              {Object.entries(RESOLUTION_LABELS).map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Resolution rationale">
            <textarea
              rows={3}
              className="w-full rounded-xl border border-line-strong bg-surface p-3 text-sm focus:border-forest focus:outline-none"
              placeholder="Summary of evidence from brief versions and milestone submissions…"
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </Field>
        </div>
      </Modal>
    </div>
  );
}
