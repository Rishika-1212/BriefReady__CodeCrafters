import { Link, useParams } from 'react-router-dom';
import { ExternalLink, Mail, UserRound } from 'lucide-react';
import { DeleteUserControl } from './DeleteUserControl';
import { api } from '../../lib/api';
import { useAsync } from '../../lib/hooks';
import { Card, EmptyState, ErrorNotice, LoadingBlock, Pill } from '../../components/ui/primitives';
import {
  BackLink, DisputeHistory, LiveOnlyNotice, MiniStat, NoneYet, PersonAvatar, PersonCardLink, ProjectCell, ProjectDisputeNote,
  Section, StatTile, StatusPill, UserReports, WarningHistory, disputeHint, fmtDate, fmtMoney, isNotFound, ratingLabel, useIsLiveApi,
} from './directoryUi';

const AVAILABILITY: Record<string, string> = { available: 'Available', part_time: 'Part-time', busy: 'Busy' };

function safeUrl(url: string | null): string | null {
  return url && /^https?:\/\//i.test(url) ? url : null;
}

export default function AdminFreelancerDetailsPage() {
  const { freelancerId = '' } = useParams();
  const live = useIsLiveApi();
  const { data: f, loading, error, reload } = useAsync(
    () => (live ? api.admin.freelancer(freelancerId) : Promise.resolve(null)),
    [live, freelancerId],
  );
  const portfolio = safeUrl(f?.portfolio_url ?? null);
  const github = safeUrl(f?.github_url ?? null);

  return (
    <div className="mx-auto max-w-6xl space-y-6 p-6">
      <BackLink to="/admin/freelancers" label="All freelancers" />

      {!live && <LiveOnlyNotice />}
      {live && loading && !f && <LoadingBlock label="Loading freelancer…" />}
      {live && error && (
        isNotFound(error)
          ? <EmptyState icon={<UserRound className="h-6 w-6" />} title="Freelancer not found" body="This account doesn’t exist or isn’t a freelancer." />
          : <ErrorNotice message={error} onRetry={reload} />
      )}

      {live && f && (
        <>
          <Card className="p-6">
            <div className="flex flex-wrap items-center gap-5">
              <PersonAvatar name={f.name} url={f.avatar_url} size={72} />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h1 className="font-display text-2xl font-bold text-ink">{f.name}</h1>
                  <Pill tone="green">Freelancer</Pill>
                  {f.availability && <Pill tone={f.availability === 'available' ? 'green' : 'sand'}>{AVAILABILITY[f.availability] ?? f.availability}</Pill>}
                </div>
                <p className="mt-1 text-sm text-ink">{f.headline ?? <span className="text-muted">No headline yet</span>}</p>
                <p className="mt-1 flex items-center gap-1.5 text-sm text-muted"><Mail className="h-4 w-4" /> {f.email ?? 'No email on file'}</p>
              </div>
              <DeleteUserControl userId={f.id} name={f.name} role="freelancer" backTo="/admin/freelancers" />
            </div>
            {!f.has_freelancer_profile && (
              <p className="mt-4 rounded-xl border border-[#F0DDB8] bg-[#FBF0DC] px-3.5 py-2.5 text-[13px] text-[#7A4A08]">
                This freelancer hasn’t completed their freelancer profile yet, so skills and rates aren’t available.
              </p>
            )}
            <dl className="mt-4 grid gap-x-6 gap-y-1.5 border-t border-line pt-4 text-xs text-muted sm:grid-cols-2 lg:grid-cols-3">
              <div><dt className="inline font-semibold">Account created: </dt><dd className="inline">{fmtDate(f.created_at)}</dd></div>
              <div><dt className="inline font-semibold">Last active: </dt><dd className="inline">{fmtDate(f.last_active_at)}</dd></div>
              <div><dt className="inline font-semibold">Location: </dt><dd className="inline">{f.location ?? 'Not provided'}</dd></div>
              <div>
                <dt className="inline font-semibold">Project budget band: </dt>
                <dd className="inline">{f.min_project_budget === null ? 'Not provided' : `${fmtMoney(f.min_project_budget)}${f.max_project_budget !== null ? ` – ${fmtMoney(f.max_project_budget)}` : '+'}`}</dd>
              </div>
              <div className="flex flex-wrap gap-3">
                {portfolio ? <a href={portfolio} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 font-semibold text-forest hover:underline">Portfolio <ExternalLink className="h-3 w-3" /></a> : <span>No portfolio link</span>}
                {github ? <a href={github} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 font-semibold text-forest hover:underline">GitHub <ExternalLink className="h-3 w-3" /></a> : <span>No GitHub link</span>}
              </div>
              <div><dt className="inline font-semibold">Account ID: </dt><dd className="inline break-all font-mono">{f.id}</dd></div>
            </dl>
            {f.bio && <p className="mt-4 whitespace-pre-line text-sm leading-relaxed text-ink">{f.bio}</p>}
            <div className="mt-4 flex flex-wrap gap-1.5">
              {f.skills.length === 0 ? <span className="text-xs text-muted-soft">No skills listed</span> : f.skills.map((s) => <Pill key={s} tone="sand">{s}</Pill>)}
            </div>
          </Card>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
            <StatTile label="Proposals" value={f.stats.proposals_total} />
            <StatTile label="Pending bids" value={f.stats.proposals_pending} />
            <StatTile label="Active projects" value={f.stats.projects_active} />
            <StatTile label="Completed" value={f.stats.projects_completed} tone="sage" />
            <StatTile label="Disputed" value={f.stats.projects_disputed} hint={disputeHint(f.stats)} tone={(f.stats.disputes_open ?? f.stats.projects_disputed) > 0 ? 'blush' : 'default'} />
            <StatTile label="Rating" value={ratingLabel(f.stats.rating, f.stats.review_count)} />
          </div>

          <Section title="Projects" count={f.projects.length}>
            {f.projects.length === 0 ? (
              <NoneYet text="No accepted projects yet." />
            ) : (
              <Card className="overflow-x-auto">
                <table className="w-full min-w-[720px] text-left text-sm">
                  <thead className="border-b border-line text-[11px] uppercase tracking-wide text-muted">
                    <tr>
                      <th className="px-4 py-3 font-semibold">Project</th>
                      <th className="px-4 py-3 font-semibold">Status</th>
                      <th className="px-4 py-3 font-semibold">Client</th>
                      <th className="px-4 py-3 font-semibold">Agreed price</th>
                      <th className="px-4 py-3 font-semibold">Started</th>
                      <th className="px-4 py-3 font-semibold">Completed</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {f.projects.map((p) => (
                      <tr key={p.server_id} className="align-top">
                        <td className="max-w-[280px] px-4 py-3"><ProjectCell id={p.ticket_id} title={p.title} client={p.client_name} freelancer={p.freelancer_name ?? f.name} /></td>
                        <td className="px-4 py-3">
                          <StatusPill status={p.server_status} />
                          <ProjectDisputeNote p={p} />
                        </td>
                        <td className="px-4 py-3"><Link to={`/admin/clients/${p.client_id}`} className="font-medium text-forest hover:underline">{p.client_name}</Link></td>
                        <td className="px-4 py-3 text-muted">{fmtMoney(p.agreed_price)}</td>
                        <td className="whitespace-nowrap px-4 py-3 text-muted">{fmtDate(p.created_at)}</td>
                        <td className="whitespace-nowrap px-4 py-3 text-muted">{p.completed_at ? fmtDate(p.completed_at) : '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </Card>
            )}
          </Section>

          <Section title="Disputes" count={(f.disputes ?? []).length}>
            {(f.disputes ?? []).length === 0 ? (
              <NoneYet text="No disputes on this freelancer’s projects." />
            ) : (
              <DisputeHistory disputes={f.disputes ?? []} />
            )}
          </Section>

          <Section title="Warnings issued" count={(f.warnings ?? []).length}>
            {(f.warnings ?? []).length === 0 ? (
              <NoneYet text="No warnings have been issued to this freelancer." />
            ) : (
              <WarningHistory warnings={f.warnings ?? []} />
            )}
          </Section>

          <Section title="Reports Involving This User" count={(f.reports ?? []).length}>
            {(f.reports ?? []).length === 0 ? (
              <NoneYet text="No general reports submitted by or about this freelancer." />
            ) : (
              <UserReports reports={f.reports ?? []} />
            )}
          </Section>

          <Section title="Clients worked with" count={f.clients.length}>
            {f.clients.length === 0 ? (
              <NoneYet text="No accepted projects yet, so no client relationships." />
            ) : (
              <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                {f.clients.map((c) => (
                  <li key={c.id}>
                    <PersonCardLink to={`/admin/clients/${c.id}`} label={`View client ${c.name}`}>
                      <div className="flex items-center gap-3">
                        <PersonAvatar name={c.name} url={c.avatar_url} size={40} />
                        <div className="min-w-0">
                          <p className="truncate font-semibold text-ink">{c.name}</p>
                          <p className="text-[11px] text-muted-soft">Last project {fmtDate(c.last_project_at)}</p>
                        </div>
                      </div>
                      <div className="mt-3 grid grid-cols-2 gap-2 border-t border-line pt-3">
                        <MiniStat label="Projects together" value={c.projects_count} />
                        <MiniStat label="Completed" value={c.completed_count} />
                      </div>
                    </PersonCardLink>
                  </li>
                ))}
              </ul>
            )}
          </Section>

          <Section title="Proposals" count={f.stats.proposals_total}>
            {f.proposals.length === 0 ? (
              <NoneYet text="This freelancer hasn’t submitted any proposals." />
            ) : (
              <Card className="overflow-x-auto">
                <table className="w-full min-w-[720px] text-left text-sm">
                  <thead className="border-b border-line text-[11px] uppercase tracking-wide text-muted">
                    <tr>
                      <th className="px-4 py-3 font-semibold">Ticket</th>
                      <th className="px-4 py-3 font-semibold">Client</th>
                      <th className="px-4 py-3 font-semibold">Bid</th>
                      <th className="px-4 py-3 font-semibold">Proposal</th>
                      <th className="px-4 py-3 font-semibold">Ticket status</th>
                      <th className="px-4 py-3 font-semibold">Submitted</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {f.proposals.map((p) => (
                      <tr key={p.id} className="align-top">
                        <td className="max-w-[260px] px-4 py-3 font-medium text-ink">{p.ticket_title}</td>
                        <td className="px-4 py-3 text-muted">{p.client_name}</td>
                        <td className="whitespace-nowrap px-4 py-3 text-muted">{fmtMoney(p.price)} · {p.timeline_days}d</td>
                        <td className="px-4 py-3"><StatusPill status={p.status} /></td>
                        <td className="px-4 py-3"><StatusPill status={p.ticket_status} /></td>
                        <td className="whitespace-nowrap px-4 py-3 text-muted">{fmtDate(p.created_at)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {f.proposals.length < f.stats.proposals_total && (
                  <p className="border-t border-line px-4 py-2 text-xs text-muted">Showing the {f.proposals.length} most recent of {f.stats.proposals_total} proposals.</p>
                )}
              </Card>
            )}
            <div className="flex flex-wrap gap-2 text-xs">
              <Pill tone="green">{f.stats.proposals_accepted} accepted</Pill>
              <Pill tone="amber">{f.stats.proposals_pending} pending</Pill>
              <Pill tone="coral">{f.stats.proposals_rejected} rejected</Pill>
              <Pill tone="sand">{f.stats.proposals_withdrawn} withdrawn</Pill>
            </div>
          </Section>

          <Section title="Portfolio: past projects" count={f.past_projects.length}>
            {f.past_projects.length === 0 ? (
              <NoneYet text="No past projects listed on the profile." />
            ) : (
              <ul className="grid gap-3 md:grid-cols-2">
                {f.past_projects.map((p) => (
                  <li key={p.id}>
                    <Card className="h-full p-4">
                      <p className="font-semibold text-ink">{p.title}</p>
                      <p className="mt-0.5 text-[11px] text-muted-soft">{p.completed_at ? `Completed ${fmtDate(p.completed_at)}` : 'Completion date not provided'}</p>
                      <p className="mt-2 line-clamp-3 text-sm text-muted">{p.brief_summary}</p>
                    </Card>
                  </li>
                ))}
              </ul>
            )}
          </Section>
        </>
      )}
    </div>
  );
}
