import { Link, useParams } from 'react-router-dom';
import { Mail, UserRound } from 'lucide-react';
import { DeleteUserControl } from './DeleteUserControl';
import { api } from '../../lib/api';
import { useAsync } from '../../lib/hooks';
import { Card, EmptyState, ErrorNotice, LoadingBlock, Pill } from '../../components/ui/primitives';
import {
  BackLink, DisputeHistory, LiveOnlyNotice, MiniStat, NoneYet, PersonAvatar, PersonCardLink, ProjectCell, ProjectDisputeNote,
  Section, StatTile, StatusPill, UserReports, WarningHistory, disputeHint, fmtDate, fmtMoney, isNotFound, useIsLiveApi,
} from './directoryUi';

export default function AdminClientDetailsPage() {
  const { clientId = '' } = useParams();
  const live = useIsLiveApi();
  const { data: c, loading, error, reload } = useAsync(
    () => (live ? api.admin.client(clientId) : Promise.resolve(null)),
    [live, clientId],
  );

  return (
    <div className="mx-auto max-w-6xl space-y-6 p-6">
      <BackLink to="/admin/clients" label="All clients" />

      {!live && <LiveOnlyNotice />}
      {live && loading && !c && <LoadingBlock label="Loading client…" />}
      {live && error && (
        isNotFound(error)
          ? <EmptyState icon={<UserRound className="h-6 w-6" />} title="Client not found" body="This account doesn’t exist or isn’t a client." />
          : <ErrorNotice message={error} onRetry={reload} />
      )}

      {live && c && (
        <>
          <Card className="flex flex-wrap items-center gap-5 p-6">
            <PersonAvatar name={c.name} url={c.avatar_url} size={72} />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="font-display text-2xl font-bold text-ink">{c.name}</h1>
                <Pill tone="green">Client</Pill>
              </div>
              <p className="mt-1 flex items-center gap-1.5 text-sm text-muted">
                <Mail className="h-4 w-4" /> {c.email ?? 'No email on file'}
              </p>
              <dl className="mt-3 grid gap-x-6 gap-y-1 text-xs text-muted sm:grid-cols-2">
                <div><dt className="inline font-semibold">Account created: </dt><dd className="inline">{fmtDate(c.created_at)}</dd></div>
                <div><dt className="inline font-semibold">Account ID: </dt><dd className="inline break-all font-mono">{c.id}</dd></div>
              </dl>
            </div>
            <DeleteUserControl userId={c.id} name={c.name} role="client" backTo="/admin/clients" />
          </Card>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
            <StatTile label="Tickets posted" value={c.stats.tickets_posted} />
            <StatTile label="Open tickets" value={c.stats.tickets_open} />
            <StatTile label="Active projects" value={c.stats.projects_active} />
            <StatTile label="Completed" value={c.stats.projects_completed} tone="sage" />
            <StatTile label="Disputed" value={c.stats.projects_disputed ?? c.stats.disputes_count} hint={disputeHint(c.stats)} tone={(c.stats.disputes_open ?? c.stats.projects_disputed ?? c.stats.disputes_count) > 0 ? 'blush' : 'default'} />
            <StatTile label="Drafts" value={c.stats.tickets_draft} />
          </div>

          <Section title="Projects & tickets" count={c.stats.tickets_total}>
            {c.tickets.length === 0 ? (
              <NoneYet text="This client hasn’t created any tickets yet." />
            ) : (
              <Card className="overflow-x-auto">
                <table className="w-full min-w-[720px] text-left text-sm">
                  <thead className="border-b border-line text-[11px] uppercase tracking-wide text-muted">
                    <tr>
                      <th className="px-4 py-3 font-semibold">Project</th>
                      <th className="px-4 py-3 font-semibold">Status</th>
                      <th className="px-4 py-3 font-semibold">Freelancer</th>
                      <th className="px-4 py-3 font-semibold">Proposals</th>
                      <th className="px-4 py-3 font-semibold">Budget / agreed</th>
                      <th className="px-4 py-3 font-semibold">Created</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {c.tickets.map((t) => (
                      <tr key={t.id} className="align-top">
                        <td className="max-w-[280px] px-4 py-3"><ProjectCell id={t.id} title={t.title} client={t.client_name ?? c.name} freelancer={t.freelancer_name} /></td>
                        <td className="px-4 py-3">
                          <StatusPill status={t.status} />
                          <ProjectDisputeNote p={t} />
                        </td>
                        <td className="px-4 py-3">
                          {t.freelancer_id ? (
                            <Link to={`/admin/freelancers/${t.freelancer_id}`} className="font-medium text-forest hover:underline">{t.freelancer_name}</Link>
                          ) : (
                            <span className="text-muted-soft">Not assigned</span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-muted">{t.proposals_count}</td>
                        <td className="px-4 py-3 text-muted">
                          {t.agreed_price !== null ? <span className="font-medium text-ink">{fmtMoney(t.agreed_price)}</span> : `${fmtMoney(t.budget_min)} – ${fmtMoney(t.budget_max)}`}
                        </td>
                        <td className="whitespace-nowrap px-4 py-3 text-muted">{fmtDate(t.created_at)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {c.tickets.length < c.stats.tickets_total && (
                  <p className="border-t border-line px-4 py-2 text-xs text-muted">Showing the {c.tickets.length} most recent of {c.stats.tickets_total} tickets.</p>
                )}
              </Card>
            )}
          </Section>

          <Section title="Freelancers worked with" count={c.freelancers.length}>
            {c.freelancers.length === 0 ? (
              <NoneYet text="No accepted projects yet, so no freelancer relationships." />
            ) : (
              <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                {c.freelancers.map((f) => (
                  <li key={f.id}>
                    <PersonCardLink to={`/admin/freelancers/${f.id}`} label={`View freelancer ${f.name}`}>
                      <div className="flex items-center gap-3">
                        <PersonAvatar name={f.name} url={f.avatar_url} size={40} />
                        <div className="min-w-0">
                          <p className="truncate font-semibold text-ink">{f.name}</p>
                          <p className="text-[11px] text-muted-soft">Last project {fmtDate(f.last_project_at)}</p>
                        </div>
                      </div>
                      <div className="mt-3 grid grid-cols-2 gap-2 border-t border-line pt-3">
                        <MiniStat label="Projects together" value={f.projects_count} />
                        <MiniStat label="Completed" value={f.completed_count} />
                      </div>
                    </PersonCardLink>
                  </li>
                ))}
              </ul>
            )}
          </Section>

          <Section title="Disputes" count={c.disputes.length}>
            {c.disputes.length === 0 ? (
              <NoneYet text="No disputes on this client’s projects." />
            ) : (
              <DisputeHistory disputes={c.disputes} />
            )}
          </Section>

          <Section title="Warnings issued" count={(c.warnings ?? []).length}>
            {(c.warnings ?? []).length === 0 ? (
              <NoneYet text="No warnings have been issued to this client." />
            ) : (
              <WarningHistory warnings={c.warnings ?? []} />
            )}
          </Section>

          <Section title="Reports Involving This User" count={(c.reports ?? []).length}>
            {(c.reports ?? []).length === 0 ? (
              <NoneYet text="No general reports submitted by or about this client." />
            ) : (
              <UserReports reports={c.reports ?? []} />
            )}
          </Section>
        </>
      )}
    </div>
  );
}
