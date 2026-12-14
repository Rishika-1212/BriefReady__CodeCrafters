import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  BadgeCheck,
  Clock,
  Flag,
  Lock,
  PackageCheck,
  Play,
  RotateCcw,
  Star,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { Modal } from '../../components/ui/overlays';
import { Button, Field, Pill, Stars } from '../../components/ui/primitives';
import { useToast } from '../../components/ui/Toast';
import { api } from '../../lib/api';
import { cn, errorMessage, formatDate } from '../../lib/utils';
import { ReviewModal } from '../reviews/ReviewModal';
import type { Milestone, MilestoneStatus, ProjectServer, Review } from '../../types';

const STATUS_BADGE: Record<MilestoneStatus, { label: string; tone: 'neutral' | 'amber' | 'green' | 'sand' }> = {
  pending: { label: 'Pending', tone: 'neutral' },
  in_progress: { label: 'In progress', tone: 'sand' },
  submitted: { label: 'Submitted · In review', tone: 'amber' },
  revision_requested: { label: 'Revision requested', tone: 'amber' },
  accepted: { label: 'Accepted', tone: 'green' },
};

function autoAcceptCountdown(iso: string | null): string | null {
  if (!iso) return null;
  const ms = +new Date(iso) - Date.now();
  if (ms <= 0) return 'Auto-accept due';
  const days = Math.ceil(ms / (24 * 3_600_000));
  return `Auto-accepts in ${days}d`;
}

export function MilestonePanel({
  server,
  onServerUpdate,
}: {
  server: ProjectServer;
  onServerUpdate: (s: ProjectServer) => void;
}) {
  const { user } = useAuth();
  const toast = useToast();
  const myRole: 'client' | 'freelancer' = user?.id === (server.client_id ?? server.owner_id) ? 'client' : 'freelancer';

  const [submitFor, setSubmitFor] = useState<Milestone | null>(null);
  const [note, setNote] = useState('');
  const [url, setUrl] = useState('');

  const [reviewFor, setReviewFor] = useState<Milestone | null>(null);
  const [reviewAction, setReviewAction] = useState<'accept' | 'request_revision'>('accept');
  const [revisionNote, setRevisionNote] = useState('');

  const [disputeOpen, setDisputeOpen] = useState(false);
  const [disputeReason, setDisputeReason] = useState('');

  const [acting, setActing] = useState<string | null>(null);
  const [reviews, setReviews] = useState<Review[]>([]);
  const [reviewsError, setReviewsError] = useState<string | null>(null);
  const [reviewsReloadKey, setReviewsReloadKey] = useState(0);
  const [revOpen, setRevOpen] = useState(false);

  useEffect(() => {
    let alive = true;
    setReviewsError(null);
    api.reviews
      .list(server.id)
      .then((r) => {
        if (!alive) return;
        setReviews(r);
        setReviewsError(null);
      })
      .catch((e: unknown) => {
        if (!alive) return;
        setReviewsError(errorMessage(e, 'Could not load reviews.'));
      });
    return () => {
      alive = false;
    };
  }, [server.id, server.status, reviewsReloadKey]);

  const milestones = server.milestones ?? [];
  const totalCount = milestones.length;
  const acceptedCount = milestones.filter((m) => m.status === 'accepted').length;
  const inProgressCount = milestones.filter(
    (m) => m.status === 'in_progress' || m.status === 'submitted' || m.status === 'revision_requested',
  ).length;
  const pctAccepted = totalCount > 0 ? Math.round((acceptedCount / totalCount) * 100) : 0;

  const startWork = async (m: Milestone) => {
    setActing(m.id);
    try {
      const updated = await api.milestones.start(server.id, m.id);
      onServerUpdate(updated);
      toast.success(`Started work on “${m.title}”.`);
    } catch (e) {
      toast.error(errorMessage(e, 'Could not start milestone.'));
    } finally {
      setActing(null);
    }
  };

  const submitDelivery = async () => {
    if (!submitFor || !note.trim()) return;
    setActing(submitFor.id);
    try {
      const updated = await api.milestones.submit(server.id, submitFor.id, {
        note: note.trim(),
        url: url.trim() || null,
      });
      onServerUpdate(updated);
      toast.success('Submitted. Waiting for client review (7-day auto-accept timer started).');
      setSubmitFor(null);
      setNote('');
      setUrl('');
    } catch (e) {
      toast.error(errorMessage(e, 'Could not submit deliverable.'));
    } finally {
      setActing(null);
    }
  };

  const confirmReview = async () => {
    if (!reviewFor) return;
    if (reviewAction === 'request_revision' && !revisionNote.trim()) {
      toast.error('Please explain what needs to be revised.');
      return;
    }
    setActing(reviewFor.id);
    try {
      const updated = await api.milestones.review(server.id, reviewFor.id, {
        action: reviewAction,
        note: reviewAction === 'request_revision' ? revisionNote.trim() : undefined,
      });
      onServerUpdate(updated);
      toast.success(
        reviewAction === 'accept'
          ? `Accepted “${reviewFor.title}”.`
          : `Revision requested (${reviewFor.revision_count + 1}/${reviewFor.max_revisions}) for “${reviewFor.title}”.`,
      );
      setReviewFor(null);
      setRevisionNote('');
    } catch (e) {
      toast.error(errorMessage(e, 'Could not submit milestone review.'));
    } finally {
      setActing(null);
    }
  };

  const submitDispute = async () => {
    if (disputeReason.trim().length < 10) {
      toast.error('Please describe the issue in at least 10 characters.');
      return;
    }
    setActing('dispute');
    try {
      await api.tickets.raiseDispute(server.ticket_id, disputeReason.trim());
      const refreshed = await api.servers.get(server.id);
      onServerUpdate(refreshed);
      toast.success('Dispute opened. An admin will review the project and brief history.');
      setDisputeOpen(false);
      setDisputeReason('');
    } catch (e) {
      toast.error(errorMessage(e, 'Could not raise dispute.'));
    } finally {
      setActing(null);
    }
  };

  const myReview = reviews.find((r) => r.reviewer_id === user?.id);
  const allAccepted = totalCount > 0 && acceptedCount === totalCount;

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-line bg-surface p-4">
        <div className="flex items-center justify-between text-xs font-semibold">
          <span className="text-muted">Deliverable progress</span>
          <span className="text-ink">
            {acceptedCount} / {totalCount} accepted ({pctAccepted}%)
          </span>
        </div>
        <div className="mt-2 flex h-2.5 overflow-hidden rounded-full bg-paper-2">
          <div
            className="bg-forest transition-all"
            style={{ width: `${totalCount ? (acceptedCount / totalCount) * 100 : 0}%` }}
          />
          <div
            className="bg-amber/70 transition-all"
            style={{ width: `${totalCount ? (inProgressCount / totalCount) * 100 : 0}%` }}
          />
        </div>
        <dl className="mt-3 grid grid-cols-3 gap-2 text-xs">
          <div>
            <dt className="text-muted-soft">Accepted</dt>
            <dd className="font-bold text-ink">{acceptedCount}</dd>
          </div>
          <div>
            <dt className="text-muted-soft">Active / Review</dt>
            <dd className="font-bold text-ink">{inProgressCount}</dd>
          </div>
          <div>
            <dt className="text-muted-soft">Brief Version</dt>
            <dd className="font-bold text-ink">v{server.brief_version ?? server.brief_versions?.length ?? 1}</dd>
          </div>
        </dl>
      </div>

      {server.status === 'disputed' && (
        <div className="flex items-start gap-2.5 rounded-xl border border-bad/30 bg-bad-soft/60 p-3 text-xs text-bad">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <div>
            <p className="font-semibold">Project is under admin dispute review</p>
            <p className="mt-0.5 text-ink/80">Milestone transitions are paused until an administrator resolves the dispute.</p>
          </div>
        </div>
      )}

      <ul className="space-y-2.5">
        {milestones.map((m, i) => {
          const badge = STATUS_BADGE[m.status];
          const countdown = m.status === 'submitted' ? autoAcceptCountdown(m.auto_accept_at) : null;
          const canRevise = m.revision_count < (m.max_revisions ?? 2);
          return (
            <li
              key={m.id}
              className={cn(
                'rounded-xl border bg-surface p-3.5',
                m.status === 'accepted' ? 'border-ok/30' : 'border-line',
              )}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-[11px] font-semibold text-muted-soft">
                    Milestone {i + 1}
                    {m.is_change_request ? ' · Change request' : ''}
                    {m.due_date ? ` · Due ${formatDate(m.due_date)}` : ''}
                  </p>
                  <p className="mt-0.5 text-sm font-bold text-ink">{m.title}</p>
                </div>
                <Pill tone={badge.tone}>{badge.label}</Pill>
              </div>

              <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px] text-muted-soft">
                <span>
                  Revisions: {m.revision_count}/{m.max_revisions ?? 2}
                </span>
                {countdown && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-amber/15 px-2 py-0.5 font-semibold text-amber">
                    <Clock className="h-3 w-3" /> {countdown}
                  </span>
                )}
              </div>

              {(m.revision_notes ?? m.revision_note) && m.status === 'revision_requested' && (
                <div className="mt-2 rounded-lg border border-amber/30 bg-amber/10 px-2.5 py-2 text-xs text-ink">
                  <p className="font-semibold">Requested changes:</p>
                  <p className="mt-0.5">{m.revision_notes ?? m.revision_note}</p>
                </div>
              )}

              {m.submission_note && m.status !== 'pending' && m.status !== 'in_progress' && (
                <div className="mt-2 rounded-lg border border-line bg-paper px-2.5 py-2 text-xs">
                  <p className="text-muted">“{m.submission_note}”</p>
                  {m.submission_url && (
                    <a
                      href={m.submission_url}
                      target="_blank"
                      rel="noreferrer"
                      className="mt-1 inline-block font-semibold text-forest underline"
                    >
                      {m.submission_url}
                    </a>
                  )}
                </div>
              )}

              <div className="mt-3 flex flex-wrap items-center gap-2">
                {m.status === 'pending' && myRole === 'freelancer' && server.status === 'active' && (
                  <Button
                    size="sm"
                    icon={<Play className="h-3.5 w-3.5" />}
                    loading={acting === m.id}
                    onClick={() => void startWork(m)}
                  >
                    Start Work
                  </Button>
                )}
                {m.status === 'pending' && myRole === 'client' && (
                  <p className="text-xs text-muted-soft">Waiting for {server.freelancer_name} to start this deliverable.</p>
                )}

                {(m.status === 'in_progress' || m.status === 'revision_requested') &&
                  myRole === 'freelancer' &&
                  server.status === 'active' && (
                    <Button
                      size="sm"
                      icon={<PackageCheck className="h-3.5 w-3.5" />}
                      onClick={() => setSubmitFor(m)}
                    >
                      {m.status === 'revision_requested' ? 'Resubmit Deliverable' : 'Submit Deliverable'}
                    </Button>
                  )}

                {m.status === 'in_progress' && myRole === 'client' && (
                  <p className="text-xs text-muted">Work is in progress with {server.freelancer_name}.</p>
                )}

                {m.status === 'submitted' && myRole === 'client' && server.status === 'active' && (
                  <>
                    <Button
                      size="sm"
                      icon={<BadgeCheck className="h-3.5 w-3.5" />}
                      onClick={() => {
                        setReviewFor(m);
                        setReviewAction('accept');
                      }}
                    >
                      Accept Deliverable
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={!canRevise}
                      icon={<RotateCcw className="h-3.5 w-3.5" />}
                      onClick={() => {
                        setReviewFor(m);
                        setReviewAction('request_revision');
                      }}
                    >
                      {canRevise ? `Request Revision (${m.revision_count}/${m.max_revisions ?? 2})` : 'Max Revisions Reached'}
                    </Button>
                  </>
                )}

                {m.status === 'submitted' && myRole === 'freelancer' && (
                  <p className="text-xs text-muted">
                    Submitted {m.submitted_at ? formatDate(m.submitted_at) : ''}. Waiting for {server.client_name} to review.
                  </p>
                )}

                {m.status === 'accepted' && (
                  <p className="inline-flex items-center gap-1.5 text-xs font-semibold text-ok">
                    <BadgeCheck className="h-4 w-4" />
                    Accepted {m.accepted_at ? formatDate(m.accepted_at) : ''}
                    {m.auto_accepted ? ' (auto-accepted after 7 days)' : ''}
                  </p>
                )}
              </div>
            </li>
          );
        })}
      </ul>

      {/* Reviews */}
      <div className="rounded-xl border border-line bg-surface p-4">
        <div className="flex items-center justify-between gap-2">
          <p className="text-xs font-bold uppercase tracking-wide text-muted-soft">Reviews</p>
          {server.status === 'completed' && allAccepted && !myReview && (
            <Button size="sm" variant="secondary" icon={<Star className="h-3.5 w-3.5" />} onClick={() => setRevOpen(true)}>
              Leave a review
            </Button>
          )}
        </div>
        {reviewsError ? (
          <div className="mt-2 flex items-center justify-between gap-2 rounded-lg border border-coral/30 bg-coral/5 px-3 py-2 text-xs text-coral" role="alert">
            <span>{reviewsError}</span>
            <Button size="sm" variant="secondary" onClick={() => setReviewsReloadKey((k) => k + 1)}>
              Retry
            </Button>
          </div>
        ) : server.status !== 'completed' ? (
          <div className="mt-2 flex items-center gap-2 text-xs text-muted-soft">
            <Lock className="h-3.5 w-3.5" />
            <p>Reviews unlock once every deliverable milestone is accepted.</p>
          </div>
        ) : reviews.length === 0 ? (
          <p className="mt-2 text-xs text-muted">No reviews yet. Both parties can now review each other.</p>
        ) : (
          <ul className="mt-2 space-y-2">
            {reviews.map((r) => (
              <li key={r.id} className="rounded-lg border border-line bg-paper p-2.5 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-ink">{r.reviewer_name}</span>
                  <Stars value={r.rating} />
                </div>
                {r.comment && <p className="mt-1 text-muted">{r.comment}</p>}
                {!r.counts_for_ranking && r.ineligible_reason && (
                  <p className="mt-1 text-[11px] text-amber">Not counted toward ranking: {r.ineligible_reason}</p>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>

      {server.status === 'active' && (
        <div className="flex justify-end">
          <Button
            size="sm"
            variant="ghost"
            className="text-bad"
            icon={<Flag className="h-3.5 w-3.5" />}
            onClick={() => setDisputeOpen(true)}
          >
            Raise Dispute
          </Button>
        </div>
      )}

      {/* Submit deliverable */}
      <Modal
        open={Boolean(submitFor)}
        onClose={() => setSubmitFor(null)}
        title="Submit Deliverable"
        footer={
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setSubmitFor(null)}>
              Cancel
            </Button>
            <Button
              loading={acting === submitFor?.id}
              disabled={!note.trim()}
              onClick={() => void submitDelivery()}
            >
              Submit for review
            </Button>
          </div>
        }
      >
        {submitFor && (
          <div className="space-y-3">
            <p className="text-sm text-muted">
              Submitting <strong className="text-ink">“{submitFor.title}”</strong> starts a 7-day auto-accept review window for {server.client_name}.
            </p>
            <Field label="What did you deliver?">
              <textarea
                rows={4}
                className="w-full rounded-xl border border-line-strong bg-surface p-3 text-sm focus:border-forest focus:outline-none"
                placeholder="Links, test credentials, notes on what was finished…"
                value={note}
                onChange={(e) => setNote(e.target.value)}
              />
            </Field>
            <Field label="Preview or repository link (optional)">
              <input
                type="url"
                className="h-10 w-full rounded-xl border border-line-strong bg-surface px-3 text-sm focus:border-forest focus:outline-none"
                placeholder="https://staging.example.com"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
              />
            </Field>
          </div>
        )}
      </Modal>

      {/* Review confirmation */}
      <Modal
        open={Boolean(reviewFor)}
        onClose={() => setReviewFor(null)}
        title={reviewAction === 'accept' ? 'Accept Deliverable' : 'Request Revision'}
        footer={
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setReviewFor(null)}>
              Cancel
            </Button>
            <Button loading={acting === reviewFor?.id} onClick={() => void confirmReview()}>
              {reviewAction === 'accept' ? 'Confirm Acceptance' : 'Send Revision Request'}
            </Button>
          </div>
        }
      >
        {reviewFor && reviewAction === 'accept' && (
          <p className="text-sm leading-relaxed text-muted">
            Mark <strong className="text-ink">“{reviewFor.title}”</strong> as accepted? Once all deliverables are accepted, the project completes and reviews open.
          </p>
        )}
        {reviewFor && reviewAction === 'request_revision' && (
          <div className="space-y-3">
            <p className="text-sm text-muted">
              Requesting revision {reviewFor.revision_count + 1} of {reviewFor.max_revisions ?? 2} for <strong className="text-ink">“{reviewFor.title}”</strong>.
            </p>
            <Field label="Revision feedback">
              <textarea
                rows={3}
                className="w-full rounded-xl border border-line-strong bg-surface p-3 text-sm focus:border-forest focus:outline-none"
                placeholder="Specific items to fix within the agreed brief…"
                value={revisionNote}
                onChange={(e) => setRevisionNote(e.target.value)}
              />
            </Field>
          </div>
        )}
      </Modal>

      {/* Dispute modal */}
      <Modal
        open={disputeOpen}
        onClose={() => setDisputeOpen(false)}
        title="Raise Project Dispute"
        footer={
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setDisputeOpen(false)}>
              Cancel
            </Button>
            <Button variant="danger" loading={acting === 'dispute'} onClick={() => void submitDispute()}>
              Submit Dispute
            </Button>
          </div>
        }
      >
        <div className="space-y-3">
          <p className="text-sm text-muted">
            Disputes pause milestone actions and escalate the agreed brief versions, deliverable history, and chat log to an admin reviewer.
          </p>
          <Field label="Reason for dispute">
            <textarea
              rows={4}
              className="w-full rounded-xl border border-line-strong bg-surface p-3 text-sm focus:border-forest focus:outline-none"
              placeholder="Explain the disagreement and reference any specific milestones…"
              value={disputeReason}
              onChange={(e) => setDisputeReason(e.target.value)}
            />
          </Field>
        </div>
      </Modal>

      <ReviewModal
        open={revOpen}
        onClose={() => setRevOpen(false)}
        serverId={server.id}
        revieweeName={myRole === 'client' ? server.freelancer_name : server.client_name}
        onCreated={(r) => setReviews((cur) => [...cur, r])}
      />
    </div>
  );
}
