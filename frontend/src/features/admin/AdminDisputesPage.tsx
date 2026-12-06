import { useState } from 'react';
import { CheckCircle2, Gavel, ShieldAlert } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { api, errorMessage, getApiMode } from '../../lib/api';
import { useAsync } from '../../lib/hooks';
import { formatDate } from '../../lib/utils';
import { Modal } from '../../components/ui/overlays';
import { Button, Card, EmptyState, ErrorNotice, Field, LoadingBlock, Pill } from '../../components/ui/primitives';
import { useToast } from '../../components/ui/Toast';
import type { Dispute, DisputeResolution } from '../../types';

const RESOLUTION_LABELS: Record<DisputeResolution, string> = {
  resume: 'Resume Project (In Progress)',
  complete: 'Complete Project (Award Freelancer)',
  cancel: 'Cancel Ticket (Refund / Close)',
};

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
  const [resolution, setResolution] = useState<DisputeResolution>('resume');
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);

  if (!canAccess) {
    return (
      <div className="mx-auto max-w-3xl p-6">
        <EmptyState
          icon={<ShieldAlert className="h-8 w-8 text-amber" />}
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

  return (
    <div className="mx-auto max-w-4xl space-y-5 p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 font-display text-2xl font-bold text-ink">
            <Gavel className="h-6 w-6 text-forest" />
            Dispute Resolution
          </h1>
          <p className="mt-1 text-sm text-muted">
            Review escalated ticket disputes and issue binding project decisions.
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
        {(data ?? []).map((d) => (
          <Card key={d.id} className="p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <Pill tone={d.status === 'open' ? 'amber' : 'green'}>{d.status}</Pill>
                  <span className="text-xs text-muted-soft">Ticket {d.ticket_id.slice(0, 8)}</span>
                  <span className="text-xs text-muted-soft">· {formatDate(d.created_at)}</span>
                </div>
                <p className="mt-2 text-sm text-ink">{d.reason}</p>
                {d.resolution && (
                  <p className="mt-2 text-xs text-muted">
                    <strong>Resolution:</strong> {RESOLUTION_LABELS[d.resolution]} — {d.resolution_note}
                  </p>
                )}
              </div>
              {d.status === 'open' && (
                <Button size="sm" onClick={() => setSelected(d)}>
                  Resolve
                </Button>
              )}
            </div>
          </Card>
        ))}
      </div>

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
