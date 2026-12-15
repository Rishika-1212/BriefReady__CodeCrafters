import type {
  FreelancerProfile,
  PublicFreelancerProfile,
  Brief,
  BriefPatch,
  BriefVersion,
  ChangeRequest,
  Channel,
  ChannelKind,
  Dispute,
  FileMeta,
  FreelancerJob,
  FreelancerResult,
  FreelancerSearchParams,
  Message,
  Milestone,
  MilestoneStatus,
  PlanAssets,
  PlanMonth,
  PlanSaveInput,
  ProjectPlan,
  Proposal,
  ProposalDraft,
  ProposalInput,
  ProjectServer,
  Review,
  ScopeFlagMeta,
  SendMessageInput,
  Ticket,
  TicketCreateInput,
  TicketFilters,
  TicketStatus,
} from '../types';
import { EMPTY_FREELANCER_PROFILE } from './profileOptions';
import { buildAssets, buildSummary, estimateCost, generatePlan, improvePrompt, buildPrompt, normalizeMonths, planDiffers, baselineOf, unresolvedCount, polishText } from './planner';
import { applyReply, countItems, createBriefFromText, detectScopeDrift, readiness } from './analysis';
import { isoFromNow, uid } from './utils';

/* ────────────────────────────────────────────────────────────────────────────
 * Demo-mode backend. A stateful, localStorage-persisted stand-in for the
 * FastAPI service. `api.ts` falls back to this when the live API is
 * unreachable, so every screen and flow works before the backend exists.
 * ────────────────────────────────────────────────────────────────────────── */

interface MockUser {
  id: string;
  name: string;
  isGuest?: boolean;
}

const ME = '__me__';
const ME_NAME = '__me_name__';
let me: MockUser = { id: 'guest', name: 'Guest' };

export function setMockUser(user: MockUser | null): void {
  me = user ?? { id: 'guest', name: 'Guest' };
}

const isMine = (id: string): boolean => id === ME || id === me.id;
const delay = (ms = 320): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Replaces the seed placeholders with the current user and deep-clones the result. */
function out<T>(value: T): T {
  const json = JSON.stringify(value)
    .split(ME_NAME)
    .join(JSON.stringify(me.name).slice(1, -1))
    .split(ME)
    .join(me.id);
  return JSON.parse(json) as T;
}

/* ───────── storage ───────── */

interface DB {
  v: number;
  briefs: Brief[];
  tickets: Ticket[];
  proposals: Proposal[];
  servers: ProjectServer[];
  messages: Message[];
  reviews: Review[];
  disputes: Dispute[];
  invites: string[];
  plans: ProjectPlan[];
}

const DB_KEY = 'briefready.mockdb.v3';
let cache: DB | null = null;
let cacheKey = '';

const DEMO_KEY = 'briefready.demoData';
const demoListeners = new Set<() => void>();

export function subscribeDemoData(listener: () => void): () => void {
  demoListeners.add(listener);
  return () => {
    demoListeners.delete(listener);
  };
}

/** Demo data on: the sample client projects, job board and freelancer projects are seeded. Off: the app starts empty. */
export function isDemoDataOn(): boolean {
  try {
    return localStorage.getItem(DEMO_KEY) === 'on';
  } catch {
    return false;
  }
}

/** Switches the sample dataset. Each setting keeps its own data, so nothing is lost when you flip back. */
export function setDemoDataOn(on: boolean): void {
  try {
    localStorage.setItem(DEMO_KEY, on ? 'on' : 'off');
  } catch {
    /* ignore */
  }
  cache = null;
  cacheKey = '';
  demoListeners.forEach((listener) => listener());
}

function storageKey(): string {
  return `${DB_KEY}${isDemoDataOn() ? '.demo' : ''}${me.isGuest ? '.guest' : ''}`;
}

function storage(): Storage {
  return me.isGuest ? sessionStorage : localStorage;
}

function db(): DB {
  const key = storageKey();
  if (cacheKey !== key) {
    cache = null;
    cacheKey = key;
  }
  if (cache) return cache;
  try {
    const raw = storage().getItem(key);
    if (raw) {
      const parsed = JSON.parse(raw) as DB;
      if (parsed.v === 4) {
        cache = parsed;
        return cache;
      }
    }
  } catch {
    /* ignore corrupt storage */
  }
  cache = seed(isDemoDataOn());
  save();
  return cache;
}

function save(): void {
  try {
    storage().setItem(storageKey(), JSON.stringify(cache));
  } catch {
    /* storage full or unavailable: keep in-memory only */
  }
}

export function resetMockData(): void {
  cache = null;
  cacheKey = '';
  try {
    for (const suffix of ['', '.demo']) {
      localStorage.removeItem(`${DB_KEY}${suffix}`);
      sessionStorage.removeItem(`${DB_KEY}${suffix}.guest`);
    }
  } catch {
    /* ignore */
  }
}

/* ───────── realtime bus (same tab + other tabs) ───────── */

interface BusHandlers {
  onInsert: (m: Message) => void;
  onUpdate: (m: Message) => void;
}
interface BusEvent {
  type: 'insert' | 'update';
  message: Message;
}

const listeners = new Map<string, Set<BusHandlers>>();
interface ServerBusHandlers {
  onMilestoneChange?: (milestone: Milestone) => void;
  onBriefVersionInsert?: (version: BriefVersion) => void;
}
const serverListeners = new Map<string, Set<ServerBusHandlers>>();
let channelBus: BroadcastChannel | null = null;

function dispatch(evt: BusEvent): void {
  listeners.get(evt.message.channel_id)?.forEach((h) => (evt.type === 'insert' ? h.onInsert(evt.message) : h.onUpdate(evt.message)));
}

try {
  channelBus = new BroadcastChannel('briefready-mock');
  channelBus.onmessage = (ev: MessageEvent<BusEvent>) => {
    cache = null; // another tab wrote to storage
    dispatch(ev.data);
  };
} catch {
  channelBus = null;
}

function emit(evt: BusEvent): void {
  dispatch(evt);
  channelBus?.postMessage(evt);
}

function emitServerMilestone(serverId: string, milestone: Milestone): void {
  serverListeners.get(serverId)?.forEach((h) => h.onMilestoneChange?.(milestone));
}

function emitServerBriefVersion(serverId: string, version: BriefVersion): void {
  serverListeners.get(serverId)?.forEach((h) => h.onBriefVersionInsert?.(version));
}

export const mockBus = {
  subscribe(channelId: string, handlers: BusHandlers): () => void {
    const set = listeners.get(channelId) ?? new Set<BusHandlers>();
    set.add(handlers);
    listeners.set(channelId, set);
    return () => {
      set.delete(handlers);
    };
  },
  subscribeServer(serverId: string, handlers: ServerBusHandlers): () => void {
    const set = serverListeners.get(serverId) ?? new Set<ServerBusHandlers>();
    set.add(handlers);
    serverListeners.set(serverId, set);
    return () => {
      set.delete(handlers);
    };
  },
};

/* ───────── freelancer directory ───────── */

interface FreelancerRecord {
  id: string;
  name: string;
  headline: string;
  skills: string[];
  min_project_budget: number;
  max_project_budget: number;
  availability: 'available' | 'part_time' | 'busy';
  location: string;
  rating: number;
  reviews_count: number;
  projects_completed: number;
  completion_rate: number;
  active_days_ago: number;
  bio: string;
}

const FREELANCERS: FreelancerRecord[] = [
  { id: 'fl-aarav', name: 'Aarav Mehta', headline: 'Full-stack engineer for storefronts and checkout flows', skills: ['React', 'TypeScript', 'Node.js', 'PostgreSQL', 'E-commerce'], min_project_budget: 25000, max_project_budget: 150000, availability: 'available', location: 'Mumbai', rating: 4.8, reviews_count: 41, projects_completed: 38, completion_rate: 0.96, active_days_ago: 1, bio: 'Builds checkout, admin tooling and catalog workflows for D2C brands.' },
  { id: 'fl-priya', name: 'Priya Nair', headline: 'Product designer who also ships the front-end', skills: ['Figma', 'UI/UX', 'React', 'Tailwind CSS', 'Webflow'], min_project_budget: 20000, max_project_budget: 120000, availability: 'part_time', location: 'Bengaluru', rating: 4.9, reviews_count: 27, projects_completed: 30, completion_rate: 0.93, active_days_ago: 2, bio: 'Design systems, landing pages and clean handoff to engineering.' },
  { id: 'fl-rohan', name: 'Rohan Desai', headline: 'Shopify and WooCommerce specialist', skills: ['Shopify', 'WooCommerce', 'WordPress', 'SEO', 'E-commerce'], min_project_budget: 15000, max_project_budget: 90000, availability: 'available', location: 'Pune', rating: 4.6, reviews_count: 63, projects_completed: 71, completion_rate: 0.92, active_days_ago: 2, bio: 'Launches stores quickly with sensible theme and plugin choices.' },
  { id: 'fl-ananya', name: 'Ananya Iyer', headline: 'Mobile engineer for Flutter and React Native apps', skills: ['Flutter', 'React Native', 'Firebase', 'Android', 'iOS', 'UI/UX'], min_project_budget: 30000, max_project_budget: 180000, availability: 'busy', location: 'Chennai', rating: 4.7, reviews_count: 19, projects_completed: 22, completion_rate: 0.95, active_days_ago: 6, bio: 'Ships mobile MVPs with OTP login and push notifications.' },
  { id: 'fl-kabir', name: 'Kabir Singh', headline: 'Backend engineer, Python and FastAPI', skills: ['Python', 'FastAPI', 'Django', 'PostgreSQL', 'AWS', 'Data Visualization'], min_project_budget: 35000, max_project_budget: 200000, availability: 'available', location: 'Delhi', rating: 4.5, reviews_count: 34, projects_completed: 36, completion_rate: 0.89, active_days_ago: 3, bio: 'APIs, background jobs and reporting back-ends that stay fast.' },
  { id: 'fl-meera', name: 'Meera Joshi', headline: 'Content strategist and SEO writer', skills: ['SEO', 'Content Writing', 'Webflow', 'WordPress'], min_project_budget: 10000, max_project_budget: 50000, availability: 'available', location: 'Nashik', rating: 4.4, reviews_count: 15, projects_completed: 21, completion_rate: 0.9, active_days_ago: 5, bio: 'Product copy, category pages and technical SEO audits.' },
  { id: 'fl-vikram', name: 'Vikram Rao', headline: 'DevOps and performance engineer', skills: ['AWS', 'DevOps', 'Node.js', 'Docker', 'PostgreSQL'], min_project_budget: 45000, max_project_budget: 220000, availability: 'part_time', location: 'Hyderabad', rating: 4.9, reviews_count: 12, projects_completed: 14, completion_rate: 0.98, active_days_ago: 9, bio: 'CI/CD, monitoring and load testing for launch-day traffic.' },
  { id: 'fl-sana', name: 'Sana Qureshi', headline: 'Front-end engineer focused on accessibility', skills: ['React', 'TypeScript', 'Tailwind CSS', 'Next.js', 'Figma'], min_project_budget: 22000, max_project_budget: 130000, availability: 'available', location: 'Thane', rating: 4.7, reviews_count: 24, projects_completed: 26, completion_rate: 0.94, active_days_ago: 1, bio: 'Fast, accessible interfaces with clean component libraries.' },
  { id: 'fl-dev', name: 'Dev Patel', headline: 'Next.js and Supabase builder', skills: ['Next.js', 'Supabase', 'TypeScript', 'PostgreSQL', 'React'], min_project_budget: 18000, max_project_budget: 110000, availability: 'available', location: 'Ahmedabad', rating: 4.6, reviews_count: 7, projects_completed: 8, completion_rate: 0.91, active_days_ago: 1, bio: 'Auth, row-level security and realtime features on Supabase.' },
  { id: 'fl-ishita', name: 'Ishita Banerjee', headline: 'Analytics dashboards and reporting', skills: ['Python', 'Data Visualization', 'Django', 'PostgreSQL', 'React'], min_project_budget: 28000, max_project_budget: 140000, availability: 'available', location: 'Kolkata', rating: 4.8, reviews_count: 18, projects_completed: 20, completion_rate: 0.97, active_days_ago: 4, bio: 'Turns messy operational data into dashboards people open daily.' },
  { id: 'fl-neel', name: 'Neel Shah', headline: 'Early-career full-stack developer', skills: ['React', 'Node.js', 'Tailwind CSS', 'Supabase'], min_project_budget: 8000, max_project_budget: 45000, availability: 'available', location: 'Surat', rating: 5, reviews_count: 1, projects_completed: 2, completion_rate: 1, active_days_ago: 1, bio: 'Eager, fast learner with two small client projects delivered.' },
  { id: 'fl-tara', name: 'Tara Menon', headline: 'Webflow designer, new on BriefReady', skills: ['Webflow', 'Figma', 'UI/UX', 'SEO'], min_project_budget: 9000, max_project_budget: 50000, availability: 'available', location: 'Kochi', rating: 4.5, reviews_count: 2, projects_completed: 3, completion_rate: 1, active_days_ago: 0, bio: 'Marketing sites and landing pages with tidy CMS setups.' },
];

const FREELANCER_BY_ID = new Map(FREELANCERS.map((f) => [f.id, f]));

/* Freelancers who set up a profile in this browser, so one person can test the client search with their own freelancer account. */
const PROFILES_KEY = 'briefready.freelancerProfiles';

function readProfiles(): Record<string, FreelancerProfile> {
  try {
    return JSON.parse(localStorage.getItem(PROFILES_KEY) ?? '{}') as Record<string, FreelancerProfile>;
  } catch {
    return {};
  }
}

function profileRecord(id: string, p: FreelancerProfile): FreelancerRecord {
  return {
    id, name: p.display_name || 'New freelancer', headline: p.headline, skills: p.skills, min_project_budget: p.min_project_budget,
    max_project_budget: Math.max(p.min_project_budget, 500000), availability: p.availability, location: p.location,
    rating: 0, reviews_count: 0, projects_completed: 0, completion_rate: 1, active_days_ago: 0, bio: p.bio,
  };
}

/** The sample freelancers appear only while Demo data is on. Real profiles saved in this browser always appear. */
function directory(): FreelancerRecord[] {
  const own = Object.entries(readProfiles()).filter(([, p]) => p.display_name || p.headline || p.skills.length).map(([id, p]) => profileRecord(id, p));
  return [...(isDemoDataOn() ? FREELANCERS : []), ...own];
}
const STOP = new Set(['and', 'the', 'for', 'with', 'need', 'want', 'build', 'site', 'app', 'website', 'a', 'an', 'to', 'of', 'in', 'on']);

function tokenize(s: string): string[] {
  return Array.from(new Set(s.toLowerCase().split(/[^a-z0-9+#.]+/).filter((t) => t.length > 1 && !STOP.has(t))));
}

function toResult(f: FreelancerRecord, tokens: string[], wanted: string[]): FreelancerResult & { _rel: number } {
  const haystack = new Set(tokenize(`${f.headline} ${f.skills.join(' ')} ${f.bio}`));
  const skillSet = new Set(f.skills.map((s) => s.toLowerCase()));
  let hits = 0;
  let skillHits = 0;
  for (const t of tokens) {
    if (haystack.has(t) || Array.from(haystack).some((h) => t.length >= 4 && h.startsWith(t))) hits++;
    if (skillSet.has(t)) skillHits++;
  }
  const rel = tokens.length === 0 ? 0.5 : Math.min(1, 0.1 + 0.9 * ((hits + skillHits) / (tokens.length * 2)));
  const wantedMatched = wanted.length > 0 ? wanted.filter((w) => skillSet.has(w)).length / wanted.length : (skillSet.size > 0 ? 0.6 : 0.3);
  const n = f.reviews_count;
  const adj = (n / (n + 5)) * f.rating + (5 / (n + 5)) * 4.0;
  const recency = Math.exp(-f.active_days_ago / 14);
  const contributions = {
    relevance: 0.50 * rel,
    skills: 0.25 * wantedMatched,
    reputation: 0.15 * (adj / 5),
    recency: 0.10 * recency,
  };
  const score = contributions.relevance + contributions.skills + contributions.reputation + contributions.recency;
  return {
    _rel: rel,
    id: f.id,
    name: f.name,
    headline: f.headline,
    skills: f.skills,
    min_project_budget: f.min_project_budget,
    max_project_budget: f.max_project_budget,
    availability: f.availability,
    location: f.location,
    rating: f.rating,
    reviews_count: f.reviews_count,
    projects_completed: f.projects_completed,
    bio: f.bio,
    score: Math.round(score * 100) / 100,
    breakdown: {
      relevance: Math.round(rel * 100) / 100,
      rating_adjusted: Math.round(adj * 10) / 10,
      completion_rate: f.completion_rate,
      active_days_ago: f.active_days_ago,
      contributions,
    },
    is_new_talent: f.reviews_count < 3,
    reserved_slot: false,
    is_demo: FREELANCER_BY_ID.has(f.id),
  };
}

function rankFreelancers(tokens: string[], params: FreelancerSearchParams, reasonsFor?: (f: FreelancerRecord) => string[]): FreelancerResult[] {
  const wanted = (params.skills ?? []).map((s) => s.toLowerCase());
  const rows = directory().filter((f) => {
    if (params.budget_max && f.min_project_budget > params.budget_max) return false;
    if (params.availability && params.availability !== 'any' && f.availability !== params.availability) return false;
    if (wanted.length > 0 && !f.skills.some((s) => wanted.includes(s.toLowerCase()))) return false;
    return true;
  })
    .map((f) => toResult(f, tokens, wanted))
    .filter((r) => tokens.length === 0 || r._rel > 0.15);

  const byScore = (a: FreelancerResult, b: FreelancerResult) => b.score - a.score;
  const regular = rows.filter((r) => !r.is_new_talent).sort(byScore);
  const fresh = rows.filter((r) => r.is_new_talent).sort(byScore);
  // Reserved discovery slots: new talent at 4th and 8th positions (0-indexed 3, 7).
  [3, 7].forEach((pos, i) => {
    const t = fresh[i];
    if (!t) return;
    regular.splice(Math.min(pos, regular.length), 0, { ...t, reserved_slot: true });
  });
  return regular.map(({ ...r }) => {
    const record = FREELANCER_BY_ID.get(r.id);
    const clean = { ...r } as FreelancerResult & { _rel?: number };
    delete clean._rel;
    return reasonsFor && record ? { ...clean, match_reasons: reasonsFor(record) } : clean;
  });
}

/* ───────── seed helpers ───────── */

function todayAt(h: number, m: number): string {
  const d = new Date();
  d.setHours(h, m, 0, 0);
  if (d.getTime() > Date.now()) d.setDate(d.getDate() - 1);
  return d.toISOString();
}

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

function seedBrief(text: string, owner: string, ago: number, patch: Partial<Brief> = {}): Brief {
  return { ...createBriefFromText(text, owner, isoFromNow(-ago)), is_demo: true, ...patch };
}

function ticketFromBrief(
  brief: Brief,
  o: {
    client_id: string;
    client_name: string;
    status: TicketStatus;
    skills: string[];
    budget_min: number;
    budget_max: number;
    deadline: string | null;
    created_at: string;
    server_id?: string | null;
    is_demo?: boolean;
  },
): Ticket {
  return {
    id: uid('tkt'),
    brief_id: brief.id,
    title: brief.title,
    summary: brief.original_text.replace(/\s+/g, ' ').slice(0, 170).trim() + (brief.original_text.length > 170 ? '…' : ''),
    status: o.status,
    skills: o.skills,
    budget_min: o.budget_min,
    budget_max: o.budget_max,
    deadline: o.deadline,
    readiness_score: brief.readiness_score,
    counts: countItems(brief.items),
    client_id: o.client_id,
    client_name: o.client_name,
    created_at: o.created_at,
    proposals_count: 0,
    server_id: o.server_id ?? null,
    brief,
    is_demo: o.is_demo ?? true,
  };
}

function buildServer(a: {
  ticket: Ticket;
  brief: Brief;
  client_id: string;
  client_name: string;
  freelancer_id: string;
  freelancer_name: string;
  price: number;
  created_at: string;
  statuses?: MilestoneStatus[];
}): ProjectServer {
  const id = uid('srv');
  const channels: Channel[] = [
    { id: uid('ch'), server_id: id, name: 'general', kind: 'general', read_only: false },
    { id: uid('ch'), server_id: id, name: 'progress', kind: 'progress', read_only: false },
    { id: uid('ch'), server_id: id, name: 'requirements', kind: 'requirements', read_only: true },
    { id: uid('ch'), server_id: id, name: 'deliverables', kind: 'deliverables', read_only: false },
  ];
  const milestones: Milestone[] = a.brief.deliverables.map((d, i) => {
    const status = a.statuses?.[i] ?? 'pending';
    const at = (offset: number) => isoFromNow(-offset * DAY);
    const subAt = status === 'submitted' || status === 'accepted' ? at(4 - i / 2) : null;
    const autoAcceptAt = status === 'submitted' ? isoFromNow(5 * DAY) : null;
    return {
      id: uid('ms'),
      server_id: id,
      deliverable_id: d.id,
      title: d.title,
      status,
      is_change_request: d.is_change_request,
      due_date: d.due_date ?? isoFromNow((i + 1) * 7 * DAY).slice(0, 10),
      submission_note: status === 'submitted' || status === 'accepted' ? 'Delivered and ready for review. Notes are in #deliverables.' : null,
      submission_url: status === 'submitted' || status === 'accepted' ? 'https://example.com/preview' : null,
      revision_count: status === 'revision_requested' ? 1 : 0,
      max_revisions: 2,
      revision_notes: status === 'revision_requested' ? 'Please adjust mobile spacing.' : null,
      submitted_at: subAt,
      auto_accept_at: autoAcceptAt,
      accepted_at: status === 'accepted' ? at(3 - i / 2) : null,
      auto_accepted: false,
    };
  });
  const allDone = milestones.length > 0 && milestones.every((m) => m.status === 'accepted');
  const briefCopy = { ...a.brief, deliverables: a.brief.deliverables.map((d) => ({ ...d })) };
  return {
    id,
    ticket_id: a.ticket.id,
    name: a.brief.title,
    status: allDone ? 'completed' : 'active',
    client_id: a.client_id,
    client_name: a.client_name,
    freelancer_id: a.freelancer_id,
    freelancer_name: a.freelancer_name,
    price: a.price,
    brief_version: 1,
    channels,
    milestones,
    change_requests: [],
    brief_versions: [
      {
        id: uid('bv'),
        server_id: id,
        version_number: 1,
        change_request_id: null,
        snapshot_json: briefCopy as unknown as Record<string, unknown>,
        summary: 'Initial agreed brief at kickoff',
        created_at: a.created_at,
      },
    ],
    brief: briefCopy,
    created_at: a.created_at,
  };
}

function seedMessage(
  server: ProjectServer,
  kind: ChannelKind,
  senderId: string | null,
  senderName: string,
  body: string,
  minutesAgo: number,
  type: Message['kind'] = 'text',
  meta: Message['meta'] = null,
): Message {
  const ch = server.channels.find((c) => c.kind === kind) ?? server.channels[0];
  return {
    id: uid('msg'),
    channel_id: ch.id,
    sender_id: senderId,
    sender_name: senderName,
    kind: type,
    body,
    meta,
    created_at: isoFromNow(-minutesAgo * 60_000),
  };
}

function seed(demo: boolean): DB {
  if (!demo) return { v: 4, briefs: [], tickets: [], proposals: [], servers: [], messages: [], reviews: [], disputes: [], invites: [], plans: [] };
  const briefs: Brief[] = [];
  const tickets: Ticket[] = [];
  const proposals: Proposal[] = [];
  const servers: ProjectServer[] = [];
  const messages: Message[] = [];
  const reviews: Review[] = [];

  /* 1 · Completed project: Acme (lets people test reviews immediately) */
  const acme = seedBrief(
    'We need an e-commerce website for Acme Co. to sell our handmade candles. Customers should create accounts with Google login or email and password, add products to a cart, and view order confirmations. Our team needs an admin panel to manage products, orders and inventory. Search with category filters is required. Budget is ₹60,000 and we want it live by 30 Nov. Built with React and Node, hosted on Vercel. We will provide all product photos and descriptions as a CSV. GST invoices needed. Courier via Shiprocket. Two revision rounds, and 30 days of post-launch support.',
    ME,
    0,
    { status: 'completed', created_at: todayAt(14, 30), updated_at: todayAt(14, 30) },
  );
  briefs.push(acme);
  const acmeTicket = ticketFromBrief(acme, { client_id: ME, client_name: ME_NAME, status: 'closed', skills: ['React', 'Node.js', 'E-commerce'], budget_min: 50000, budget_max: 70000, deadline: isoFromNow(-20 * DAY), created_at: isoFromNow(-34 * DAY) });
  const acmeServer = buildServer({ ticket: acmeTicket, brief: acme, client_id: ME, client_name: ME_NAME, freelancer_id: 'fl-aarav', freelancer_name: 'Aarav Mehta', price: 62000, created_at: isoFromNow(-30 * DAY), statuses: acme.deliverables.map(() => 'accepted') });
  acmeTicket.server_id = acmeServer.id;
  acme.ticket_id = acmeTicket.id;
  tickets.push(acmeTicket);
  servers.push(acmeServer);
  proposals.push({ id: uid('prp'), ticket_id: acmeTicket.id, freelancer_id: 'fl-aarav', freelancer_name: 'Aarav Mehta', price: 62000, timeline_days: 30, note: 'I have shipped three D2C storefronts this year.', status: 'accepted', created_at: isoFromNow(-33 * DAY), rating: 4.8, completion_rate: 0.96, reviews_count: 41, is_demo: true });
  messages.push(
    seedMessage(acmeServer, 'general', 'fl-aarav', 'Aarav Mehta', 'Final build is live on the staging domain. Everything in the brief is ticked off.', 60 * 24 * 21),
    seedMessage(acmeServer, 'general', ME, ME_NAME, 'Looks great. Accepting the last milestone now. Thank you!', 60 * 24 * 20),
    seedMessage(acmeServer, 'general', null, 'BriefReady', 'All milestones are accepted. This project is complete and reviews are open.', 60 * 24 * 20, 'system'),
  );
  reviews.push({ id: uid('rev'), server_id: acmeServer.id, reviewer_id: 'fl-aarav', reviewer_name: 'Aarav Mehta', reviewee_id: ME, reviewee_name: ME_NAME, rating: 5, comment: 'Clear brief, quick feedback and timely milestone reviews. A pleasure to work with.', counts_for_ranking: true, ineligible_reason: null, created_at: isoFromNow(-19 * DAY) });

  /* 2 · Open ticket owned by the current user, with incoming proposals */
  const paw = seedBrief(
    "Hi, I'm opening a pet-care service called PawPals in Mumbai. Need a website with booking, pet profiles, login and invoicing. Should be user friendly and cute. Ready in about 6 weeks. Budget around ₹80,000.",
    ME,
    2 * DAY,
  );
  briefs.push(paw);
  const pawTicket = ticketFromBrief(paw, { client_id: ME, client_name: ME_NAME, status: 'open', skills: ['React', 'Node.js', 'UI/UX'], budget_min: 65000, budget_max: 95000, deadline: isoFromNow(42 * DAY), created_at: isoFromNow(-2 * DAY) });
  paw.status = 'published';
  paw.ticket_id = pawTicket.id;
  tickets.push(pawTicket);
  [
    ['fl-aarav', 78000, 38, 'I would build booking and pet profiles on a React and Node stack, with weekly demos. Happy to share a similar booking project.'],
    ['fl-priya', 84000, 30, 'Design-led approach: Figma flows in week one, then build. The “cute” brief suits a custom illustration style.'],
    ['fl-dev', 69000, 45, 'Next.js and Supabase keep the cost low. Auth and bookings can be live within two weeks.'],
  ].forEach(([fid, price, days, note]) => {
    const f = FREELANCER_BY_ID.get(fid as string);
    if (!f) return;
    proposals.push({ id: uid('prp'), ticket_id: pawTicket.id, freelancer_id: f.id, freelancer_name: f.name, price: price as number, timeline_days: days as number, note: note as string, status: 'pending', created_at: isoFromNow(-(10 + proposals.length) * HOUR), rating: f.rating, completion_rate: f.completion_rate, reviews_count: f.reviews_count, is_demo: true });
  });

  /* 3 · Active project where the user is the client (milestones in several states + a scope flag) */
  const spice = seedBrief(
    'We run Spice Route, a restaurant in Thane, and need an online ordering web app. Customers browse the menu, add dishes to a cart, log in, and place orders. Staff need an admin panel to manage orders. Customers get SMS notifications when the order is ready. Budget ₹90,000, live by 15 Jan. Built with Next.js and Supabase on Vercel. Logo and menu photos provided by us. Two revision rounds, 30 days of post-launch support.',
    ME,
    9 * DAY,
  );
  briefs.push(spice);
  const spiceTicket = ticketFromBrief(spice, { client_id: ME, client_name: ME_NAME, status: 'in_progress', skills: ['Next.js', 'Supabase'], budget_min: 80000, budget_max: 100000, deadline: isoFromNow(40 * DAY), created_at: isoFromNow(-9 * DAY) });
  const spiceServer = buildServer({ ticket: spiceTicket, brief: spice, client_id: ME, client_name: ME_NAME, freelancer_id: 'fl-priya', freelancer_name: 'Priya Nair', price: 88000, created_at: isoFromNow(-7 * DAY), statuses: ['accepted', 'accepted', 'in_progress', 'submitted', 'pending', 'pending'] });
  spice.status = 'published';
  spice.ticket_id = spiceTicket.id;
  spiceTicket.server_id = spiceServer.id;
  tickets.push(spiceTicket);
  servers.push(spiceServer);
  proposals.push({ id: uid('prp'), ticket_id: spiceTicket.id, freelancer_id: 'fl-priya', freelancer_name: 'Priya Nair', price: 88000, timeline_days: 40, note: 'Design and build, with weekly check-ins.', status: 'accepted', created_at: isoFromNow(-8 * DAY), rating: 4.9, completion_rate: 0.93, reviews_count: 27, is_demo: true });
  const flag: ScopeFlagMeta = {
    status: 'open',
    change_type: 'addition',
    quote: 'Can you also add table reservations? Customers keep asking for it.',
    explanation: '“table reservations” is not covered by any deliverable in the verified brief. Adding it would extend the agreed scope.',
    change_title: 'Add table reservations',
    triggered_by: ME_NAME,
  };
  messages.push(
    seedMessage(spiceServer, 'general', 'fl-priya', 'Priya Nair', 'Kickoff done. Login and cart are accepted. I am working on order tracking now.', 60 * 24 * 3),
    seedMessage(spiceServer, 'general', ME, ME_NAME, 'Perfect. Menu photos are in #deliverables.', 60 * 24 * 3 - 20),
    seedMessage(spiceServer, 'deliverables', ME, ME_NAME, 'menu-photos.zip', 60 * 24 * 3 - 25, 'file', { name: 'menu-photos.zip', size: 4_820_000, url: null }),
    seedMessage(spiceServer, 'general', 'fl-priya', 'Priya Nair', 'Order tracking flow is ready for review in the deliverables tab.', 60 * 5),
    seedMessage(spiceServer, 'general', ME, ME_NAME, 'Can you also add table reservations? Customers keep asking for it.', 42),
    seedMessage(spiceServer, 'general', null, 'Scope Guard', 'Possible scope change detected', 41, 'scope_flag', flag),
  );

  /* 4 · Active project where the user is the freelancer (accepted proposal, ready for the Workspace) */
  const yoga = seedBrief(
    'Booking website for our yoga studio called Prana Flow: class schedule, online booking, login for members, and email reminders. Budget ₹55,000, launch by 10 Feb. Built with React and Supabase. Logo ready from us and we will provide photos. Two revision rounds.',
    'client-neha',
    12 * DAY,
  );
  briefs.push(yoga);
  const yogaTicket = ticketFromBrief(yoga, { client_id: 'client-neha', client_name: 'Neha Kapoor', status: 'in_progress', skills: ['React', 'Supabase'], budget_min: 45000, budget_max: 60000, deadline: isoFromNow(60 * DAY), created_at: isoFromNow(-12 * DAY) });
  const yogaServer = buildServer({ ticket: yogaTicket, brief: yoga, client_id: 'client-neha', client_name: 'Neha Kapoor', freelancer_id: ME, freelancer_name: ME_NAME, price: 52000, created_at: isoFromNow(-5 * DAY), statuses: ['accepted', 'in_progress', 'pending', 'pending'] });
  yogaTicket.server_id = yogaServer.id;
  tickets.push(yogaTicket);
  servers.push(yogaServer);
  proposals.push({ id: uid('prp'), ticket_id: yogaTicket.id, freelancer_id: ME, freelancer_name: ME_NAME, price: 52000, timeline_days: 45, note: 'React and Supabase, weekly demos, reminders via email.', assumptions: [], status: 'accepted', created_at: isoFromNow(-6 * DAY), rating: 0, completion_rate: 0, reviews_count: 0, is_demo: true });
  messages.push(
    seedMessage(yogaServer, 'general', 'client-neha', 'Neha Kapoor', 'Welcome aboard! Member login is accepted and class schedule is now in progress.', 60 * 24 * 4),
    seedMessage(yogaServer, 'general', ME, ME_NAME, 'Thanks Neha. I will post progress here and upload builds in #deliverables.', 60 * 24 * 4 - 15),
  );

  /* 5 · Open tickets from other clients (the freelancer Find Work board) */
  const board: Array<{ text: string; client: string; name: string; skills: string[]; min: number; max: number; days: number; ago: number }> = [
    { text: 'Looking for a mobile app (Android and iOS) for our home-cooked meals delivery in Pune. Customers log in with phone OTP, browse chefs, and place orders. Chefs need a dashboard to accept orders. We want it clean and fast. Budget ₹2,50,000 to ₹3,00,000. Need a beta in 3 months. Flutter preferred.', client: 'client-rahul', name: 'Rahul Verma', skills: ['Flutter', 'Firebase', 'UI/UX'], min: 250000, max: 300000, days: 90, ago: 5 * HOUR },
    { text: 'Landing page for our fintech startup called Finwise with a waitlist form and email notifications. It should look premium and clean. Around ₹25,000. Need it in 2 weeks. SEO is important. Maybe a blog later.', client: 'client-maya', name: 'Maya Kulkarni', skills: ['Webflow', 'Figma', 'SEO'], min: 20000, max: 30000, days: 14, ago: 1 * DAY },
    { text: 'Internal analytics dashboard for our logistics team: reports on delivery delays, charts, CSV export, login for 15 staff. Python backend preferred. Budget ₹1,20,000. Deadline 15 Jan. Should be easy to use.', client: 'client-sanjay', name: 'Sanjay Gupta', skills: ['Python', 'Data Visualization', 'PostgreSQL'], min: 100000, max: 130000, days: 40, ago: 2 * DAY },
    { text: 'We run a dental clinic called SmileCare and want an appointment booking website. Patients should be able to book online and get SMS reminders. Something simple and trustworthy. Budget is flexible.', client: 'client-anita', name: 'Dr. Anita Rao', skills: ['React', 'Node.js'], min: 40000, max: 80000, days: 45, ago: 3 * DAY },
  ];
  board.forEach((b, i) => {
    const brief = seedBrief(b.text, b.client, b.ago);
    briefs.push(brief);
    const t = ticketFromBrief(brief, { client_id: b.client, client_name: b.name, status: 'open', skills: b.skills, budget_min: b.min, budget_max: b.max, deadline: isoFromNow(b.days * DAY), created_at: isoFromNow(-b.ago) });
    brief.status = 'published';
    brief.ticket_id = t.id;
    tickets.push(t);
    const f = FREELANCERS[(i * 3 + 2) % FREELANCERS.length];
    const price = Math.round((b.min + b.max) / 2 / 500) * 500;
    // Another freelancer has applied to every ticket, so "N other freelancers applied" has something to show.
    proposals.push({ id: uid('prp'), ticket_id: t.id, freelancer_id: f.id, freelancer_name: f.name, price, timeline_days: Math.round(b.days * 0.8), note: 'Happy to take this on.', status: 'pending', created_at: isoFromNow(-b.ago / 2), rating: f.rating, completion_rate: f.completion_rate, reviews_count: f.reviews_count, is_demo: true });
    // The user has already applied to the first one, so the Applied filter is populated.
    if (i === 0) proposals.push({ id: uid('prp'), ticket_id: t.id, freelancer_id: ME, freelancer_name: ME_NAME, price: price - 10000, timeline_days: b.days, note: 'Flutter with Firebase auth, clean chef dashboard, beta in 10 weeks.', assumptions: [], status: 'pending', created_at: isoFromNow(-2 * HOUR), rating: 0, completion_rate: 0, reviews_count: 0, is_demo: true });
  });

  return { v: 4, briefs, tickets, proposals, servers, messages, reviews, disputes: [], invites: [], plans: [] };
}

/* ───────── shared internals ───────── */

function ticketView(t: Ticket, full: boolean): Ticket {
  const proposals_count = db().proposals.filter((p) => p.ticket_id === t.id && p.status !== 'withdrawn').length;
  const my_proposal = db().proposals.find((p) => p.ticket_id === t.id && isMine(p.freelancer_id)) ?? null;
  const tbcItems = (t.brief?.items ?? []).filter((i) => i.status === 'unclear' || i.status === 'missing');
  const tbc_count = t.counts?.tbc ?? tbcItems.length;
  const tbc_factor = tbc_count === 0
    ? 'Clear scope (0 TBC items)'
    : `${tbc_count} TBC ${tbc_count === 1 ? 'item' : 'items'} — exclude or list as assumptions when quoting`;
  const { brief, ...rest } = t;
  if (!full) return { ...rest, proposals_count, tbc_count, tbc_factor, my_proposal };
  return { ...rest, brief, proposals_count, tbc_count, tbc_factor, my_proposal };
}

function findServer(id: string): ProjectServer {
  const s = db().servers.find((x) => x.id === id);
  if (!s) throw new Error('Project server not found');
  return s;
}

function findServerByChannel(channelId: string): ProjectServer | undefined {
  return db().servers.find((s) => s.channels.some((c) => c.id === channelId));
}

function postSystem(server: ProjectServer, text: string, kind: ChannelKind = 'general'): Message {
  const ch = server.channels.find((c) => c.kind === kind) ?? server.channels[0];
  const m: Message = { id: uid('msg'), channel_id: ch.id, sender_id: null, sender_name: 'BriefReady', kind: 'system', body: text, meta: null, created_at: new Date().toISOString() };
  db().messages.push(m);
  return m;
}

function publishTicket(ticket: Ticket, brief: Brief): void {
  const openCount = db().tickets.filter((t) => isMine(t.client_id) && t.status === 'open' && t.id !== ticket.id).length;
  if (openCount >= 5) throw new Error('You already have 5 open tickets. Close or cancel one before publishing another.');
  ticket.status = 'open';
  ticket.brief = { ...brief, status: 'published', ticket_id: ticket.id };
  ticket.readiness_score = brief.readiness_score;
  ticket.counts = countItems(brief.items);
  brief.status = 'published';
  brief.ticket_id = ticket.id;
}

function refreshServerState(server: ProjectServer): void {
  if (server.milestones.length > 0 && server.milestones.every((m) => m.status === 'accepted') && server.status !== 'completed') {
    server.status = 'completed';
    const brief = db().briefs.find((b) => b.ticket_id === server.ticket_id);
    if (brief) brief.status = 'completed';
    const ticket = db().tickets.find((t) => t.id === server.ticket_id);
    if (ticket) ticket.status = 'closed';
    emit({ type: 'insert', message: postSystem(server, 'All milestones are accepted. This project is complete and reviews are now open.') });
  }
}

/* ───────── plan helpers ───────── */

function latestPlan(serverId: string): ProjectPlan | null {
  return db().plans.find((p) => p.server_id === serverId) ?? null;
}

function ensureProgressChannel(server: ProjectServer): Channel {
  const found = server.channels.find((c) => c.kind === 'progress');
  if (found) return found;
  const ch: Channel = { id: uid('ch'), server_id: server.id, name: 'progress', kind: 'progress', read_only: false };
  const at = Math.max(1, server.channels.findIndex((c) => c.kind === 'general') + 1);
  server.channels.splice(at, 0, ch);
  return ch;
}

function polishMonths(months: PlanMonth[]): void {
  for (const m of months) {
    m.title = polishText(m.title);
    m.focus = polishText(m.focus);
    for (const t of m.tasks) t.title = polishText(t.title);
    for (const ms of m.milestones) ms.title = polishText(ms.title);
  }
}

function applyPlanEdit(serverId: string, input: PlanSaveInput, strict: boolean): ProjectPlan {
  const server = findServer(serverId);
  const plan = latestPlan(serverId);
  if (!plan) throw new Error('Generate the plan first');
  if (!isMine(server.freelancer_id)) throw new Error('Only the freelancer on this project can edit the plan');
  if (plan.status === 'pending_client' || plan.status === 'accepted') throw new Error('The plan is with the client or accepted, so it is locked');
  const months = normalizeMonths(input.months);
  polishMonths(months);
  input = { ...input, plan_note: polishText(input.plan_note, { sentence: true }), cost_note: polishText(input.cost_note, { sentence: true }) };
  if (months.length === 0 || months.some((m) => m.tasks.length === 0)) throw new Error('Every month needs at least one task');
  if (months.length > 12) throw new Error('A plan can span at most 12 months');
  const cost = estimateCost(months, unresolvedCount(plan.summary));
  const changedPlan = planDiffers(months, plan.baseline);
  const finalCost = input.final_cost == null ? cost.total : Math.round(input.final_cost);
  if (strict) {
    if (changedPlan && input.plan_note.trim().length < 20) throw new Error('Explain your approach for the plan changes (at least 20 characters)');
    if (finalCost !== cost.total && input.cost_note.trim().length < 20) throw new Error('Explain why your price differs from the estimate (at least 20 characters)');
  }
  plan.months = months;
  plan.cost = cost;
  plan.final_cost = finalCost;
  plan.plan_note = input.plan_note.trim();
  plan.cost_note = input.cost_note.trim();
  plan.status = 'draft';
  plan.updated_at = new Date().toISOString();
  return plan;
}

/** Accepted plan => milestones carry the plan's due dates, and extra plan milestones are added. */
function applyPlanToMilestones(server: ProjectServer, plan: ProjectPlan): void {
  for (const month of plan.months) {
    for (const pm of month.milestones) {
      const existing = server.milestones.find((m) => (pm.deliverable_id && m.deliverable_id === pm.deliverable_id) || m.title === pm.title);
      if (existing) {
        existing.due_date = pm.due_date;
      } else {
        const ms: Milestone = {
          id: uid('ms'),
          server_id: server.id,
          deliverable_id: pm.deliverable_id ?? null,
          title: pm.title,
          status: 'pending',
          due_date: pm.due_date,
          submission_note: null,
          submission_url: null,
          revision_count: 0,
          max_revisions: 2,
          submitted_at: null,
          auto_accept_at: null,
          accepted_at: null,
        };
        server.milestones.push(ms);
        emitServerMilestone(server.id, ms);
      }
    }
  }
}

/* ───────── public mock API ───────── */

export const mock = {
  briefs: {
    async list(): Promise<Brief[]> {
      await delay(200);
      return out(db().briefs.filter((b) => isMine(b.owner_id)).sort((a, b) => +new Date(b.created_at) - +new Date(a.created_at)));
    },
    async get(id: string): Promise<Brief> {
      await delay(150);
      const b = db().briefs.find((x) => x.id === id);
      if (!b) throw new Error('Brief not found');
      return out(b);
    },
    async analyze(text: string): Promise<Brief> {
      await delay(1100);
      const brief = { ...createBriefFromText(text, me.id), is_demo: true };
      db().briefs.push(brief);
      save();
      return out(brief);
    },
    async reply(id: string, text: string): Promise<Brief> {
      await delay(650);
      const b = db().briefs.find((x) => x.id === id);
      if (!b) throw new Error('Brief not found');
      const { brief } = applyReply(b, text);
      Object.assign(b, brief);
      save();
      return out(b);
    },
    async update(id: string, patch: BriefPatch): Promise<Brief> {
      const b = db().briefs.find((x) => x.id === id);
      if (!b) throw new Error('Brief not found');
      if (patch.title !== undefined) b.title = patch.title;
      if (patch.deliverables) b.deliverables = patch.deliverables;
      b.updated_at = new Date().toISOString();
      b.readiness_score = readiness(b.items);
      save();
      return out(b);
    },
    async delete(id: string): Promise<void> {
      await delay(200);
      const data = db();
      const idx = data.briefs.findIndex((x) => x.id === id && isMine(x.owner_id));
      if (idx === -1) throw new Error('Brief not found');
      data.briefs.splice(idx, 1);
      data.tickets.forEach((t) => {
        if (t.brief_id === id) t.brief_id = '';
      });
      save();
    },
  },

  tickets: {
    async list(f: TicketFilters): Promise<Ticket[]> {
      await delay(250);
      // The board shows other clients' tickets (sample ones only when Demo data is on) and tickets created in this browser,
      // so one person can publish as a client and apply as a freelancer. Seeded tickets owned by the user stay off it.
      let rows = db().tickets.filter((t) => (f.mine ? isMine(t.client_id) : t.status === 'open' && !(t.is_demo && isMine(t.client_id))));
      if (f.q) {
        const q = f.q.toLowerCase();
        rows = rows.filter((t) => `${t.title} ${t.summary} ${t.skills.join(' ')}`.toLowerCase().includes(q));
      }
      if (f.skill) rows = rows.filter((t) => t.skills.some((s) => s.toLowerCase() === f.skill?.toLowerCase()));
      if (f.budget_min) rows = rows.filter((t) => t.budget_max >= (f.budget_min as number));
      if (f.budget_max) rows = rows.filter((t) => t.budget_min <= (f.budget_max as number));
      return out(rows.sort((a, b) => +new Date(b.created_at) - +new Date(a.created_at)).map((t) => ticketView(t, false)));
    },
    async get(id: string): Promise<Ticket> {
      await delay(200);
      const t = db().tickets.find((x) => x.id === id);
      if (!t) throw new Error('Ticket not found');
      return out(ticketView(t, true));
    },
    async create(input: TicketCreateInput): Promise<Ticket> {
      await delay(500);
      const brief = db().briefs.find((b) => b.id === input.brief_id);
      if (!brief) throw new Error('Brief not found');
      const existing = db().tickets.find((t) => t.brief_id === brief.id && t.status === 'draft');
      const ticket =
        existing ??
        ticketFromBrief(brief, { client_id: me.id, client_name: me.name, status: 'draft', skills: input.skills, budget_min: input.budget_min, budget_max: input.budget_max, deadline: input.deadline, created_at: new Date().toISOString(), is_demo: false });
      ticket.skills = input.skills;
      ticket.budget_min = input.budget_min;
      ticket.budget_max = input.budget_max;
      ticket.deadline = input.deadline;
      ticket.brief = { ...brief };
      ticket.readiness_score = brief.readiness_score;
      ticket.counts = countItems(brief.items);
      if (!existing) db().tickets.push(ticket);
      brief.ticket_id = ticket.id;
      if (input.publish) publishTicket(ticket, brief);
      save();
      return out(ticketView(ticket, false));
    },
    async publish(id: string): Promise<Ticket> {
      await delay(400);
      const t = db().tickets.find((x) => x.id === id);
      if (!t) throw new Error('Ticket not found');
      const brief = db().briefs.find((b) => b.id === t.brief_id);
      if (!brief) throw new Error('Brief not found');
      publishTicket(t, brief);
      save();
      return out(ticketView(t, false));
    },
    async proposals(id: string): Promise<Proposal[]> {
      await delay(250);
      return out(db().proposals.filter((p) => p.ticket_id === id).sort((a, b) => +new Date(b.created_at) - +new Date(a.created_at)));
    },
    async draftProposal(id: string): Promise<ProposalDraft> {
      await delay(400);
      const t = db().tickets.find((x) => x.id === id);
      if (!t) throw new Error('Ticket not found');
      const items = t.brief?.items ?? [];
      const confirmed = items.filter((i) => i.status === 'confirmed').map((i) => i.title);
      const tbcItems = items.filter((i) => i.status === 'unclear' || i.status === 'missing').map((i) => `${i.title}${i.question ? ` (${i.question})` : ''}`);
      const total = confirmed.length + tbcItems.length;
      const ratio = total > 0 ? tbcItems.length / total : 0;
      const tbcFactor = ratio === 0
        ? 'Low risk — 0 TBC items in this brief'
        : `${tbcItems.length}/${total} items are TBC (${Math.round(ratio * 100)}%) — excluded from base quote`;
      const lo = t.budget_min || 15000;
      const hi = t.budget_max || Math.max(lo, 40000);
      const suggestedPrice = Math.round((lo + (hi - lo) * Math.max(0.3, 1 - ratio * 0.5)) / 500) * 500;
      const suggestedDays = Math.max(7, Math.min(120, 10 + confirmed.length * 4));
      const assumptions = tbcItems.map((item) => `Excluded / assumed until confirmed: ${item}`);
      const noteLines = [
        `Proposal for ${t.title} (quoting Confirmed items only):`,
        ...confirmed.slice(0, 6).map((c) => `- ${c}`),
        ...(assumptions.length ? ['', 'Assumptions / TBC items (to be confirmed before start):', ...assumptions.map((a) => `- ${a}`)] : []),
      ];
      return {
        ticket_id: t.id,
        suggested_price: suggestedPrice,
        suggested_timeline_days: suggestedDays,
        proposal_note: noteLines.join('\n'),
        confirmed_scope_summary: confirmed,
        assumptions,
        tbc_items: tbcItems,
        tbc_factor: tbcFactor,
        degraded: false,
      };
    },
    async submitProposal(id: string, input: ProposalInput): Promise<Proposal> {
      await delay(500);
      const t = db().tickets.find((x) => x.id === id);
      if (!t || t.status !== 'open') throw new Error('This ticket is no longer open for proposals');
      // Demo mode has a single browser user who can switch between client and freelancer, so self-bids are allowed here.
      if (db().proposals.some((p) => p.ticket_id === id && isMine(p.freelancer_id) && p.status !== 'withdrawn')) {
        throw new Error('You have already submitted a proposal');
      }
      const p: Proposal = {
        id: uid('prp'),
        ticket_id: id,
        freelancer_id: me.id,
        freelancer_name: me.name,
        price: input.price,
        timeline_days: input.timeline_days,
        note: input.note,
        assumptions: input.assumptions ?? [],
        status: 'pending',
        created_at: new Date().toISOString(),
        rating: 0,
        completion_rate: 0,
        reviews_count: 0,
      };
      db().proposals.push(p);
      save();
      return out(p);
    },
    async acceptProposal(proposalId: string): Promise<ProjectServer | null> {
      await delay(400);
      const p = db().proposals.find((x) => x.id === proposalId);
      if (!p) throw new Error('Proposal not found');
      const t = db().tickets.find((x) => x.id === p.ticket_id);
      if (!t) throw new Error('Ticket not found');
      if (!isMine(t.client_id)) throw new Error('Only the ticket owner can accept a proposal');
      if (t.status !== 'open') throw new Error('This ticket already has an accepted proposal');
      if (p.status === 'accepted_pending_confirmation') return null;
      if (p.status !== 'pending') throw new Error('Proposal is not eligible for acceptance');
      p.status = 'accepted_pending_confirmation';
      p.accepted_at = new Date().toISOString();
      p.confirmation_expires_at = new Date(Date.now() + 72 * 3_600_000).toISOString();
      save();
      return null;
    },
    async confirmProposal(proposalId: string): Promise<ProjectServer> {
      await delay(700);
      const p = db().proposals.find((x) => x.id === proposalId);
      if (!p) throw new Error('Proposal not found');
      if (!isMine(p.freelancer_id)) throw new Error('Only the proposal author can confirm');
      const t = db().tickets.find((x) => x.id === p.ticket_id);
      if (!t) throw new Error('Ticket not found');
      if (p.status === 'accepted' && t.server_id) {
        const existing = db().servers.find((s) => s.id === t.server_id);
        if (existing) return out(existing);
      }
      if (p.status === 'accepted_pending_confirmation' && p.confirmation_expires_at && new Date(p.confirmation_expires_at).getTime() <= Date.now()) {
        p.status = 'expired';
        save();
        throw new Error('Confirmation window expired.');
      }
      if (p.status !== 'accepted_pending_confirmation') throw new Error('Proposal is not awaiting confirmation');
      const brief = t.brief ?? db().briefs.find((b) => b.id === t.brief_id);
      if (!brief) throw new Error('Brief not found');
      const server = buildServer({ ticket: t, brief, client_id: t.client_id, client_name: t.client_name, freelancer_id: p.freelancer_id, freelancer_name: p.freelancer_name, price: p.price, created_at: new Date().toISOString() });
      db().proposals.forEach((x) => {
        if (x.ticket_id === t.id) x.status = x.id === p.id ? 'accepted' : 'rejected';
      });
      t.status = 'assigned';
      t.server_id = server.id;
      db().servers.push(server);
      const general = server.channels[0];
      db().messages.push(
        { id: uid('msg'), channel_id: general.id, sender_id: null, sender_name: 'BriefReady', kind: 'system', body: `Project server created (Brief v1). ${server.milestones.length} deliverable milestones were created from the verified brief. Requirements are pinned in #requirements. Plan and progress live in #progress.`, meta: null, created_at: new Date().toISOString() },
      );
      save();
      return out(server);
    },
    async declineProposal(proposalId: string): Promise<{ proposal_id: string; status: string }> {
      await delay(400);
      const p = db().proposals.find((x) => x.id === proposalId);
      if (!p) throw new Error('Proposal not found');
      if (!isMine(p.freelancer_id)) throw new Error('Only the proposal author can decline');
      if (p.status === 'accepted_pending_confirmation' && p.confirmation_expires_at && new Date(p.confirmation_expires_at).getTime() <= Date.now()) {
        p.status = 'expired';
        save();
        throw new Error('Confirmation window expired.');
      }
      if (p.status !== 'accepted_pending_confirmation') throw new Error('Proposal is not awaiting confirmation');
      p.status = 'rejected';
      save();
      return { proposal_id: p.id, status: 'rejected' };
    },
    async withdrawProposal(proposalId: string): Promise<{ proposal_id: string; ticket_id: string; ticket_status: string; server_archived: boolean }> {
      await delay(400);
      const p = db().proposals.find((x) => x.id === proposalId);
      if (!p) throw new Error('Proposal not found');
      if (!isMine(p.freelancer_id)) throw new Error('Only the proposal author can withdraw');
      const t = db().tickets.find((x) => x.id === p.ticket_id);
      if (!t) throw new Error('Ticket not found');
      p.status = 'withdrawn';
      let serverArchived = false;
      if (t.status === 'assigned') {
        t.status = 'open';
        if (t.server_id) {
          const srv = db().servers.find((s) => s.id === t.server_id);
          if (srv) {
            srv.status = 'archived';
            serverArchived = true;
          }
          t.server_id = null;
        }
      }
      save();
      return { proposal_id: p.id, ticket_id: t.id, ticket_status: t.status, server_archived: serverArchived };
    },
    async raiseDispute(ticketId: string, reason: string): Promise<Dispute> {
      await delay(400);
      const t = db().tickets.find((x) => x.id === ticketId);
      if (!t) throw new Error('Ticket not found');
      const d: Dispute = {
        id: uid('dsp'),
        ticket_id: t.id,
        server_id: t.server_id ?? null,
        raised_by: me.id,
        reason,
        status: 'open',
        resolution: null,
        resolution_note: null,
        resolved_by: null,
        resolved_at: null,
        created_at: new Date().toISOString(),
      };
      t.status = 'disputed';
      if (t.server_id) {
        const srv = db().servers.find((s) => s.id === t.server_id);
        if (srv) srv.status = 'disputed';
      }
      db().disputes.push(d);
      save();
      return out(d);
    },
    async matches(id: string): Promise<FreelancerResult[]> {
      await delay(350);
      const t = db().tickets.find((x) => x.id === id);
      if (!t) throw new Error('Ticket not found');
      const tokens = tokenize(`${t.skills.join(' ')} ${t.title} ${(t.brief?.deliverables ?? []).map((d) => d.title).join(' ')}`);
      const skillSet = new Set(t.skills.map((s) => s.toLowerCase()));
      const mid = (t.budget_min + t.budget_max) / 2;
      return rankFreelancers(tokens, {}, (f) => {
        const shared = f.skills.filter((s) => skillSet.has(s.toLowerCase()));
        const reasons: string[] = [];
        if (shared.length > 0) reasons.push(`Matches ${shared.slice(0, 3).join(', ')}`);
        if (f.availability === 'available') reasons.push('Available now');
        if (f.min_project_budget <= mid * 1.1) reasons.push('Project floor fits the budget');
        if (f.completion_rate >= 0.95) reasons.push(`${Math.round(f.completion_rate * 100)}% completion`);
        return reasons;
      });
    },
    async invite(ticketId: string, freelancerId: string): Promise<void> {
      await delay(250);
      db().invites.push(`${ticketId}:${freelancerId}`);
      save();
    },
  },

  admin: {
    async disputes(statusFilter?: 'open' | 'resolved'): Promise<Dispute[]> {
      await delay(200);
      const rows = db().disputes;
      return out(statusFilter ? rows.filter((d) => d.status === statusFilter) : rows);
    },
    async resolveDispute(disputeId: string, resolution: 'resume' | 'complete' | 'cancel', note: string): Promise<Dispute> {
      await delay(350);
      const d = db().disputes.find((x) => x.id === disputeId);
      if (!d) throw new Error('Dispute not found');
      d.status = 'resolved';
      d.resolution = resolution;
      d.resolution_note = note;
      d.resolved_by = me.id;
      d.resolved_at = new Date().toISOString();
      const t = db().tickets.find((x) => x.id === d.ticket_id);
      if (t) {
        t.status = resolution === 'cancel' ? 'cancelled' : resolution === 'complete' ? 'completed' : 'in_progress';
      }
      if (d.server_id) {
        const srv = db().servers.find((s) => s.id === d.server_id);
        if (srv) srv.status = resolution === 'complete' ? 'completed' : resolution === 'cancel' ? 'archived' : 'active';
      }
      save();
      return out(d);
    },
  },

  search: {
    async freelancers(params: FreelancerSearchParams): Promise<FreelancerResult[]> {
      await delay(250);
      return rankFreelancers(tokenize(params.q ?? ''), params);
    },
  },

  servers: {
    async list(): Promise<ProjectServer[]> {
      await delay(200);
      return out(db().servers.filter((s) => isMine(s.client_id) || isMine(s.freelancer_id)).sort((a, b) => +new Date(b.created_at) - +new Date(a.created_at)));
    },
    async get(id: string): Promise<ProjectServer> {
      await delay(120);
      return out(findServer(id));
    },
    async createChannel(serverId: string, name: string): Promise<Channel> {
      await delay(200);
      const s = findServer(serverId);
      const clean = name.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
      if (!clean) throw new Error('Channel names can use letters, numbers and dashes');
      if (s.channels.some((c) => c.name === clean)) throw new Error(`#${clean} already exists`);
      const ch: Channel = { id: uid('ch'), server_id: serverId, name: clean, kind: 'custom', read_only: false };
      s.channels.push(ch);
      save();
      return out(ch);
    },
    async messages(channelId: string): Promise<Message[]> {
      await delay(150);
      return out(db().messages.filter((m) => m.channel_id === channelId).sort((a, b) => +new Date(a.created_at) - +new Date(b.created_at)));
    },
    async sendMessage(channelId: string, input: SendMessageInput): Promise<Message> {
      const server = findServerByChannel(channelId);
      const channel = server?.channels.find((c) => c.id === channelId);
      if (!server || !channel) throw new Error('Channel not found');
      if (channel.read_only) throw new Error('#requirements is read-only. Propose changes as a change request instead.');
      const m: Message = { id: uid('msg'), channel_id: channelId, sender_id: me.id, sender_name: me.name, kind: input.kind ?? 'text', body: input.body, meta: (input.meta as FileMeta | null | undefined) ?? null, created_at: new Date().toISOString() };
      db().messages.push(m);
      save();
      emit({ type: 'insert', message: m });

      // Scope Guard: the real backend runs this asynchronously and the flag arrives over Realtime.
      if (m.kind === 'text') {
        const drift = detectScopeDrift(input.body, server.brief);
        if (drift) {
          setTimeout(() => {
            const flag: Message = {
              id: uid('msg'),
              channel_id: channelId,
              sender_id: null,
              sender_name: 'Scope Guard',
              kind: 'scope_flag',
              body: 'Possible scope change detected',
              meta: { status: 'open', change_type: drift.change_type, quote: drift.quote, explanation: drift.explanation, change_title: drift.change_title, triggered_by: me.name },
              created_at: new Date().toISOString(),
            };
            db().messages.push(flag);
            save();
            emit({ type: 'insert', message: flag });
          }, 1100);
        }
      }
      return out(m);
    },
    async briefVersions(serverId: string): Promise<BriefVersion[]> {
      await delay(120);
      return out(findServer(serverId).brief_versions ?? []);
    },
    async resolveFlag(messageId: string, action: 'accept' | 'dismiss'): Promise<{ message: Message; server: ProjectServer; change_request?: ChangeRequest | null; brief_version?: BriefVersion | null }> {
      await delay(350);
      const m = db().messages.find((x) => x.id === messageId);
      const server = m ? findServerByChannel(m.channel_id) : undefined;
      if (!m || m.kind !== 'scope_flag' || !server) throw new Error('Scope alert not found');
      const meta = m.meta as ScopeFlagMeta;
      if (meta.status === 'dismissed' || meta.status === 'accepted') {
        return { message: out(m), server: out(server) };
      }
      if (action === 'dismiss') {
        meta.status = 'dismissed';
        save();
        emit({ type: 'update', message: m });
        return { message: out(m), server: out(server) };
      }
      const isClient = isMine(server.client_id);
      const isFreelancer = isMine(server.freelancer_id);
      server.change_requests = server.change_requests ?? [];
      let cr = server.change_requests.find((c) => c.id === meta.change_request_id);
      if (!cr) {
        cr = {
          id: uid('cr'),
          server_id: server.id,
          message_id: m.id,
          title: meta.change_title,
          description: meta.quote,
          status: 'pending',
          proposed_by: me.id,
          client_accepted: false,
          freelancer_accepted: false,
          created_at: new Date().toISOString(),
        };
        server.change_requests.push(cr);
      }
      if (isClient) cr.client_accepted = true;
      if (isFreelancer) cr.freelancer_accepted = true;
      meta.change_request_id = cr.id;
      meta.client_accepted = cr.client_accepted;
      meta.freelancer_accepted = cr.freelancer_accepted;
      meta.status = 'pending_approval';
      cr.status = cr.client_accepted ? 'accepted_client' : cr.freelancer_accepted ? 'accepted_freelancer' : 'pending';
      save();
      emit({ type: 'update', message: m });
      return { message: out(m), server: out(server), change_request: out(cr), brief_version: null };
    },
    async acceptChangeRequest(changeRequestId: string): Promise<{ change_request: ChangeRequest; brief_version?: BriefVersion | null; server: ProjectServer }> {
      await delay(350);
      const server = db().servers.find((s) => (s.change_requests ?? []).some((c) => c.id === changeRequestId));
      const cr = server?.change_requests?.find((c) => c.id === changeRequestId);
      if (!server || !cr) throw new Error('Change request not found');
      if (isMine(server.client_id)) cr.client_accepted = true;
      if (isMine(server.freelancer_id)) cr.freelancer_accepted = true;

      const msg = cr.message_id ? db().messages.find((m) => m.id === cr.message_id) : undefined;
      let bv: BriefVersion | null = null;
      if (cr.client_accepted && cr.freelancer_accepted) {
        cr.status = 'accepted';
        const dl = { id: uid('dl'), title: cr.title, done: false, source_item_id: null, is_change_request: true };
        const qa = server.brief.deliverables.findIndex((d) => d.source_item_id === 'qa-handover');
        server.brief.deliverables.splice(qa >= 0 ? qa : server.brief.deliverables.length, 0, dl);
        server.brief.change_requests.push({ id: cr.id, title: cr.title, quote: cr.description, created_at: new Date().toISOString() });
        const ms: Milestone = {
          id: uid('ms'),
          server_id: server.id,
          deliverable_id: dl.id,
          title: cr.title,
          status: 'pending',
          is_change_request: true,
          due_date: null,
          submission_note: null,
          submission_url: null,
          revision_count: 0,
          max_revisions: 2,
          revision_notes: null,
          submitted_at: null,
          auto_accept_at: null,
          accepted_at: null,
          auto_accepted: false,
        };
        server.milestones.push(ms);
        emitServerMilestone(server.id, ms);
        server.brief_versions = server.brief_versions ?? [];
        const nextVer = (server.brief_versions.length ? Math.max(...server.brief_versions.map((v) => v.version_number)) : 1) + 1;
        server.brief_version = nextVer;
        bv = {
          id: uid('bv'),
          server_id: server.id,
          version_number: nextVer,
          change_request_id: cr.id,
          snapshot_json: out(server.brief) as unknown as Record<string, unknown>,
          summary: `Brief v${nextVer}: ${cr.title}`,
          created_at: new Date().toISOString(),
        };
        server.brief_versions.push(bv);
        emitServerBriefVersion(server.id, bv);
        if (msg?.meta) {
          const meta = msg.meta as ScopeFlagMeta;
          meta.status = 'accepted';
          meta.client_accepted = true;
          meta.freelancer_accepted = true;
          emit({ type: 'update', message: msg });
        }
        const ch = (msg ? server.channels.find((c) => c.id === msg.channel_id)?.kind : undefined) ?? 'general';
        emit({ type: 'insert', message: postSystem(server, `Both parties accepted "${cr.title}". Brief v${nextVer} and a new deliverable milestone were created.`, ch) });
      } else {
        cr.status = cr.client_accepted ? 'accepted_client' : 'accepted_freelancer';
        if (msg?.meta) {
          const meta = msg.meta as ScopeFlagMeta;
          meta.client_accepted = cr.client_accepted;
          meta.freelancer_accepted = cr.freelancer_accepted;
          emit({ type: 'update', message: msg });
        }
      }
      save();
      return { change_request: out(cr), brief_version: bv ? out(bv) : null, server: out(server) };
    },
  },

  milestones: {
    async start(id: string): Promise<ProjectServer> {
      await delay(350);
      const server = db().servers.find((s) => s.milestones.some((m) => m.id === id));
      const ms = server?.milestones.find((m) => m.id === id);
      if (!server || !ms) throw new Error('Milestone not found');
      if (ms.status !== 'pending') throw new Error('Only pending milestones can be started');
      ms.status = 'in_progress';
      ms.started_at = new Date().toISOString();
      const t = db().tickets.find((x) => x.id === server.ticket_id);
      if (t && t.status === 'assigned') t.status = 'in_progress';
      emit({ type: 'insert', message: postSystem(server, `Work started on milestone “${ms.title}”.`, 'deliverables') });
      emitServerMilestone(server.id, ms);
      save();
      return out(server);
    },
    async submit(id: string, input: { note: string; url: string | null }): Promise<ProjectServer> {
      await delay(450);
      const server = db().servers.find((s) => s.milestones.some((m) => m.id === id));
      const ms = server?.milestones.find((m) => m.id === id);
      if (!server || !ms) throw new Error('Milestone not found');
      if (ms.status !== 'in_progress' && ms.status !== 'revision_requested') {
        throw new Error('Milestone must be in progress or revision requested before submitting');
      }
      ms.status = 'submitted';
      ms.submitted_at = new Date().toISOString();
      ms.auto_accept_at = new Date(Date.now() + 7 * DAY).toISOString();
      ms.submission_note = input.note;
      ms.submission_url = input.url;
      emit({ type: 'insert', message: postSystem(server, `Deliverable submitted for review: “${ms.title}”. Auto-accepts in 7 days unless revision is requested.`, 'deliverables') });
      emitServerMilestone(server.id, ms);
      save();
      return out(server);
    },
    async review(id: string, input: { action: 'accept' | 'request_revision'; note?: string }): Promise<ProjectServer> {
      await delay(450);
      const server = db().servers.find((s) => s.milestones.some((m) => m.id === id));
      const ms = server?.milestones.find((m) => m.id === id);
      if (!server || !ms) throw new Error('Milestone not found');
      if (ms.status !== 'submitted') throw new Error('Only submitted milestones can be reviewed');
      if (input.action === 'request_revision') {
        if (ms.revision_count >= ms.max_revisions) {
          throw new Error(`Maximum revision rounds (${ms.max_revisions}) reached for this milestone.`);
        }
        ms.status = 'revision_requested';
        ms.revision_count += 1;
        ms.revision_notes = input.note ?? null;
        ms.auto_accept_at = null;
        emit({ type: 'insert', message: postSystem(server, `Revision requested (${ms.revision_count}/${ms.max_revisions}) for “${ms.title}”.`, 'deliverables') });
      } else {
        ms.status = 'accepted';
        ms.accepted_at = new Date().toISOString();
        ms.auto_accept_at = null;
        emit({ type: 'insert', message: postSystem(server, `Milestone accepted: “${ms.title}”.`, 'deliverables') });
        refreshServerState(server);
      }
      emitServerMilestone(server.id, ms);
      save();
      return out(server);
    },
  },

  reviews: {
    async list(serverId: string): Promise<Review[]> {
      await delay(150);
      return out(db().reviews.filter((r) => r.server_id === serverId));
    },
    async create(serverId: string, input: { rating: number; comment: string }): Promise<Review> {
      await delay(400);
      const s = findServer(serverId);
      if (s.status !== 'completed') throw new Error('Reviews unlock once every milestone is accepted');
      const asClient = isMine(s.client_id);
      if (!asClient && !isMine(s.freelancer_id)) throw new Error('Only project members can leave a review');
      if (db().reviews.some((r) => r.server_id === serverId && isMine(r.reviewer_id))) throw new Error('You have already reviewed this project');
      const revieweeId = asClient ? s.freelancer_id : s.client_id;
      const repeatPair = db().reviews.some((r) => r.reviewer_id === me.id && r.reviewee_id === revieweeId && r.counts_for_ranking);
      const durationOk = Date.now() - +new Date(s.created_at) >= 3 * DAY;
      const eligible = !repeatPair && durationOk;
      const reason = repeatPair
        ? 'Only the first review between the same two users counts toward ranking'
        : !durationOk
          ? 'Project must span at least 3 days to count toward ranking'
          : null;
      const r: Review = {
        id: uid('rev'),
        server_id: serverId,
        reviewer_id: me.id,
        reviewer_name: me.name,
        reviewee_id: revieweeId,
        reviewee_name: asClient ? s.freelancer_name : s.client_name,
        rating: input.rating,
        comment: input.comment,
        counts_for_ranking: eligible,
        ineligible_reason: reason,
        created_at: new Date().toISOString(),
      };
      db().reviews.push(r);
      save();
      return out(r);
    },
  },
  profile: {
    async get(): Promise<FreelancerProfile> {
      await delay(120);
      const saved = readProfiles()[me.id];
      // Guests and sample accounts skip onboarding so the demo opens straight away.
      return saved ?? { ...EMPTY_FREELANCER_PROFILE, display_name: me.name, contact_email: '', onboarded: Boolean(me.isGuest) };
    },
    async save(input: Partial<FreelancerProfile>): Promise<FreelancerProfile> {
      await delay(250);
      const all = readProfiles();
      const prev = all[me.id] ?? { ...EMPTY_FREELANCER_PROFILE, display_name: me.name };
      const next: FreelancerProfile = { ...prev, ...input, onboarded: Boolean(prev.onboarded || input.complete) };
      next.skills = Array.from(new Set(next.skills.map((s) => s.trim()).filter(Boolean)));
      if (input.complete && (next.categories.length === 0 || next.skills.length === 0 || !/^\+?[0-9]{7,15}$/.test(next.phone.trim()) || !next.contact_email.includes('@'))) {
        throw new Error('Choose at least one area, add your phone number and email, and add at least one skill.');
      }
      delete next.complete;
      all[me.id] = next;
      localStorage.setItem(PROFILES_KEY, JSON.stringify(all));
      return next;
    },
    async of(id: string): Promise<PublicFreelancerProfile> {
      await delay(150);
      const saved = readProfiles()[id];
      if (saved) {
        // Same rule as the API: phone and email only for the owner or a client with a confirmed project (a server).
        const visible = id === me.id || db().servers.some((s) => s.client_id === me.id && s.freelancer_id === id && (s.status === 'active' || s.status === 'completed'));
        const base = { ...EMPTY_FREELANCER_PROFILE, ...saved, id, name: saved.display_name || 'Freelancer' };
        return visible ? base : { ...base, phone: '', contact_email: '', contact_hidden: true };
      }
      const f = FREELANCER_BY_ID.get(id);
      if (!f) throw new Error('Freelancer not found');
      return {
        ...EMPTY_FREELANCER_PROFILE, id, name: f.name, display_name: f.name, headline: f.headline, bio: f.bio, skills: f.skills,
        min_project_budget: f.min_project_budget, availability: f.availability, location: f.location, onboarded: true,
      };
    },
  },

  freelancer: {
    async jobs(): Promise<FreelancerJob[]> {
      await delay(250);
      const mine = db().proposals.filter((p) => isMine(p.freelancer_id) && p.status !== 'withdrawn');
      const jobs: FreelancerJob[] = [];
      for (const p of mine) {
        const t = db().tickets.find((x) => x.id === p.ticket_id);
        if (!t) continue;
        const view = ticketView(t, false);
        jobs.push({
          ticket: view,
          proposal: p,
          server_id: p.status === 'accepted' ? (t.server_id ?? null) : null,
          other_applicants: Math.max(0, view.proposals_count - 1),
        });
      }
      jobs.sort((a, b) => +new Date(b.proposal.created_at) - +new Date(a.proposal.created_at));
      return out(jobs);
    },
  },

  plans: {
    async ensureChannels(serverId: string): Promise<void> {
      ensureProgressChannel(findServer(serverId));
      save();
    },
    async get(serverId: string): Promise<ProjectPlan | null> {
      await delay(150);
      return out(latestPlan(serverId));
    },
    async generate(serverId: string): Promise<ProjectPlan> {
      await delay(700);
      const server = findServer(serverId);
      if (!isMine(server.freelancer_id)) throw new Error('Only the freelancer on this project can generate the plan');
      const existing = latestPlan(serverId);
      if (existing && (existing.status === 'pending_client' || existing.status === 'accepted')) {
        throw new Error('This plan is already with the client or accepted and can no longer be regenerated');
      }
      ensureProgressChannel(server);
      const proposal = db().proposals.find((p) => p.ticket_id === server.ticket_id && p.status === 'accepted');
      const { months, cost } = generatePlan(server.brief, { timelineDays: proposal?.timeline_days ?? null });
      const now = new Date().toISOString();
      const plan: ProjectPlan = {
        id: existing?.id ?? uid('plan'),
        server_id: serverId,
        version: (existing?.version ?? 0) + 1,
        status: 'draft',
        summary: buildSummary(server.brief),
        months,
        cost,
        final_cost: cost.total,
        baseline: { months: baselineOf(months), total_cost: cost.total },
        plan_note: '',
        cost_note: '',
        client_feedback: null,
        assets: null,
        created_at: existing?.created_at ?? now,
        updated_at: now,
        submitted_at: null,
        decided_at: null,
      };
      db().plans = db().plans.filter((p) => p.server_id !== serverId);
      db().plans.push(plan);
      save();
      return out(plan);
    },
    async save(serverId: string, input: PlanSaveInput): Promise<ProjectPlan> {
      await delay(300);
      return out(applyPlanEdit(serverId, input, false));
    },
    async submit(serverId: string, input: PlanSaveInput): Promise<ProjectPlan> {
      await delay(500);
      const plan = applyPlanEdit(serverId, input, true);
      plan.status = 'pending_client';
      plan.submitted_at = new Date().toISOString();
      plan.client_feedback = null;
      const server = findServer(serverId);
      const total = plan.final_cost;
      const lines = [
        `${server.freelancer_name} sent plan v${plan.version} for approval: ${plan.months.length} month${plan.months.length === 1 ? '' : 's'}, ₹${total.toLocaleString('en-IN')}.`,
        plan.plan_note ? `Approach: ${plan.plan_note}` : '',
        plan.cost_note ? `Pricing: ${plan.cost_note}` : '',
      ].filter(Boolean);
      emit({ type: 'insert', message: postSystem(server, lines.join('\n'), 'progress') });
      save();
      return out(plan);
    },
    async respond(serverId: string, action: 'accept' | 'request_changes', feedback: string): Promise<ProjectPlan> {
      await delay(500);
      const server = findServer(serverId);
      const plan = latestPlan(serverId);
      if (!plan || plan.status !== 'pending_client') throw new Error('There is no plan waiting for a decision');
      // Demo mode skips the client-only check so a freelancer can simulate the client's answer. The real API enforces it.
      plan.decided_at = new Date().toISOString();
      plan.updated_at = plan.decided_at;
      if (action === 'request_changes') {
        if (feedback.trim().length < 5) throw new Error('Tell the freelancer what to change');
        plan.status = 'changes_requested';
        plan.client_feedback = feedback.trim();
        emit({ type: 'insert', message: postSystem(server, `Client asked for changes to plan v${plan.version}: ${plan.client_feedback}`, 'progress') });
      } else {
        plan.status = 'accepted';
        plan.client_feedback = feedback.trim() || null;
        server.price = plan.final_cost;
        server.agreed_price = plan.final_cost;
        applyPlanToMilestones(server, plan);
        const ticket = db().tickets.find((t) => t.id === server.ticket_id);
        if (ticket && ticket.status === 'assigned') ticket.status = 'in_progress';
        const roadmap = plan.months
          .map((m) => `Month ${m.month} (${m.start_date} to ${m.end_date}): ${m.milestones.map((x) => `${x.title} by ${x.due_date}`).join(', ') || m.title}`)
          .join('\n');
        emit({ type: 'insert', message: postSystem(server, `Client accepted plan v${plan.version} at ₹${plan.final_cost.toLocaleString('en-IN')}. Milestones are now tracked here.\n${roadmap}`, 'progress') });
      }
      save();
      return out(plan);
    },
    async generateAssets(serverId: string): Promise<PlanAssets> {
      await delay(700);
      const server = findServer(serverId);
      const plan = latestPlan(serverId);
      if (!plan || plan.status !== 'accepted') throw new Error('Diagrams and the build prompt unlock once the client accepts the plan');
      const prompt = plan.assets?.prompt.improved ? plan.assets.prompt.text : undefined;
      const assets = buildAssets(server.brief, plan.months, prompt);
      if (plan.assets?.prompt.improved) assets.prompt = plan.assets.prompt;
      plan.assets = assets;
      save();
      return out(assets);
    },
    async improvePrompt(serverId: string, text: string): Promise<PlanAssets['prompt']> {
      await delay(500);
      const server = findServer(serverId);
      const plan = latestPlan(serverId);
      if (!plan || plan.status !== 'accepted') throw new Error('Prompts unlock once the client accepts the plan');
      if (text.trim().length < 3) throw new Error('Write a prompt first');
      const res = improvePrompt(text, buildPrompt(server.brief, plan.months));
      const prompt = { text: res.text, improved: true, changes: res.changes, original: text };
      plan.assets = { ...(plan.assets ?? buildAssets(server.brief, plan.months)), prompt };
      save();
      return out(prompt);
    },
  },
};

