import { useEffect, useState } from 'react';
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom';
import { CheckSquare, Hash, History, Lock, MessagesSquare, PanelRightOpen, Plus } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { api } from '../../lib/api';
import { useAsync } from '../../lib/hooks';
import { cn, errorMessage, formatDate, hueFromString, initials } from '../../lib/utils';
import { LeafLogo } from '../../components/Illustrations';
import { Modal } from '../../components/ui/overlays';
import { Button, EmptyState, ErrorNotice, Field, LoadingBlock, Pill } from '../../components/ui/primitives';
import { useToast } from '../../components/ui/Toast';
import { VerifiedBrief } from '../../components/VerifiedBrief';
import { ChatPanel } from '../chat/ChatPanel';
import { subscribeServerUpdates } from '../chat/realtime';
import { MilestonePanel } from '../milestones/MilestonePanel';
import { PlanProgressCard } from '../plan/PlanProgressCard';
import type { BriefVersion, Channel, Milestone, ProjectServer } from '../../types';

const TOPICS: Record<Channel['kind'], string> = {
  general: 'Day-to-day project chat. Scope Guard watches for changes to the brief.',
  progress: 'The approved plan, month-wise milestones and progress updates.',
  requirements: 'The verified brief, pinned and read-only.',
  deliverables: 'Upload files and builds here. Each one is tied to a milestone.',
  custom: 'A custom channel for this project.',
};

function ServerRail({ servers, activeId }: { servers: ProjectServer[]; activeId?: string }) {
  return (
    <nav aria-label="Project servers" className="flex w-[68px] shrink-0 flex-col items-center gap-3 overflow-y-auto bg-[#16291F] py-3">
      <Link to="/" title="Back to BriefReady" className="flex h-11 w-11 items-center justify-center rounded-2xl bg-canvas transition-all hover:rounded-xl">
        <LeafLogo className="h-6 w-6" />
      </Link>
      <span className="h-px w-8 bg-white/15" />
      {servers.map((s) => {
        const active = s.id === activeId;
        return (
          <Link
            key={s.id}
            to={`/servers/${s.id}`}
            title={s.name}
            aria-current={active ? 'page' : undefined}
            className="group relative flex h-11 w-11 items-center justify-center"
          >
            <span className={cn('absolute -left-3 w-1 rounded-r-full bg-white transition-all', active ? 'h-8' : 'h-0 group-hover:h-4')} />
            <span
              className={cn('flex h-11 w-11 items-center justify-center text-sm font-bold text-white transition-all', active ? 'rounded-xl' : 'rounded-2xl group-hover:rounded-xl')}
              style={{ background: `hsl(${hueFromString(s.id)} 30% ${active ? 34 : 28}%)` }}
            >
              {initials(s.name.replace(/\b(for|and|of)\b/gi, ''))}
            </span>
            {s.status === 'completed' && <span className="absolute -bottom-0.5 -right-0.5 h-3.5 w-3.5 rounded-full border-2 border-[#16291F] bg-ok" title="Completed" />}
          </Link>
        );
      })}
    </nav>
  );
}

function CreateChannelModal({ open, onClose, serverId, onCreated }: { open: boolean; onClose: () => void; serverId: string; onCreated: (c: Channel) => void }) {
  const toast = useToast();
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    if (!name.trim()) {
      setError('Give the channel a name.');
      return;
    }
    setBusy(true);
    try {
      const c = await api.servers.createChannel(serverId, name.trim());
      toast.success(`#${c.name} created.`);
      setName('');
      setError(null);
      onCreated(c);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="sm"
      title="Create channel"
      subtitle="Use channels to keep topics apart, for example #design-feedback."
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button loading={busy} onClick={() => void submit()}>Create channel</Button>
        </>
      }
    >
      <Field label="Channel name" error={error}>
        <div className="relative">
          <Hash className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-soft" />
          <input className="field !pl-10" autoFocus value={name} onChange={(e) => { setName(e.target.value); setError(null); }} onKeyDown={(e) => { if (e.key === 'Enter') void submit(); }} placeholder="design-feedback" maxLength={40} />
        </div>
      </Field>
    </Modal>
  );
}

export default function ServersPage() {
  const { serverId, channelId } = useParams();
  const navigate = useNavigate();
  const { user, viewRole } = useAuth();
  const toast = useToast();
  const list = useAsync(() => api.servers.list(), []);
  // The freelancer view only lists projects where the user is not the client.
  const visible = (list.data ?? []).filter((s) => viewRole !== 'freelancer' || !user || (s.client_id ?? s.owner_id) !== user.id);
  const detail = useAsync<ProjectServer | null>(() => (serverId ? api.servers.get(serverId) : Promise.resolve(null)), [serverId]);
  const versions = useAsync<BriefVersion[]>(() => (serverId ? api.servers.briefVersions(serverId) : Promise.resolve([])), [serverId]);
  const [panelOpen, setPanelOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [selectedVer, setSelectedVer] = useState<number | null>(null);
  const [withdrawing, setWithdrawing] = useState(false);

  useEffect(() => {
    setSelectedVer(null);
  }, [serverId]);

  useEffect(() => {
    if (!serverId) return;
    return subscribeServerUpdates(serverId, {
      onMilestoneChange: (ms: Milestone) => {
        detail.setData((cur) => {
          if (!cur || cur.id !== ms.server_id) return cur;
          const idx = cur.milestones.findIndex((m) => m.id === ms.id);
          const nextMs = idx >= 0
            ? cur.milestones.map((m, i) => (i === idx ? ms : m))
            : [...cur.milestones, ms];
          return { ...cur, milestones: nextMs };
        });
      },
      onBriefVersionInsert: (bv: BriefVersion) => {
        versions.setData((cur) => (cur ? [...cur.filter((v) => v.id !== bv.id), bv] : [bv]));
        detail.setData((cur) => (cur ? { ...cur, brief_version: bv.version_number } : cur));
      },
    });
  }, [serverId]); // eslint-disable-line react-hooks/exhaustive-deps

  const shell = 'flex h-[calc(100vh-48px)] overflow-hidden';

  if (!serverId) {
    if (list.loading && !list.data) return <div className="p-8"><LoadingBlock label="Opening your project servers…" /></div>;
    if (visible.length > 0) return <Navigate to={`/servers/${visible[0].id}`} replace />;
    return (
      <div className="mx-auto max-w-xl px-6 py-16">
        <EmptyState
          icon={<MessagesSquare className="h-5 w-5" />}
          title="No project servers yet"
          body={
            viewRole === 'client'
              ? 'A private server is created automatically when you accept a freelancer proposal. It holds the pinned brief, chat, files and milestones.'
              : 'A private server opens here automatically once a client accepts your proposal. It holds the pinned brief, chat, deliverables and milestones.'
          }
          action={<Button onClick={() => navigate(viewRole === 'client' ? '/tickets' : '/find-work')}>{viewRole === 'client' ? 'Go to my tickets' : 'Find work'}</Button>}
        />
      </div>
    );
  }

  const server = detail.data;
  const servers = visible;

  if (detail.loading && !server) {
    return (
      <div className={shell}>
        <ServerRail servers={servers} activeId={serverId} />
        <div className="flex-1"><LoadingBlock label="Opening project server…" /></div>
      </div>
    );
  }
  if (!server) {
    return (
      <div className="mx-auto max-w-xl px-6 py-16">
        <ErrorNotice message={detail.error ?? 'This project server could not be found.'} onRetry={detail.reload} />
      </div>
    );
  }

  const channel = server.channels.find((c) => c.id === channelId) ?? server.channels.find((c) => c.kind === 'general') ?? server.channels[0];
  const myRole = user && (server.client_id ?? server.owner_id) === user.id ? 'client' : 'freelancer';
  const textChannels = server.channels.filter((c) => c.kind !== 'deliverables');
  const fileChannels = server.channels.filter((c) => c.kind === 'deliverables');

  const updateServer = (s: ProjectServer) => {
    detail.setData(s);
    if (s.status !== server.status) list.reload();
  };
  const channelButton = (c: Channel) => (
    <Link
      key={c.id}
      to={`/servers/${server.id}/${c.id}`}
      aria-current={c.id === channel.id ? 'page' : undefined}
      className={cn('flex h-9 items-center gap-2 rounded-lg px-2.5 text-sm transition-colors', c.id === channel.id ? 'bg-white font-semibold text-ink shadow-sm' : 'text-muted hover:bg-white/60 hover:text-ink')}
    >
      <Hash className="h-4 w-4 shrink-0 text-muted-soft" />
      <span className="truncate">{c.name}</span>
      {c.read_only && <Lock className="ml-auto h-3.5 w-3.5 text-muted-soft" aria-label="Read-only" />}
    </Link>
  );

  const versionList = versions.data ?? server.brief_versions ?? [];
  const activeVersionNumber = selectedVer ?? server.brief_version ?? (versionList.length || 1);
  const canWithdraw = myRole === 'freelancer' && server.status === 'active' && (server.milestones ?? []).every((m) => m.status === 'pending');

  const handleWithdraw = async () => {
    setWithdrawing(true);
    try {
      const tkt = await api.tickets.get(server.ticket_id);
      if (!tkt.my_proposal) throw new Error('Accepted proposal not found');
      await api.tickets.withdrawProposal(tkt.my_proposal.id);
      toast.success('Withdrew from project. Ticket reopened and server archived.');
      list.reload();
      navigate(viewRole === 'client' ? '/tickets' : '/find-work');
    } catch (e) {
      toast.error(errorMessage(e, 'Could not withdraw from this project.'));
    } finally {
      setWithdrawing(false);
    }
  };

  const pinned =
    channel.kind === 'progress' ? (
      <PlanProgressCard server={server} viewRole={viewRole} onChanged={detail.reload} />
    ) : channel.kind === 'requirements' ? (
      <div className="rounded-2xl border border-[#E6E0CC] bg-[#FBF8EE] p-5 shadow-soft">
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <span className="text-sm font-bold">📌 Pinned: Verified brief</span>
          <Pill tone="sand"><Lock className="h-3 w-3" /> Read-only</Pill>
          <Pill tone="green"><History className="h-3 w-3" /> Version v{activeVersionNumber}</Pill>
          {versionList.length > 1 && (
            <select
              aria-label="Brief version history"
              className="rounded-lg border border-line bg-white px-2 py-1 text-xs"
              value={activeVersionNumber}
              onChange={(e) => setSelectedVer(Number(e.target.value))}
            >
              {versionList.map((v) => {
                const verNum = v.version_number ?? v.version ?? 1;
                return (
                  <option key={v.id} value={verNum}>
                    v{verNum} ({formatDate(v.created_at)})
                  </option>
                );
              })}
            </select>
          )}
          {(server.brief?.change_requests ?? []).length > 0 && <Pill tone="amber">{(server.brief?.change_requests ?? []).length} change request{(server.brief?.change_requests ?? []).length === 1 ? '' : 's'}</Pill>}
        </div>
        <VerifiedBrief brief={server.brief} />
        {(server.brief?.change_requests ?? []).length > 0 && (
          <div className="mt-5 border-t border-dashed border-[#DDD6BE] pt-4">
            <h4 className="mb-2 text-sm font-bold">Change requests</h4>
            <ul className="space-y-2">
              {(server.brief?.change_requests ?? []).map((c) => (
                <li key={c.id} className="rounded-xl border border-[#F0DDB8] bg-[#FBF0DC] px-3.5 py-2.5">
                  <p className="text-sm font-semibold">{c.title}</p>
                  <p className="mt-0.5 text-xs italic text-muted">“{c.quote}”</p>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    ) : undefined;

  return (
    <div className={shell}>
      <ServerRail servers={servers} activeId={server.id} />

      <aside className="hidden w-[236px] shrink-0 flex-col border-r border-line bg-sage/70 md:flex">
        <div className="border-b border-line px-4 py-4">
          <h2 className="truncate font-sans text-[15px] font-bold" title={server.name}>{server.name}</h2>
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
            <Pill tone={server.status === 'completed' ? 'green' : 'amber'}>{server.status === 'completed' ? 'Completed' : 'Active'}</Pill>
            <span className="text-[11px] text-muted">You: {myRole}</span>
          </div>
        </div>
        <div className="scroll-thin flex-1 space-y-5 overflow-y-auto px-3 py-4">
          <div>
            <p className="mb-1.5 px-2 text-[11px] font-bold text-muted-soft">Text channels</p>
            <div className="space-y-0.5">{textChannels.map(channelButton)}</div>
          </div>
          {fileChannels.length > 0 && (
            <div>
              <p className="mb-1.5 px-2 text-[11px] font-bold text-muted-soft">Deliverables</p>
              <div className="space-y-0.5">{fileChannels.map(channelButton)}</div>
            </div>
          )}
          <button onClick={() => setCreateOpen(true)} className="flex h-9 w-full items-center gap-2 rounded-lg px-2.5 text-sm font-medium text-muted transition-colors hover:bg-white/60 hover:text-forest">
            <Plus className="h-4 w-4" /> Create Channel
          </button>
        </div>
        <div className="border-t border-line px-4 py-3 text-xs text-muted">
          <p><span className="font-semibold text-ink">{server.client_name}</span> · client</p>
          <p className="mt-0.5"><span className="font-semibold text-ink">{server.freelancer_name}</span> · freelancer</p>
          {canWithdraw && (
            <Button
              size="sm"
              variant="ghost"
              className="mt-2 h-7 px-0 text-xs text-bad"
              loading={withdrawing}
              onClick={() => void handleWithdraw()}
            >
              Withdraw from project
            </Button>
          )}
        </div>
      </aside>

      <section className="flex min-w-0 flex-1 flex-col bg-canvas">
        <header className="flex h-14 shrink-0 items-center gap-3 border-b border-line px-4 sm:px-6">
          <Hash className="h-5 w-5 text-muted-soft" />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <h1 className="truncate font-sans text-[15px] font-bold">{channel.name}</h1>
              <select
                aria-label="Switch channel"
                value={channel.id}
                onChange={(e) => navigate(`/servers/${server.id}/${e.target.value}`)}
                className="rounded-lg border border-line bg-white px-2 py-1 text-xs md:hidden"
              >
                {server.channels.map((c) => <option key={c.id} value={c.id}>#{c.name}</option>)}
              </select>
            </div>
            <p className="hidden truncate text-xs text-muted sm:block">{TOPICS[channel.kind]}</p>
          </div>
          <Button variant="secondary" size="sm" icon={<CheckSquare className="h-3.5 w-3.5" />} className="xl:hidden" onClick={() => setPanelOpen(true)}>
            Milestones
          </Button>
        </header>
        <ChatPanel key={channel.id} channel={channel} server={server} pinned={pinned} onServerUpdate={updateServer} onRefresh={detail.reload} />
      </section>

      <aside className="scroll-thin hidden w-[350px] shrink-0 overflow-y-auto border-l border-line p-4 xl:block">
        <MilestonePanel server={server} onServerUpdate={updateServer} />
      </aside>

      {panelOpen && (
        <div className="fixed inset-0 z-40 xl:hidden">
          <div className="absolute inset-0 bg-ink/35" onClick={() => setPanelOpen(false)} />
          <div className="scroll-thin absolute inset-y-0 right-0 w-[min(92vw,360px)] animate-slideIn overflow-y-auto bg-canvas p-4 shadow-lift">
            <button onClick={() => setPanelOpen(false)} aria-label="Close milestones" className="mb-3 ml-auto block rounded-lg p-1.5 text-muted hover:bg-black/5">
              <PanelRightOpen className="h-4 w-4 rotate-180" />
            </button>
            <MilestonePanel server={server} onServerUpdate={updateServer} />
          </div>
        </div>
      )}

      <CreateChannelModal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        serverId={server.id}
        onCreated={(c) => {
          setCreateOpen(false);
          detail.reload();
          navigate(`/servers/${server.id}/${c.id}`);
        }}
      />
    </div>
  );
}
