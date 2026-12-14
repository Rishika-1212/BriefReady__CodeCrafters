import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Search as SearchIcon, SlidersHorizontal, Sparkles, Users } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { api } from '../../lib/api';
import { useAsync, useDebounced } from '../../lib/hooks';
import { cn, errorMessage } from '../../lib/utils';
import { Button, Card, EmptyState, ErrorNotice, LoadingBlock } from '../../components/ui/primitives';
import { useToast } from '../../components/ui/Toast';
import type { Availability, FreelancerResult } from '../../types';
import { FreelancerCard } from './FreelancerCard';
import { FreelancerProfileModal } from '../profile/FreelancerProfileModal';

const QUICK_SKILLS = ['React', 'Node.js', 'Flutter', 'Shopify', 'Python', 'Figma', 'Supabase', 'TypeScript', 'SEO', 'AWS'];
const BUDGETS = [
  { value: '', label: 'Any project budget' },
  { value: '15000', label: 'Min budget up to ₹15,000' },
  { value: '25000', label: 'Min budget up to ₹25,000' },
  { value: '40000', label: 'Min budget up to ₹40,000' },
  { value: '75000', label: 'Min budget up to ₹75,000' },
];

export default function FreelancerSearch() {
  const { viewRole } = useAuth();
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const ticketParam = params.get('ticket');

  const [q, setQ] = useState('');
  const [skills, setSkills] = useState<string[]>([]);
  const [budgetMax, setBudgetMax] = useState('');
  const [availability, setAvailability] = useState<Availability | 'any'>('any');
  const [invited, setInvited] = useState<Set<string>>(new Set());
  const [inviting, setInviting] = useState<string | null>(null);
  const [viewing, setViewing] = useState<string | null>(null);
  const dq = useDebounced(q, 300);

  const myTickets = useAsync(() => (viewRole === 'client' ? api.tickets.list({ mine: true }) : Promise.resolve([])), [viewRole]);
  const selectable = (myTickets.data ?? []).filter((t) => t.status === 'open' || t.status === 'draft');
  // A client searches for freelancers for one of their projects, so start on the first one. "none" opts out.
  const ticketId = ticketParam === 'none' ? '' : (ticketParam ?? (viewRole === 'client' && myTickets.data ? (selectable[0]?.id ?? '') : ''));

  const { data, loading, error, reload } = useAsync<FreelancerResult[]>(async () => {
    if (ticketId) return api.tickets.matches(ticketId);
    return api.search.freelancers({ q: dq || undefined, skills, budget_max: budgetMax ? Number(budgetMax) : undefined, availability });
  }, [ticketId, dq, skills.join(','), budgetMax, availability]);

  // Matches come back unfiltered from the API, so filters are applied here in ticket mode.
  const results = useMemo(() => {
    let list = data ?? [];
    if (!ticketId) return list;
    if (budgetMax) list = list.filter((f) => f.min_project_budget <= Number(budgetMax));
    if (availability !== 'any') list = list.filter((f) => f.availability === availability);
    if (skills.length > 0) list = list.filter((f) => f.skills.some((s) => skills.includes(s)));
    if (dq) list = list.filter((f) => `${f.name} ${f.headline} ${f.skills.join(' ')}`.toLowerCase().includes(dq.toLowerCase()));
    return list;
  }, [data, ticketId, budgetMax, availability, skills, dq]);

  // How well each freelancer fits the chosen project: the share of the project's skills they have.
  const fitFor = (f: FreelancerResult): { level: 'best' | 'good'; label: string } | null => {
    const wanted = (activeTicket?.skills ?? []).map((s) => s.toLowerCase());
    if (!ticketId || wanted.length === 0) return null;
    const have = new Set(f.skills.map((s) => s.toLowerCase()));
    const hit = wanted.filter((s) => have.has(s)).length;
    if (hit === 0) return null;
    return hit / wanted.length >= 0.6 ? { level: 'best', label: `Best fit · ${hit}/${wanted.length} skills` } : { level: 'good', label: `Partial fit · ${hit}/${wanted.length} skills` };
  };

  const toggleSkill = (s: string) => setSkills((cur) => (cur.includes(s) ? cur.filter((x) => x !== s) : [...cur, s]));
  const hasFilters = Boolean(q || skills.length || budgetMax || availability !== 'any');
  const activeTicket = selectable.find((t) => t.id === ticketId);

  const invite = async (f: FreelancerResult) => {
    if (!ticketId) return;
    setInviting(f.id);
    try {
      await api.tickets.invite(ticketId, f.id);
      setInvited((s) => new Set(s).add(f.id));
      toast.success(`${f.name} was invited to bid.`);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setInviting(null);
    }
  };

  return (
    <div className="mx-auto max-w-[1180px] px-5 pb-20 pt-8 sm:px-8">
      <h1 className="font-display text-[40px] font-semibold leading-tight text-forest">Find freelancers</h1>
      <p className="mt-1 max-w-2xl text-muted">Every score is explained. See how relevance, ratings, completion and recent activity add up, and why each person is ranked where they are.</p>

      <Card className="mt-6 space-y-4 p-4">
        {viewRole === 'client' && selectable.length > 0 && (
          <div className="flex flex-wrap items-center gap-3 rounded-xl bg-sage px-4 py-3">
            <Sparkles className="h-4 w-4 text-forest" />
            <label htmlFor="ticket-match" className="text-sm font-semibold">Find freelancers for project</label>
            <select
              id="ticket-match"
              className="field !h-9 !w-auto min-w-[220px] !py-1.5"
              value={ticketId}
              onChange={(e) => {
                const next = new URLSearchParams(params);
                next.set('ticket', e.target.value || 'none');
                setParams(next, { replace: true });
              }}
            >
              <option value="">No project: search everyone</option>
              {selectable.map((t) => <option key={t.id} value={t.id}>{t.title}</option>)}
            </select>
            {activeTicket && <span className="text-xs text-muted">Ranked against this ticket’s skills and deliverables.</span>}
          </div>
        )}

        <div className="grid gap-3 md:grid-cols-[minmax(0,1.8fr)_repeat(2,minmax(0,1fr))]">
          <div className="relative">
            <SearchIcon className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-soft" />
            <input className="field !pl-10" placeholder={ticketId ? 'Filter these matches' : 'Search by skill, role or keyword'} aria-label="Search freelancers" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <select className="field" aria-label="Maximum project budget" value={budgetMax} onChange={(e) => setBudgetMax(e.target.value)}>
            {BUDGETS.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
          </select>
          <select className="field" aria-label="Availability" value={availability} onChange={(e) => setAvailability(e.target.value as Availability | 'any')}>
            <option value="any">Any availability</option>
            <option value="available">Available now</option>
            <option value="part_time">Part-time</option>
          </select>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-muted"><SlidersHorizontal className="h-3.5 w-3.5" /> Skills</span>
          {QUICK_SKILLS.map((s) => (
            <button
              key={s}
              onClick={() => toggleSkill(s)}
              aria-pressed={skills.includes(s)}
              className={cn('rounded-full border px-3 py-1 text-xs font-semibold transition-colors', skills.includes(s) ? 'border-forest bg-forest text-white' : 'border-line bg-white text-muted hover:border-forest hover:text-forest')}
            >
              {s}
            </button>
          ))}
          {hasFilters && (
            <Button variant="ghost" size="sm" onClick={() => { setQ(''); setSkills([]); setBudgetMax(''); setAvailability('any'); }}>
              Clear filters
            </Button>
          )}
        </div>
      </Card>

      <div className="mt-5">
        {error && <ErrorNotice message={error} onRetry={reload} />}
        {loading && !data && <LoadingBlock label="Ranking freelancers…" />}
        {data && results.length === 0 && (
          <EmptyState icon={<Users className="h-5 w-5" />} title="No freelancers match" body="Loosen a filter or try a broader keyword." action={hasFilters ? <Button variant="secondary" onClick={() => { setQ(''); setSkills([]); setBudgetMax(''); setAvailability('any'); }}>Clear filters</Button> : undefined} />
        )}
        {results.length > 0 && <p className="mb-3 text-xs text-muted">{results.length} freelancer{results.length === 1 ? '' : 's'}{ticketId ? ' ranked for this ticket' : ''}. New talent is guaranteed visibility at positions 4 and 8.</p>}
        <div className={cn('grid gap-4 lg:grid-cols-2', loading && data && 'opacity-60 transition-opacity')}>
          {results.map((f) => (
            <FreelancerCard key={f.id} f={f} fit={fitFor(f)} onView={() => setViewing(f.id)} onInvite={ticketId ? () => void invite(f) : undefined} inviting={inviting === f.id} invited={invited.has(f.id)} />
          ))}
        </div>
      </div>
      <FreelancerProfileModal freelancerId={viewing} onClose={() => setViewing(null)} />
    </div>
  );
}
