import { useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { CalendarClock, Eye, LayoutTemplate, MessagesSquare, Plus, Rocket, Sparkles, Ticket as TicketIcon, Users } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { api } from '../../lib/api';
import { useAsync } from '../../lib/hooks';
import { errorMessage, formatDate } from '../../lib/utils';
import { Button, Card, EmptyState, ErrorNotice, LoadingBlock, Pill, StatusBadge } from '../../components/ui/primitives';
import { useToast } from '../../components/ui/Toast';
import type { Ticket } from '../../types';
import { ProposalReviewModal } from './ProposalReviewModal';
import { budgetText, ReadinessBar, TICKET_STATUS } from './TicketCard';

export default function TicketsPage() {
  const { viewRole } = useAuth();
  // Freelancers browse and track work in Find Work; this page is the client's ticket list.
  return viewRole === 'client' ? <ClientTickets /> : <Navigate to="/find-work" replace />;
}

/* ───────────────────────── Client: my tickets ───────────────────────── */

function ClientTickets() {
  const navigate = useNavigate();
  const toast = useToast();
  const { data, loading, error, reload } = useAsync(() => api.tickets.list({ mine: true }), []);
  const [reviewing, setReviewing] = useState<Ticket | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const publish = async (t: Ticket) => {
    setBusyId(t.id);
    try {
      await api.tickets.publish(t.id);
      toast.success('Ticket published. Freelancers can now bid.');
      reload();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="mx-auto max-w-[1100px] px-5 pb-20 pt-8 sm:px-8">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-[40px] font-semibold leading-tight text-forest">Your tickets</h1>
          <p className="mt-1 text-muted">Verified briefs you have turned into job posts. Review bids and hire.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" icon={<LayoutTemplate className="h-4 w-4" />} onClick={() => navigate('/templates')}>Create from Template</Button>
          <Button icon={<Plus className="h-4 w-4" />} onClick={() => navigate('/')}>Post New Brief</Button>
        </div>
      </header>

      <div className="mt-6 space-y-3">
        {error && <ErrorNotice message={error} onRetry={reload} />}
        {loading && !data && <LoadingBlock label="Loading your tickets…" />}
        {data && data.length === 0 && (
          <EmptyState
            icon={<TicketIcon className="h-5 w-5" />}
            title="No tickets yet"
            body="Analyse a client request, clear up the open questions, then publish it as a verified ticket."
            action={<Button onClick={() => navigate('/')}>Start an analysis</Button>}
          />
        )}
        {(data ?? []).map((t) => {
          const st = TICKET_STATUS[t.status];
          return (
            <Card key={t.id} className="p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="font-sans text-lg font-bold">{t.title}</h2>
                    <Pill tone={st.tone}>{st.label}</Pill>
                  </div>
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <StatusBadge status="confirmed" count={t.counts.confirmed} />
                    <StatusBadge status="unclear" count={t.counts.unclear} />
                    <StatusBadge status="missing" count={t.counts.missing} />
                    <ReadinessBar score={t.readiness_score} />
                  </div>
                </div>
                <div className="text-right text-sm">
                  <p className="font-bold">{budgetText(t)}</p>
                  <p className="mt-0.5 inline-flex items-center gap-1 text-xs text-muted"><CalendarClock className="h-3.5 w-3.5" /> {formatDate(t.deadline)}</p>
                </div>
              </div>
              <div className="mt-3 flex flex-wrap gap-1.5">{t.skills.map((s) => <Pill key={s} tone="sand">{s}</Pill>)}</div>

              <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-line pt-4">
                <Link to={`/brief/${t.brief_id}`} className="inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-semibold text-muted hover:bg-black/5 hover:text-ink">
                  <Eye className="h-3.5 w-3.5" /> View brief
                </Link>
                {t.status === 'draft' && (
                  <Button size="sm" icon={<Rocket className="h-3.5 w-3.5" />} loading={busyId === t.id} onClick={() => void publish(t)}>
                    Publish (draft → open)
                  </Button>
                )}
                {t.status === 'open' && (
                  <>
                    <Button size="sm" icon={<Users className="h-3.5 w-3.5" />} onClick={() => setReviewing(t)}>
                      Review Proposals ({t.proposals_count ?? t.proposal_count ?? 0})
                    </Button>
                    <Button size="sm" variant="secondary" icon={<Sparkles className="h-3.5 w-3.5" />} onClick={() => navigate(`/search?ticket=${t.id}`)}>
                      Find matches
                    </Button>
                  </>
                )}
                {t.server_id && (
                  <Button size="sm" variant="soft" icon={<MessagesSquare className="h-3.5 w-3.5" />} onClick={() => navigate(`/servers/${t.server_id}`)}>
                    Open project server
                  </Button>
                )}
              </div>
            </Card>
          );
        })}
      </div>

      <ProposalReviewModal ticket={reviewing} onClose={() => setReviewing(null)} onAccepted={reload} />
    </div>
  );
}
