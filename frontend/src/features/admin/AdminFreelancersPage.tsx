import { Briefcase } from 'lucide-react';
import { api } from '../../lib/api';
import { useAsync } from '../../lib/hooks';
import { cn } from '../../lib/utils';
import { EmptyState, ErrorNotice, LoadingBlock, Pill } from '../../components/ui/primitives';
import {
  AdminHeader, LiveOnlyNotice, MiniStat, PAGE_SIZE, Pager, PersonAvatar, PersonCardLink, SearchBox, fmtDate,
  ratingLabel, useDirectoryQuery, useIsLiveApi,
} from './directoryUi';

export default function AdminFreelancersPage() {
  const live = useIsLiveApi();
  const { q, page, draft, setDraft, setPage } = useDirectoryQuery();
  const { data, loading, error, reload } = useAsync(
    () => (live ? api.admin.freelancers({ q, page, pageSize: PAGE_SIZE }) : Promise.resolve(null)),
    [live, q, page],
  );

  return (
    <div className="mx-auto max-w-6xl space-y-5 p-6">
      <AdminHeader
        icon={<Briefcase className="h-6 w-6 text-forest" />}
        title="Freelancers"
        subtitle={data ? `${data.total} registered freelancer${data.total === 1 ? '' : 's'}${q ? ` matching “${q}”` : ''}` : 'Everyone who bids on and delivers projects.'}
        actions={live ? <SearchBox value={draft} onChange={setDraft} label="Search freelancers" /> : undefined}
      />

      {!live ? (
        <LiveOnlyNotice />
      ) : (
        <>
          {error && <ErrorNotice message={error} onRetry={reload} />}
          {loading && !data && <LoadingBlock label="Loading freelancers…" />}
          {data && data.items.length === 0 && !loading && (
            <EmptyState
              icon={<Briefcase className="h-6 w-6" />}
              title={q ? 'No matching freelancers' : 'No freelancers yet'}
              body={q ? `Nobody’s name or email matches “${q}”.` : 'Registered freelancer accounts will appear here.'}
            />
          )}
          {data && data.items.length > 0 && (
            <ul className={cn('grid gap-3 sm:grid-cols-2 xl:grid-cols-3', loading && 'opacity-60')} aria-busy={loading}>
              {data.items.map((f) => (
                <li key={f.id}>
                  <PersonCardLink to={`/admin/freelancers/${f.id}`} label={`View freelancer ${f.name}`}>
                    <div className="flex items-center gap-3">
                      <PersonAvatar name={f.name} url={f.avatar_url} />
                      <div className="min-w-0">
                        <p className="truncate font-semibold text-ink">{f.name}</p>
                        <p className="truncate text-xs text-muted">{f.email ?? 'No email on file'}</p>
                        <p className="text-[11px] text-muted-soft">Joined {fmtDate(f.created_at)}</p>
                      </div>
                    </div>
                    <p className="mt-3 line-clamp-1 text-xs text-muted">{f.headline ?? 'No headline yet'}</p>
                    <div className="mt-2 flex min-h-[22px] flex-wrap gap-1">
                      {f.skills.length === 0 ? (
                        <span className="text-[11px] text-muted-soft">No skills listed</span>
                      ) : (
                        <>
                          {f.skills.slice(0, 4).map((s) => <Pill key={s} tone="sand">{s}</Pill>)}
                          {f.skills.length > 4 && <Pill>+{f.skills.length - 4}</Pill>}
                        </>
                      )}
                    </div>
                    <div className="mt-3 grid grid-cols-3 gap-2 border-t border-line pt-3">
                      <MiniStat label="Proposals" value={f.proposals_count} />
                      <MiniStat label="Completed" value={f.projects_completed} />
                      <MiniStat label="Rating" value={ratingLabel(f.rating, f.review_count)} />
                    </div>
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
