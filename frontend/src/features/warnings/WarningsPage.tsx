import { useState } from 'react';
import { BellRing, CheckCheck, ShieldAlert } from 'lucide-react';
import { api, errorMessage } from '../../lib/api';
import { useAsync } from '../../lib/hooks';
import { formatDate } from '../../lib/utils';
import { Button, Card, EmptyState, ErrorNotice, LoadingBlock, Pill } from '../../components/ui/primitives';
import { useToast } from '../../components/ui/Toast';
import { WARNINGS_CHANGED } from './unread';

/** The recipient's warning inbox (clients and freelancers). Data always comes from the API. */
export default function WarningsPage() {
  const toast = useToast();
  const { data, loading, error, reload } = useAsync(() => api.warnings.mine(), []);
  const [busy, setBusy] = useState<string | null>(null);

  const markRead = async (id: string) => {
    setBusy(id);
    try {
      await api.warnings.markRead(id);
      window.dispatchEvent(new Event(WARNINGS_CHANGED));
      reload();
    } catch (e) {
      toast.error(errorMessage(e, 'Could not mark this warning as read.'));
    } finally {
      setBusy(null);
    }
  };

  const unread = (data ?? []).filter((w) => !w.is_read).length;

  return (
    <div className="mx-auto max-w-3xl space-y-5 p-6">
      <div>
        <h1 className="flex items-center gap-2 font-display text-2xl font-bold text-ink">
          <BellRing className="h-6 w-6 text-forest" />
          Warnings &amp; Notifications
        </h1>
        <p className="mt-1 text-sm text-muted">
          Official notices from the BriefReady admin team. A warning is an administrative notice, not a finding of fault.
          {unread > 0 && <span className="ml-1 font-semibold text-ink">{unread} unread.</span>}
        </p>
      </div>

      {loading && <LoadingBlock label="Loading warnings…" />}
      {error && <ErrorNotice message={error} onRetry={reload} />}
      {!loading && !error && (data ?? []).length === 0 && (
        <EmptyState
          icon={<CheckCheck className="h-8 w-8 text-ok" />}
          title="No warnings"
          body="You have not received any notices from the admin team."
        />
      )}

      <div className="space-y-3">
        {(data ?? []).map((w) => (
          <Card key={w.id} className={`p-4 ${w.is_read ? '' : 'border-warn/60'}`}>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  {w.is_read ? <Pill tone="neutral">Read</Pill> : <Pill tone="amber">Unread</Pill>}
                  <span className="text-xs text-muted-soft">{formatDate(w.created_at)}</span>
                  {w.reference && <span className="text-xs text-muted-soft">· Ref: {w.reference}</span>}
                </div>
                <h2 className="mt-2 flex items-center gap-2 text-base font-semibold text-ink">
                  <ShieldAlert className="h-4 w-4 shrink-0 text-warn" />
                  {w.title}
                </h2>
                <p className="mt-2 whitespace-pre-line text-sm text-ink">{w.message}</p>
                {w.ticket_title && <p className="mt-2 text-xs text-muted">Related project: {w.ticket_title}</p>}
              </div>
              {!w.is_read && (
                <Button size="sm" variant="secondary" loading={busy === w.id} onClick={() => void markRead(w.id)}>
                  Mark as read
                </Button>
              )}
            </div>
          </Card>
        ))}
      </div>
    </div>
  );
}
