import { ShieldAlert } from 'lucide-react';
import { api, getApiMode } from '../../lib/api';
import { useAsync } from '../../lib/hooks';
import { useAuth } from '../../context/AuthContext';
import { EmptyState, ErrorNotice, LoadingBlock } from '../../components/ui/primitives';
import { WarningHistory } from './directoryUi';

/** Admin console: every warning ever issued, newest first (permanent record). */
export default function AdminWarningsPage() {
  const { user } = useAuth();
  const canAccess = user?.role === 'admin' && getApiMode() === 'live';
  const { data, loading, error, reload } = useAsync(() => (canAccess ? api.admin.warnings() : Promise.resolve([])), [canAccess]);

  return (
    <div className="mx-auto max-w-4xl space-y-5 p-6">
      <div>
        <h1 className="flex items-center gap-2 font-display text-2xl font-bold text-ink">
          <ShieldAlert className="h-6 w-6 text-forest" />
          Warning History
        </h1>
        <p className="mt-1 text-sm text-muted">Official warnings issued to clients and freelancers. Issue new ones from the Dispute Queue.</p>
      </div>
      {loading && <LoadingBlock label="Loading warnings…" />}
      {error && <ErrorNotice message={error} onRetry={reload} />}
      {!loading && !error && (data ?? []).length === 0 && (
        <EmptyState icon={<ShieldAlert className="h-8 w-8 text-forest" />} title="No warnings issued yet" body="Warnings you send from the Dispute Queue will be listed here." />
      )}
      <WarningHistory warnings={data ?? []} showRecipient />
    </div>
  );
}
