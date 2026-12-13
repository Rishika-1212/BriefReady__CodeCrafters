import { Users } from 'lucide-react';
import { api } from '../../lib/api';
import { useAsync } from '../../lib/hooks';
import { cn } from '../../lib/utils';
import { EmptyState, ErrorNotice, LoadingBlock } from '../../components/ui/primitives';
import {
  AdminHeader, LiveOnlyNotice, MiniStat, PAGE_SIZE, Pager, PersonAvatar, PersonCardLink, SearchBox, fmtDate,
  useDirectoryQuery, useIsLiveApi,
} from './directoryUi';

export default function AdminClientsPage() {
  const live = useIsLiveApi();
  const { q, page, draft, setDraft, setPage } = useDirectoryQuery();
  const { data, loading, error, reload } = useAsync(
    () => (live ? api.admin.clients({ q, page, pageSize: PAGE_SIZE }) : Promise.resolve(null)),
    [live, q, page],
  );

  return (
    <div className="mx-auto max-w-6xl space-y-5 p-6">
      <AdminHeader
        icon={<Users className="h-6 w-6 text-forest" />}
        title="Clients"
        subtitle={data ? `${data.total} registered client${data.total === 1 ? '' : 's'}${q ? ` matching “${q}”` : ''}` : 'Everyone who posts projects on BriefReady.'}
        actions={live ? <SearchBox value={draft} onChange={setDraft} label="Search clients" /> : undefined}
      />

      {!live ? (
        <LiveOnlyNotice />
      ) : (
        <>
          {error && <ErrorNotice message={error} onRetry={reload} />}
          {loading && !data && <LoadingBlock label="Loading clients…" />}
          {data && data.items.length === 0 && !loading && (
            <EmptyState
              icon={<Users className="h-6 w-6" />}
              title={q ? 'No matching clients' : 'No clients yet'}
              body={q ? `Nobody’s name or email matches “${q}”.` : 'Registered client accounts will appear here.'}
            />
          )}
          {data && data.items.length > 0 && (
            <ul className={cn('grid gap-3 sm:grid-cols-2 xl:grid-cols-3', loading && 'opacity-60')} aria-busy={loading}>
              {data.items.map((c) => (
                <li key={c.id}>
                  <PersonCardLink to={`/admin/clients/${c.id}`} label={`View client ${c.name}`}>
                    <div className="flex items-center gap-3">
                      <PersonAvatar name={c.name} url={c.avatar_url} />
                      <div className="min-w-0">
                        <p className="truncate font-semibold text-ink">{c.name}</p>
                        <p className="truncate text-xs text-muted">{c.email ?? 'No email on file'}</p>
                        <p className="text-[11px] text-muted-soft">Joined {fmtDate(c.created_at)}</p>
                      </div>
                    </div>
                    <div className="mt-4 grid grid-cols-3 gap-2 border-t border-line pt-3">
                      <MiniStat label="Tickets posted" value={c.tickets_posted} />
                      <MiniStat label="Completed" value={c.projects_completed} />
                      <MiniStat label="Active" value={c.projects_active} />
                    </div>
                    {c.disputes_count > 0 && <p className="mt-2 text-[11px] font-semibold text-bad">{c.disputes_count} dispute{c.disputes_count === 1 ? '' : 's'}</p>}
                  </PersonCardLink>
                </li>
              ))}
            </ul>
          )}
          {data && <Pager page={page} total={data.total} pageSize={PAGE_SIZE} onPage={setPage} />}
        </>
      )}
    </div>
  );
}
