import { FreelancerProfileModal } from '../profile/FreelancerProfileModal';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Clock, ShieldCheck, Star } from 'lucide-react';
import { Modal } from '../../components/ui/overlays';
import { Avatar, Button, Card, EmptyState, ErrorNotice, LoadingBlock, Pill } from '../../components/ui/primitives';
import { useToast } from '../../components/ui/Toast';
import { api } from '../../lib/api';
import { useAsync } from '../../lib/hooks';
import { errorMessage, formatINR, timeAgo } from '../../lib/utils';
import type { Ticket } from '../../types';
import { budgetText } from './TicketCard';

function formatRemaining(iso?: string | null): string | null {
  if (!iso) return null;
  const ms = new Date(iso).getTime() - Date.now();
  if (ms <= 0) return 'Expired';
  const hours = Math.ceil(ms / 3_600_000);
  if (hours >= 24) {
    const days = Math.floor(hours / 24);
    const rem = hours % 24;
    return rem > 0 ? `${days}d ${rem}h left` : `${days}d left`;
  }
  return `${hours}h left`;
}

export function ProposalReviewModal({ ticket, onClose, onAccepted }: { ticket: Ticket | null; onClose: () => void; onAccepted: () => void }) {
  const navigate = useNavigate();
  const toast = useToast();
  const { data, loading, error, reload } = useAsync(() => (ticket ? api.tickets.proposals(ticket.id) : Promise.resolve([])), [ticket?.id]);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [viewing, setViewing] = useState<string | null>(null);
  const [acceptError, setAcceptError] = useState<string | null>(null);

  const proposals = data ?? [];
  const lowest = proposals.length > 0 ? Math.min(...proposals.map((p) => p.price)) : 0;
  const fastest = proposals.length > 0 ? Math.min(...proposals.map((p) => p.timeline_days)) : 0;
  const hasAccepted = proposals.some((p) => p.status === 'accepted' || p.status === 'accepted_pending_confirmation');

  const accept = async (id: string) => {
    if (busyId !== null) return;
    setBusyId(id);
    setAcceptError(null);
    try {
      const server = await api.tickets.acceptProposal(id);
      if (server) {
        toast.success('Proposal accepted. Your project server is ready.');
        onAccepted();
        onClose();
        navigate(`/servers/${server.id}`);
      } else {
        toast.success('Proposal accepted. Awaiting freelancer confirmation.');
        onAccepted();
        reload();
      }
    } catch (e) {
      const msg = errorMessage(e, 'Could not accept proposal.');
      setAcceptError(msg);
      toast.error(msg);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <Modal
      open={Boolean(ticket)}
      onClose={onClose}
      size="xl"
      title="Review proposals"
      subtitle={ticket ? `${ticket.title} · budget ${budgetText(ticket)}` : undefined}
      footer={<p className="mr-auto text-xs text-muted">Accepting creates a private project server with one milestone per deliverable.</p>}
    >
      {loading && !data && <LoadingBlock label="Loading proposals…" />}
      {error && <ErrorNotice message={error} onRetry={reload} />}
      {acceptError && <ErrorNotice message={acceptError} />}
      {!loading && proposals.length === 0 && !error && (
        <EmptyState title="No proposals yet" body="Freelancers are reading your brief. Matching freelancers can also be invited from Find Freelancers." />
      )}
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {proposals.map((p) => (
          <Card key={p.id} className={p.status === 'accepted' ? 'border-forest/50 bg-forest-mist/60 p-5' : 'p-5'}>
            <div className="flex items-center gap-3">
              <Avatar name={p.freelancer_name} size={40} />
              <div className="min-w-0">
                <button type="button" className="truncate text-left text-sm font-bold hover:text-forest hover:underline" onClick={() => setViewing(p.freelancer_id)}>{p.freelancer_name}</button>
                <p className="flex items-center gap-2 text-xs text-muted">
                  {(p.reviews_count ?? p.review_count ?? 0) > 0 ? (
                    <span className="inline-flex items-center gap-1"><Star className="h-3 w-3 fill-[#E8A93A] text-[#E8A93A]" /> {Number(p.rating ?? p.rating_avg ?? 0).toFixed(1)} ({p.reviews_count ?? p.review_count ?? 0})</span>
                  ) : (
                    <span>New on BriefReady</span>
                  )}
                  {(p.completion_rate ?? 0) > 0 && <span className="inline-flex items-center gap-1"><ShieldCheck className="h-3 w-3" /> {Math.round((p.completion_rate ?? 0) * 100)}%</span>}
                </p>
              </div>
              {p.is_demo && <Pill className="ml-auto" title="Seeded sample data">Demo data</Pill>}
            </div>

            <div className="mt-4 flex items-end justify-between">
              <div>
                <p className="font-display text-3xl font-semibold leading-none">{formatINR(p.price)}</p>
                <p className="mt-1 flex items-center gap-1 text-xs text-muted"><Clock className="h-3 w-3" /> {p.timeline_days} days · {timeAgo(p.created_at)}</p>
              </div>
              <div className="flex flex-col items-end gap-1">
                {p.price === lowest && proposals.length > 1 && <Pill tone="green">Lowest price</Pill>}
                {p.timeline_days === fastest && proposals.length > 1 && <Pill tone="amber">Fastest</Pill>}
              </div>
            </div>

            <p className="mt-3 text-[13px] leading-relaxed text-muted">{p.note}</p>

            <div className="mt-4">
              {p.status === 'accepted' ? (
                <Pill tone="green" className="!px-3 !py-1.5 !text-xs">Accepted</Pill>
              ) : p.status === 'accepted_pending_confirmation' ? (
                <div className="space-y-1.5">
                  <Pill tone="amber" className="!px-3 !py-1.5 !text-xs">
                    Waiting for freelancer confirmation
                    {formatRemaining(p.confirmation_expires_at) ? ` · ${formatRemaining(p.confirmation_expires_at)}` : ''}
                  </Pill>
                  <p className="text-[11px] text-muted">
                    Read-only preview: {ticket?.title} · {formatINR(p.price)} · {p.timeline_days}d (workspace activates after freelancer confirms).
                  </p>
                </div>
              ) : p.status === 'expired' ? (
                <Pill tone="neutral" className="!px-3 !py-1.5 !text-xs">Expired (72h window elapsed)</Pill>
              ) : p.status === 'rejected' ? (
                <Pill tone="neutral" className="!px-3 !py-1.5 !text-xs">Not selected</Pill>
              ) : p.status !== 'pending' ? (
                <Pill tone="neutral" className="!px-3 !py-1.5 !text-xs capitalize">{p.status}</Pill>
              ) : (
                <Button className="w-full" loading={busyId === p.id} disabled={busyId !== null || hasAccepted} onClick={() => void accept(p.id)}>
                  Accept Proposal
                </Button>
              )}
            </div>
          </Card>
        ))}
      </div>
      <FreelancerProfileModal freelancerId={viewing} onClose={() => setViewing(null)} />
    </Modal>
  );
}
