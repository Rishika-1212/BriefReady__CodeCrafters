import { mock } from './mockFallback';
import { countItems } from './analysis';
import { supabase } from './supabase';
import { assertApiModeAllowed } from './apiModeGuard';
import type {
  AdminClientDetail,
  AdminClientSummary,
  AdminFreelancerDetail,
  AdminFreelancerSummary,
  AdminListParams,
  AdminPage,
  Brief,
  BriefItem,
  BriefPatch,
  BriefVersion,
  ChangeRequest,
  Channel,
  Dispute,
  DisputeResolution,
  MyReport,
  AdminWarning,
  UserWarning,
  WarningInput,
  ReportInput,
  ReportPerson,
  ReportProject,
  FreelancerJob,
  FreelancerProfile,
  PublicFreelancerProfile,
  FreelancerResult,
  FreelancerSearchParams,
  ItemStatus,
  Message,
  Milestone,
  PlanAssets,
  PlanSaveInput,
  ProjectPlan,
  ProjectServer,
  Proposal,
  ProposalDraft,
  ProposalInput,
  Review,
  SendMessageInput,
  Ticket,
  TicketCreateInput,
  TicketFilters,
} from '../types';

const _rawApiBase = (import.meta.env.VITE_API_URL ?? import.meta.env.VITE_API_BASE_URL ?? '')
  .trim()
  .replace(/\/+$/, '');
export const API_BASE_URL = _rawApiBase.replace(/\/api\/v1$/i, '');
let guestDemoMode = false;

export function setGuestDemoMode(enabled: boolean): void {
  if (guestDemoMode === enabled) return;
  guestDemoMode = enabled;
  clearApiCache();
  modeListeners.forEach((listener) => listener());
}

export { assertApiModeAllowed };

assertApiModeAllowed(import.meta.env);

export function isMockMode(): boolean {
  return !API_BASE_URL || guestDemoMode;
}

export function getApiMode(): 'demo' | 'live' {
  return isMockMode() ? 'demo' : 'live';
}

const modeListeners = new Set<() => void>();
export function subscribeApiMode(listener: () => void): () => void {
  modeListeners.add(listener);
  return () => {
    modeListeners.delete(listener);
  };
}

export class ApiError extends Error {
  status: number;
  detail: string;
  /** Seconds until a rate-limited (429) request may be retried, from the `Retry-After` header. */
  retryAfter: number | null;
  constructor(status: number, detail: string, retryAfter: number | null = null) {
    super(detail);
    this.status = status;
    this.detail = detail;
    this.retryAfter = retryAfter;
  }
}

/** `Retry-After` is either delay-seconds or an HTTP date. */
export function parseRetryAfter(value: string | null): number | null {
  if (!value) return null;
  const secs = Number(value);
  if (Number.isFinite(secs)) return Math.max(0, Math.ceil(secs));
  const at = Date.parse(value);
  return Number.isNaN(at) ? null : Math.max(0, Math.ceil((at - Date.now()) / 1000));
}

/** A one-time, server-authorized upload slot in Supabase Storage (see backend uploads module). */
export interface UploadTicket {
  bucket: string;
  path: string;
  token: string;
  signed_url: string;
  expires_in: number;
  max_bytes: number;
}

/** Raised by the admin directory in demo mode, where there are no real accounts to list. */
export class DirectoryUnavailableError extends Error {
  constructor() {
    super('The client and freelancer directory needs the live backend. Demo mode has no real accounts.');
  }
}

function directoryQuery({ q, page, pageSize }: AdminListParams): string {
  const qs = new URLSearchParams();
  if (q?.trim()) qs.set('q', q.trim());
  if (page && page > 1) qs.set('page', String(page));
  if (pageSize) qs.set('page_size', String(pageSize));
  const s = qs.toString();
  return s ? `?${s}` : '';
}

export function errorMessage(err: unknown, fallback = 'Something went wrong. Please try again.'): string {
  if (err instanceof ApiError) return err.detail;
  if (err instanceof Error && err.message) return err.message;
  return fallback;
}

let cachedAccessToken: string | null | undefined = undefined;
if (supabase) {
  supabase.auth.onAuthStateChange((_event, session) => {
    cachedAccessToken = session?.access_token ?? null;
  });
}

async function authHeaders(): Promise<Record<string, string>> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (supabase) {
    if (cachedAccessToken === undefined) {
      const { data } = await supabase.auth.getSession();
      cachedAccessToken = data.session?.access_token ?? null;
    }
    if (cachedAccessToken) {
      headers.Authorization = `Bearer ${cachedAccessToken}`;
    }
  }
  return headers;
}

function defaultStatusMessage(status: number): string {
  if (status === 401) return 'Your session has expired. Please sign in again.';
  if (status === 403) return 'You do not have permission to perform this action.';
  if (status === 404) return 'The requested resource was not found.';
  if (status === 409) return 'This action conflicts with the current state. Please refresh and try again.';
  if (status === 422) return 'Please check your input and try again.';
  if (status >= 500) return 'Server error. Please try again later.';
  return `Request failed (${status})`;
}

const inflightGets = new Map<string, Promise<unknown>>();
const MAX_CACHE_ENTRIES = 80;
const GET_CACHE_TTL_MS = 15_000;
const getCache = new Map<string, { data: unknown; expiresAt: number }>();

/** Clear all cached GET responses (call on logout, account switch, or demo mode toggle). */
export function clearApiCache(): void {
  getCache.clear();
  inflightGets.clear();
}

async function http<T>(method: string, path: string, body?: unknown, extraHeaders?: Record<string, string>): Promise<T> {
  const isCacheableGet = method === 'GET' && body === undefined && !extraHeaders;
  if (isCacheableGet) {
    const cached = getCache.get(path);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.data as T;
    }
    if (cached) getCache.delete(path);
    const existing = inflightGets.get(path);
    if (existing) return existing as Promise<T>;
  } else if (method !== 'GET') {
    // Any mutation invalidates cached GETs so stale state is never displayed.
    getCache.clear();
  }

  const run = (async (): Promise<T> => {
    const res = await fetch(`${API_BASE_URL}${path}`, {
      method,
      headers: { ...(await authHeaders()), ...extraHeaders },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) {
      let detail = defaultStatusMessage(res.status);
      try {
        const data = await res.json();
        if (typeof data?.detail === 'string') detail = data.detail;
        else if (Array.isArray(data?.detail)) {
          detail = data.detail.map((d: { msg?: string }) => d.msg ?? '').filter(Boolean).join('; ') || detail;
        }
      } catch {
        /* ignore non-JSON errors */
      }
      const retryAfter = res.status === 429 ? parseRetryAfter(res.headers.get('Retry-After')) : null;
      if (res.status === 429 && detail.startsWith('Request failed')) {
        detail = retryAfter ? `Too many requests. Please try again in ${retryAfter} seconds.` : 'Too many requests. Please slow down.';
      }
      throw new ApiError(res.status, detail, retryAfter);
    }
    if (res.status === 204) return undefined as T;
    const json = (await res.json()) as T;
    if (isCacheableGet) {
      if (getCache.size >= MAX_CACHE_ENTRIES) {
        const oldestKey = getCache.keys().next().value;
        if (oldestKey !== undefined) getCache.delete(oldestKey);
      }
      getCache.set(path, { data: json, expiresAt: Date.now() + GET_CACHE_TTL_MS });
    }
    return json;
  })();

  if (isCacheableGet) {
    inflightGets.set(path, run);
    void run.finally(() => {
      if (inflightGets.get(path) === run) inflightGets.delete(path);
    });
  }
  return run;
}

function normalizeBriefItem(raw: Record<string, unknown>, idx: number, fallbackQuestions: string[] = []): BriefItem {
  const ui = String(raw.ui_status ?? '').toLowerCase();
  const st = String(raw.status ?? '').toLowerCase();
  const status: ItemStatus =
    ui === 'confirmed' || ui === 'unclear' || ui === 'missing'
      ? (ui as ItemStatus)
      : st === 'confirmed' || st === 'unclear' || st === 'missing'
        ? (st as ItemStatus)
        : st === 'change_request'
          ? 'confirmed'
          : 'unclear';
  return {
    ...(raw as Partial<BriefItem>),
    id: String(raw.id ?? `it_${idx}`),
    key: String(raw.key ?? raw.checklist_key ?? raw.id ?? `it_${idx}`),
    title: String(raw.title ?? raw.text ?? raw.label ?? 'Requirement'),
    detail: String(raw.detail ?? raw.description ?? raw.reason ?? ''),
    status,
    ui_status: status,
    category: String(raw.category ?? 'other'),
    quote: (raw.quote ?? raw.source_quote ?? null) as string | null,
    source_quote: (raw.source_quote ?? raw.quote ?? undefined) as string | undefined,
    span: (raw.span ?? null) as BriefItem['span'],
    weight: Number(raw.weight ?? 2),
    priority: (raw.priority as BriefItem['priority']) ?? 'medium',
    effort: Number(raw.effort ?? 1),
    question: (raw.question ?? fallbackQuestions[idx] ?? null) as string | null,
  };
}

const NON_DELIVERABLE_KEYS = new Set([
  'budget', 'deadline', 'milestones', 'must_vs_nice', 'target_audience', 'tech_constraints',
  'success_criteria', 'decision_maker', 'post_launch_support', 'product_content', 'platform_choice',
  'regions_currency',
]);

function normalizeDeliverables(raw: unknown, items: BriefItem[]): Brief['deliverables'] {
  if (!Array.isArray(raw)) return [];
  const byId = new Map(items.map((item) => [item.id, item]));
  return (raw as Brief['deliverables']).filter((deliverable) => {
    if (deliverable.is_change_request) return true;
    const item = deliverable.source_item_id ? byId.get(deliverable.source_item_id) : undefined;
    if (!item) return true;
    return !NON_DELIVERABLE_KEYS.has(item.key.toLowerCase()) && !['budget', 'timeline'].includes(item.category.toLowerCase());
  });
}

function normalizeBrief(raw: Record<string, unknown>): Brief {
  const questions = Array.isArray(raw.questions) ? (raw.questions as string[]) : [];
  const rawItems = Array.isArray(raw.items) ? (raw.items as Record<string, unknown>[]) : [];
  const items = rawItems.map((it, idx) => normalizeBriefItem(it, idx));
  return {
    ...(raw as unknown as Brief),
    items,
    deliverables: normalizeDeliverables(raw.deliverables, items),
    replies: Array.isArray(raw.replies) ? (raw.replies as Brief['replies']) : [],
    change_requests: Array.isArray(raw.change_requests) ? (raw.change_requests as Brief['change_requests']) : [],
    questions,
    clarification_questions: Array.isArray(raw.clarification_questions)
      ? (raw.clarification_questions as Brief['clarification_questions'])
      : [],
  };
}

function normalizeProposal(raw: Record<string, unknown>): Proposal {
  return {
    ...(raw as unknown as Proposal),
    freelancer_name: String(raw.freelancer_name ?? 'Freelancer'),
    price: Number(raw.price ?? 0),
    timeline_days: Number(raw.timeline_days ?? 0),
    rating: Number(raw.rating ?? raw.rating_avg ?? 0),
    rating_avg: raw.rating_avg != null ? Number(raw.rating_avg) : null,
    reviews_count: Number(raw.reviews_count ?? raw.review_count ?? 0),
    review_count: Number(raw.review_count ?? raw.reviews_count ?? 0),
    completion_rate: Number(raw.completion_rate ?? 0),
  };
}

function normalizeTicket(raw: Record<string, unknown>): Ticket {
  const counts = (raw.counts ?? {}) as Record<string, number>;
  const brief = raw.brief && typeof raw.brief === 'object' ? normalizeBrief(raw.brief as Record<string, unknown>) : undefined;
  const itemCounts = brief ? countItems(brief.items) : null;
  const unclear = Number(itemCounts?.unclear ?? counts.unclear ?? 0);
  const missing = Number(itemCounts?.missing ?? counts.missing ?? 0);
  const readinessScore = Number(raw.readiness_score ?? brief?.readiness_score ?? 0);
  return {
    ...(raw as unknown as Ticket),
    client_id: String(raw.client_id ?? raw.owner_id ?? ''),
    owner_id: String(raw.owner_id ?? raw.client_id ?? ''),
    client_name: String(raw.client_name ?? 'Client'),
    budget_min: Number(raw.budget_min ?? 0),
    budget_max: Number(raw.budget_max ?? 0),
    proposals_count: Number(raw.proposals_count ?? raw.proposal_count ?? 0),
    proposal_count: Number(raw.proposal_count ?? raw.proposals_count ?? 0),
    counts: {
      confirmed: Number(itemCounts?.confirmed ?? counts.confirmed ?? 0),
      unclear,
      missing,
      tbc: unclear + missing,
    },
    tbc_count: unclear + missing,
    readiness_score: readinessScore,
    brief: brief ? { ...brief, readiness_score: readinessScore } : undefined,
    my_proposal:
      raw.my_proposal && typeof raw.my_proposal === 'object'
        ? normalizeProposal(raw.my_proposal as Record<string, unknown>)
        : null,
  };
}

function normalizeMilestone(raw: Record<string, unknown>): Milestone {
  return {
    ...(raw as unknown as Milestone),
    deliverable_id: (raw.deliverable_id ?? raw.brief_item_id ?? null) as string | null,
    revision_notes: (raw.revision_notes ?? raw.revision_note ?? null) as string | null,
    revision_count: Number(raw.revision_count ?? 0),
    max_revisions: Number(raw.max_revisions ?? 2),
  };
}

function normalizeBriefVersion(raw: Record<string, unknown>): BriefVersion {
  const ver = Number(raw.version_number ?? raw.version ?? 1);
  return {
    ...(raw as unknown as BriefVersion),
    version_number: ver,
    version: ver,
    snapshot_json: (raw.snapshot_json ?? raw.brief ?? {}) as Record<string, unknown>,
  };
}

function normalizeServer(raw: Record<string, unknown>, milestones?: Milestone[]): ProjectServer {
  const msRaw = Array.isArray(raw.milestones) ? (raw.milestones as Record<string, unknown>[]).map(normalizeMilestone) : [];
  const bvRaw = Array.isArray(raw.brief_versions) ? (raw.brief_versions as Record<string, unknown>[]).map(normalizeBriefVersion) : [];
  return {
    ...(raw as unknown as ProjectServer),
    client_id: String(raw.client_id ?? raw.owner_id ?? ''),
    owner_id: String(raw.owner_id ?? raw.client_id ?? ''),
    price: Number(raw.price ?? raw.agreed_price ?? 0),
    agreed_price: Number(raw.agreed_price ?? raw.price ?? 0),
    client_name: String(raw.client_name ?? 'Client'),
    freelancer_name: String(raw.freelancer_name ?? 'Freelancer'),
    milestones: milestones ?? msRaw,
    brief_versions: bvRaw,
    change_requests: Array.isArray(raw.change_requests) ? (raw.change_requests as ChangeRequest[]) : [],
    brief: normalizeBrief((raw.brief as Record<string, unknown>) ?? {}),
  };
}

export function normalizeMessage(raw: Record<string, unknown>): Message {
  const rawMeta = (raw.meta ?? raw.metadata ?? null) as Record<string, unknown> | null;
  const meta =
    raw.kind === 'scope_flag' && rawMeta
      ? {
          ...rawMeta,
          status: rawMeta.status === 'pending' ? 'open' : rawMeta.status,
          explanation: String(rawMeta.explanation ?? rawMeta.reason ?? ''),
          change_type: (rawMeta.change_type as string | undefined) ?? 'addition',
          change_title: String(rawMeta.change_title ?? rawMeta.proposed_item ?? ''),
        }
      : rawMeta;
  return {
    id: String(raw.id),
    channel_id: String(raw.channel_id),
    sender_id: (raw.sender_id ?? raw.author_id ?? null) as string | null,
    sender_name: String(raw.sender_name ?? raw.author_name ?? (raw.kind === 'system' ? 'BriefReady' : 'Member')),
    kind: (raw.kind as Message['kind']) ?? 'text',
    body: String(raw.body ?? raw.content ?? ''),
    meta: meta as Message['meta'],
    created_at: String(raw.created_at ?? new Date().toISOString()),
  };
}

function normalizeFreelancer(raw: Record<string, unknown>): FreelancerResult {
  const comp = (raw.components ?? {}) as Record<string, number>;
  const contrib = (raw.contributions ?? {}) as Record<string, number>;
  const matched = Array.isArray(raw.matched_skills) ? (raw.matched_skills as string[]) : [];
  const skills = Array.isArray(raw.skills) ? (raw.skills as string[]) : [];
  const semantic = Number(comp.relevance ?? 0);
  const ratingAdj = Number(comp.rating_adj ?? 0);
  const completionRate = Number(raw.completion_rate ?? comp.completion_rate ?? 0);
  const recency = Number(comp.recency ?? 0);
  const activeDays = Number(raw.active_days_ago ?? 0);
  const reasons: string[] = [];
  if (matched.length > 0) reasons.push(`Matches ${matched.slice(0, 3).join(', ')}`);
  if (raw.availability === 'available') reasons.push('Available now');
  if (completionRate >= 0.9) reasons.push(`${Math.round(completionRate * 100)}% completion`);

  return {
    id: String(raw.id ?? raw.user_id),
    name: String(raw.name ?? raw.display_name ?? 'Freelancer'),
    headline: String(raw.headline ?? ''),
    skills,
    min_project_budget: Number(raw.min_project_budget ?? 0),
    max_project_budget: raw.max_project_budget != null ? Number(raw.max_project_budget) : null,
    availability: (raw.availability as FreelancerResult['availability']) ?? 'available',
    location: String(raw.location ?? ''),
    rating: Number(raw.rating ?? raw.rating_avg ?? 0),
    reviews_count: Number(raw.reviews_count ?? raw.review_count ?? 0),
    projects_completed: Number(raw.projects_completed ?? raw.completed_count ?? 0),
    bio: String(raw.bio ?? ''),
    score: Number(raw.score ?? 0),
    breakdown: {
      relevance: semantic,
      rating_adjusted: Math.round((ratingAdj * 4 + 1) * 10) / 10,
      completion_rate: completionRate,
      active_days_ago: activeDays,
      contributions: {
        relevance: Number(contrib.relevance ?? 0.5 * semantic),
        skills: Number(contrib.skills ?? 0.25 * (skills.length ? matched.length / skills.length : 0)),
        reputation: Number(contrib.reputation ?? 0.15 * ratingAdj),
        recency: Number(contrib.recency ?? 0.1 * recency),
      },
    },
    is_new_talent: Boolean(raw.is_new_talent),
    reserved_slot: Boolean(raw.is_new_talent_slot ?? raw.reserved_slot),
    match_reasons: reasons,
  };
}

function normalizePlan(raw: Record<string, unknown>): ProjectPlan {
  const p = raw as unknown as ProjectPlan;
  return {
    ...p,
    months: Array.isArray(p.months) ? p.months : [],
    final_cost: Number(p.final_cost ?? p.cost?.total ?? 0),
    plan_note: p.plan_note ?? '',
    cost_note: p.cost_note ?? '',
    client_feedback: p.client_feedback ?? null,
    assets: p.assets ?? null,
    submitted_at: p.submitted_at ?? null,
    decided_at: p.decided_at ?? null,
  };
}

function normalizeJob(raw: Record<string, unknown>): FreelancerJob {
  const proposal = normalizeProposal(raw.proposal as Record<string, unknown>);
  const ticket = normalizeTicket({ ...(raw.ticket as Record<string, unknown>), my_proposal: proposal });
  return {
    ticket,
    proposal,
    server_id: (raw.server_id ?? ticket.server_id ?? null) as string | null,
    other_applicants: Number(raw.other_applicants ?? Math.max(0, ticket.proposals_count - 1)),
  };
}

export const api = {
  briefs: {
    async list(): Promise<Brief[]> {
      if (isMockMode()) return mock.briefs.list();
      const rows = await http<Record<string, unknown>[]>('GET', '/api/v1/briefs');
      return rows.map(normalizeBrief);
    },
    async get(id: string): Promise<Brief> {
      if (isMockMode()) return mock.briefs.get(id);
      return normalizeBrief(await http<Record<string, unknown>>('GET', `/api/v1/briefs/${id}`));
    },
    async analyze(text: string): Promise<Brief> {
      if (isMockMode()) return mock.briefs.analyze(text);
      return normalizeBrief(await http<Record<string, unknown>>('POST', '/api/v1/briefs/analyze', { text }));
    },
    async reply(id: string, text: string): Promise<Brief> {
      if (isMockMode()) return mock.briefs.reply(id, text);
      return normalizeBrief(await http<Record<string, unknown>>('POST', `/api/v1/briefs/${id}/replies`, { text }));
    },
    async update(id: string, patch: BriefPatch): Promise<Brief> {
      if (isMockMode()) return mock.briefs.update(id, patch);
      return normalizeBrief(await http<Record<string, unknown>>('PATCH', `/api/v1/briefs/${id}`, patch));
    },
    async delete(id: string): Promise<void> {
      if (isMockMode()) return mock.briefs.delete(id);
      await http<void>('DELETE', `/api/v1/briefs/${id}`);
    },
  },

  tickets: {
    async list(f: TicketFilters = {}): Promise<Ticket[]> {
      if (isMockMode()) return mock.tickets.list(f);
      if (f.mine) {
        const mineRes = await http<{ items: Record<string, unknown>[] } | Record<string, unknown>[]>('GET', '/api/v1/tickets/mine');
        const mineRows = Array.isArray(mineRes) ? mineRes : (mineRes?.items ?? []);
        return mineRows.map(normalizeTicket);
      }
      const params = new URLSearchParams();
      if (f.q) params.set('q', f.q);
      if (f.skill) params.set('skill', f.skill);
      if (f.budget_min) params.set('budget_min', String(f.budget_min));
      if (f.budget_max) params.set('budget_max', String(f.budget_max));
      const qs = params.toString() ? `?${params.toString()}` : '';
      const res = await http<{ items: Record<string, unknown>[] } | Record<string, unknown>[]>('GET', `/api/v1/tickets${qs}`);
      const rows = Array.isArray(res) ? res : (res?.items ?? []);
      return rows.map(normalizeTicket);
    },
    async get(id: string): Promise<Ticket> {
      if (isMockMode()) return mock.tickets.get(id);
      return normalizeTicket(await http<Record<string, unknown>>('GET', `/api/v1/tickets/${id}`));
    },
    async create(input: TicketCreateInput): Promise<Ticket> {
      if (isMockMode()) return mock.tickets.create(input);
      const tkt = await http<Record<string, unknown>>('POST', '/api/v1/tickets', input);
      if (input.publish && tkt.status !== 'open') {
        return normalizeTicket(await http<Record<string, unknown>>('POST', `/api/v1/tickets/${String(tkt.id)}/publish`));
      }
      return normalizeTicket(tkt);
    },
    async publish(id: string): Promise<Ticket> {
      if (isMockMode()) return mock.tickets.publish(id);
      return normalizeTicket(await http<Record<string, unknown>>('POST', `/api/v1/tickets/${id}/publish`));
    },
    async matches(id: string): Promise<FreelancerResult[]> {
      if (isMockMode()) return mock.tickets.matches(id);
      const res = await http<{ matches: Record<string, unknown>[] } | Record<string, unknown>[]>(
        'GET',
        `/api/v1/tickets/${id}/matches`,
      );
      const rows = Array.isArray(res) ? res : res.matches;
      return rows.map(normalizeFreelancer);
    },
    invite(ticketId: string, freelancerId: string): Promise<void> {
      if (isMockMode()) return mock.tickets.invite(ticketId, freelancerId);
      return http<void>('POST', `/api/v1/tickets/${ticketId}/invites`, { freelancer_id: freelancerId });
    },
    async proposals(id: string): Promise<Proposal[]> {
      if (isMockMode()) return mock.tickets.proposals(id);
      const rows = await http<Record<string, unknown>[]>('GET', `/api/v1/tickets/${id}/proposals`);
      return rows.map(normalizeProposal);
    },
    draftProposal(id: string): Promise<ProposalDraft> {
      if (isMockMode()) return mock.tickets.draftProposal(id);
      return http<ProposalDraft>('POST', `/api/v1/tickets/${id}/proposals/draft`);
    },
    async submitProposal(id: string, input: ProposalInput): Promise<Proposal> {
      if (isMockMode()) return mock.tickets.submitProposal(id, input);
      return normalizeProposal(await http<Record<string, unknown>>('POST', `/api/v1/tickets/${id}/proposals`, input));
    },
    async acceptProposal(proposalId: string): Promise<ProjectServer | null> {
      if (isMockMode()) return mock.tickets.acceptProposal(proposalId);
      const res = await http<{ server_id?: string | null }>('POST', `/api/v1/proposals/${proposalId}/accept`);
      return res.server_id ? api.servers.get(res.server_id) : null;
    },
    async confirmProposal(proposalId: string): Promise<ProjectServer> {
      if (isMockMode()) return mock.tickets.confirmProposal(proposalId);
      const res = await http<{ server_id: string }>('POST', `/api/v1/proposals/${proposalId}/confirm`);
      return api.servers.get(res.server_id);
    },
    declineProposal(proposalId: string): Promise<{ proposal_id: string; status: string }> {
      if (isMockMode()) return mock.tickets.declineProposal(proposalId);
      return http('POST', `/api/v1/proposals/${proposalId}/decline`);
    },
    withdrawProposal(proposalId: string): Promise<{ proposal_id: string; ticket_id: string; ticket_status: string; server_archived: boolean }> {
      if (isMockMode()) return mock.tickets.withdrawProposal(proposalId);
      return http('POST', `/api/v1/proposals/${proposalId}/withdraw`);
    },
    raiseDispute(ticketId: string, reason: string): Promise<Dispute> {
      if (isMockMode()) return mock.tickets.raiseDispute(ticketId, reason);
      return http<Dispute>('POST', `/api/v1/tickets/${ticketId}/dispute`, { reason });
    },
  },

  admin: {
    disputes(statusFilter?: 'open' | 'resolved'): Promise<Dispute[]> {
      if (isMockMode()) return mock.admin.disputes(statusFilter);
      const qs = statusFilter ? `?status=${encodeURIComponent(statusFilter)}` : '';
      return http<Dispute[]>('GET', `/api/v1/admin/disputes${qs}`);
    },
    resolveDispute(
      disputeId: string,
      resolution: DisputeResolution,
      note: string,
    ): Promise<Dispute> {
      if (isMockMode()) return mock.admin.resolveDispute(disputeId, resolution, note);
      return http<Dispute>('POST', `/api/v1/admin/disputes/${disputeId}/resolve`, { resolution, note });
    },
    /** General reports only: mark under review / resolve / dismiss and keep internal notes. */
    reviewReport(reportId: string, update: { status?: 'under_review' | 'resolved' | 'dismissed'; admin_notes?: string }): Promise<Dispute> {
      if (isMockMode()) return Promise.reject(new DirectoryUnavailableError());
      return http<Dispute>('PATCH', `/api/v1/admin/reports/${encodeURIComponent(reportId)}`, update);
    },
    /** Issue an official warning to the reported user. `idempotencyKey` makes retries / double clicks create one record. */
    issueWarning(input: WarningInput, idempotencyKey: string): Promise<AdminWarning> {
      if (isMockMode()) return Promise.reject(new DirectoryUnavailableError());
      return http<AdminWarning>('POST', '/api/v1/admin/warnings', input, { 'Idempotency-Key': idempotencyKey });
    },
    warnings(userId?: string): Promise<AdminWarning[]> {
      if (isMockMode()) return Promise.reject(new DirectoryUnavailableError());
      return http<AdminWarning[]>('GET', `/api/v1/admin/warnings${userId ? `?user_id=${encodeURIComponent(userId)}` : ''}`);
    },
    // Platform directory: live data only. Demo mode has no real accounts, so nothing is invented.
    clients(params: AdminListParams = {}): Promise<AdminPage<AdminClientSummary>> {
      if (isMockMode()) return Promise.reject(new DirectoryUnavailableError());
      return http<AdminPage<AdminClientSummary>>('GET', `/api/v1/admin/clients${directoryQuery(params)}`);
    },
    client(clientId: string): Promise<AdminClientDetail> {
      if (isMockMode()) return Promise.reject(new DirectoryUnavailableError());
      return http<AdminClientDetail>('GET', `/api/v1/admin/clients/${encodeURIComponent(clientId)}`);
    },
    freelancers(params: AdminListParams = {}): Promise<AdminPage<AdminFreelancerSummary>> {
      if (isMockMode()) return Promise.reject(new DirectoryUnavailableError());
      return http<AdminPage<AdminFreelancerSummary>>('GET', `/api/v1/admin/freelancers${directoryQuery(params)}`);
    },
    freelancer(freelancerId: string): Promise<AdminFreelancerDetail> {
      if (isMockMode()) return Promise.reject(new DirectoryUnavailableError());
      return http<AdminFreelancerDetail>('GET', `/api/v1/admin/freelancers/${encodeURIComponent(freelancerId)}`);
    },
    /** Permanently deletes a client or freelancer account (live API only; the server refuses admins, yourself and users with active projects). */
    deleteUser(userId: string): Promise<void> {
      if (isMockMode()) return Promise.reject(new DirectoryUnavailableError());
      return http<void>('DELETE', `/api/v1/admin/users/${encodeURIComponent(userId)}`);
    },
  },

  /** Report Dispute (client <-> freelancer, or to the admin team). Live API only: demo mode has no real users. */
  warnings: {
    /** Warnings sent to the signed-in user by the admin team, newest first. */
    mine(): Promise<UserWarning[]> {
      if (isMockMode()) return Promise.resolve([]);
      return http<UserWarning[]>('GET', '/api/v1/warnings/mine');
    },
    markRead(id: string): Promise<UserWarning> {
      if (isMockMode()) return Promise.reject(new DirectoryUnavailableError());
      return http<UserWarning>('PATCH', `/api/v1/warnings/${encodeURIComponent(id)}/read`);
    },
  },
  reports: {
    people(q: string): Promise<ReportPerson[]> {
      if (isMockMode()) return Promise.reject(new DirectoryUnavailableError());
      return http<ReportPerson[]>('GET', `/api/v1/reports/people?q=${encodeURIComponent(q)}`);
    },
    projects(withUser?: string | null): Promise<ReportProject[]> {
      if (isMockMode()) return Promise.reject(new DirectoryUnavailableError());
      return http<ReportProject[]>('GET', `/api/v1/reports/projects${withUser ? `?with_user=${encodeURIComponent(withUser)}` : ''}`);
    },
    submit(input: ReportInput): Promise<MyReport> {
      if (isMockMode()) return Promise.reject(new DirectoryUnavailableError());
      return http<MyReport>('POST', '/api/v1/reports', input);
    },
    mine(): Promise<MyReport[]> {
      if (isMockMode()) return Promise.resolve([]);
      return http<MyReport[]>('GET', '/api/v1/reports/mine');
    },
  },

  search: {
    async freelancers(params: FreelancerSearchParams): Promise<FreelancerResult[]> {
      if (isMockMode()) return mock.search.freelancers(params);
      const res = await http<{ results: Record<string, unknown>[] } | Record<string, unknown>[]>(
        'POST',
        '/api/v1/search/freelancers',
        {
          ticket_id: params.ticket_id ?? null,
          query: params.q ?? '',
          required_skills: params.skills ?? [],
          budget_max: params.budget_max ?? null,
          availability: params.availability ?? null,
          limit: 20,
        },
      );
      const rows = Array.isArray(res) ? res : res.results;
      return rows.map(normalizeFreelancer);
    },
  },

  servers: {
    async list(): Promise<ProjectServer[]> {
      if (isMockMode()) return mock.servers.list();
      const rows = await http<Record<string, unknown>[]>('GET', '/api/v1/servers');
      return rows.map((r) => normalizeServer(r));
    },
    async get(id: string): Promise<ProjectServer> {
      if (isMockMode()) return mock.servers.get(id);
      const [srv, msRows] = await Promise.all([
        http<Record<string, unknown>>('GET', `/api/v1/servers/${id}`),
        http<Record<string, unknown>[]>('GET', `/api/v1/servers/${id}/milestones`),
      ]);
      return normalizeServer(srv, msRows.map(normalizeMilestone));
    },
    async briefVersions(serverId: string): Promise<BriefVersion[]> {
      if (isMockMode()) return mock.servers.briefVersions(serverId);
      const rows = await http<Record<string, unknown>[]>('GET', `/api/v1/servers/${serverId}/brief-versions`);
      return rows.map(normalizeBriefVersion);
    },
    createChannel(serverId: string, name: string): Promise<Channel> {
      if (isMockMode()) return mock.servers.createChannel(serverId, name);
      return http<Channel>('POST', `/api/v1/servers/${serverId}/channels`, { name });
    },
    async messages(channelId: string): Promise<Message[]> {
      if (isMockMode()) return mock.servers.messages(channelId);
      const rows = await http<Record<string, unknown>[]>('GET', `/api/v1/channels/${channelId}/messages`);
      return rows.map(normalizeMessage);
    },
    async sendMessage(channelId: string, input: SendMessageInput): Promise<Message> {
      if (isMockMode()) return mock.servers.sendMessage(channelId, input);
      const row = await http<Record<string, unknown>>('POST', `/api/v1/channels/${channelId}/messages`, {
        content: input.body,
        kind: input.kind ?? 'text',
        metadata: input.meta ?? {},
      });
      return normalizeMessage(row);
    },
    async resolveFlag(
      serverId: string,
      messageId: string,
      action: 'accept' | 'dismiss',
    ): Promise<{ message: Message; server: ProjectServer; change_request?: ChangeRequest | null; brief_version?: BriefVersion | null }> {
      if (isMockMode()) return mock.servers.resolveFlag(messageId, action);
      const res = await http<Record<string, unknown>>('POST', `/api/v1/messages/${messageId}/scope-flag`, { action });
      const srv = await api.servers.get(serverId);
      const bvRaw = res.brief_version;
      const bv =
        typeof bvRaw === 'number'
          ? { id: `bv_${bvRaw}`, server_id: serverId, version_number: bvRaw, change_request_id: null, snapshot_json: {}, created_at: new Date().toISOString() }
          : bvRaw && typeof bvRaw === 'object'
            ? normalizeBriefVersion(bvRaw as Record<string, unknown>)
            : null;
      return {
        message: res.message ? normalizeMessage(res.message as Record<string, unknown>) : (res as unknown as Message),
        server: srv,
        change_request: (res.change_request as ChangeRequest | undefined) ?? null,
        brief_version: bv,
      };
    },
    async acceptChangeRequest(
      changeRequestId: string,
      serverId: string,
    ): Promise<{ change_request: ChangeRequest; brief_version?: BriefVersion | null; server: ProjectServer }> {
      if (isMockMode()) return mock.servers.acceptChangeRequest(changeRequestId);
      const res = await http<Record<string, unknown>>('POST', `/api/v1/change-requests/${changeRequestId}/accept`);
      const cr = (res.change_request ?? res) as ChangeRequest;
      const srv = await api.servers.get(serverId);
      const bvRaw = res.brief_version;
      const bv =
        typeof bvRaw === 'number'
          ? { id: `bv_${bvRaw}`, server_id: serverId, version_number: bvRaw, change_request_id: cr.id ?? null, snapshot_json: {}, created_at: new Date().toISOString() }
          : bvRaw && typeof bvRaw === 'object'
            ? normalizeBriefVersion(bvRaw as Record<string, unknown>)
            : null;
      return {
        change_request: cr,
        brief_version: bv,
        server: srv,
      };
    },
  },

  milestones: {
    async start(serverId: string, milestoneId: string): Promise<ProjectServer> {
      if (isMockMode()) return mock.milestones.start(milestoneId);
      await http('POST', `/api/v1/milestones/${milestoneId}/start`);
      return api.servers.get(serverId);
    },
    async submit(serverId: string, milestoneId: string, input: { note: string; url: string | null }): Promise<ProjectServer> {
      if (isMockMode()) return mock.milestones.submit(milestoneId, input);
      await http('POST', `/api/v1/milestones/${milestoneId}/submit`, input);
      return api.servers.get(serverId);
    },
    async review(serverId: string, milestoneId: string, input: { action: 'accept' | 'request_revision'; note?: string }): Promise<ProjectServer> {
      if (isMockMode()) return mock.milestones.review(milestoneId, input);
      await http('POST', `/api/v1/milestones/${milestoneId}/review`, input);
      return api.servers.get(serverId);
    },
  },

  reviews: {
    list(serverId: string): Promise<Review[]> {
      if (isMockMode()) return mock.reviews.list(serverId);
      return http<Review[]>('GET', `/api/v1/servers/${serverId}/reviews`);
    },
    create(serverId: string, input: { rating: number; comment: string }): Promise<Review> {
      if (isMockMode()) return mock.reviews.create(serverId, input);
      return http<Review>('POST', `/api/v1/servers/${serverId}/reviews`, input);
    },
  },

  /** Live mode only: the API checks membership, size, type, rate limit and quota before Storage accepts bytes. */
  uploads: {
    authorize(serverId: string, file: { filename: string; size: number; content_type: string }): Promise<UploadTicket> {
      return http<UploadTicket>('POST', `/api/v1/servers/${serverId}/uploads`, file);
    },
    discard(serverId: string, path: string): Promise<void> {
      return http<void>('DELETE', `/api/v1/servers/${serverId}/uploads?path=${encodeURIComponent(path)}`);
    },
  },

  profile: {
    /** My own marketplace profile. Clients discover freelancers from it. */
    async get(): Promise<FreelancerProfile> {
      if (isMockMode()) return mock.profile.get();
      return http<FreelancerProfile>('GET', '/api/v1/me/freelancer-profile');
    },
    async save(input: Partial<FreelancerProfile>): Promise<FreelancerProfile> {
      if (isMockMode()) return mock.profile.save(input);
      return http<FreelancerProfile>('PUT', '/api/v1/me/freelancer-profile', input);
    },
    /** Any freelancer's full profile, for clients. */
    async of(id: string): Promise<PublicFreelancerProfile> {
      if (isMockMode()) return mock.profile.of(id);
      return http<PublicFreelancerProfile>('GET', `/api/v1/freelancers/${id}/profile`);
    },
  },

  freelancer: {
    /** Every ticket I applied to (pending, accepted, not selected), newest first. */
    async jobs(): Promise<FreelancerJob[]> {
      if (isMockMode()) return mock.freelancer.jobs();
      const rows = await http<Record<string, unknown>[]>('GET', '/api/v1/freelancer/jobs');
      return rows.map(normalizeJob);
    },
  },

  plans: {
    /** Creates the #progress channel on servers that predate it. Safe to call repeatedly. */
    async ensureChannels(serverId: string): Promise<void> {
      if (isMockMode()) return mock.plans.ensureChannels(serverId);
      await http('POST', `/api/v1/servers/${serverId}/plan/channels`);
    },
    async get(serverId: string): Promise<ProjectPlan | null> {
      if (isMockMode()) return mock.plans.get(serverId);
      const raw = await http<Record<string, unknown> | null>('GET', `/api/v1/servers/${serverId}/plan`);
      return raw ? normalizePlan(raw) : null;
    },
    async generate(serverId: string): Promise<ProjectPlan> {
      if (isMockMode()) return mock.plans.generate(serverId);
      return normalizePlan(await http<Record<string, unknown>>('POST', `/api/v1/servers/${serverId}/plan/generate`));
    },
    async save(serverId: string, input: PlanSaveInput): Promise<ProjectPlan> {
      if (isMockMode()) return mock.plans.save(serverId, input);
      return normalizePlan(await http<Record<string, unknown>>('PUT', `/api/v1/servers/${serverId}/plan`, input));
    },
    async submit(serverId: string, input: PlanSaveInput): Promise<ProjectPlan> {
      if (isMockMode()) return mock.plans.submit(serverId, input);
      return normalizePlan(await http<Record<string, unknown>>('POST', `/api/v1/servers/${serverId}/plan/submit`, input));
    },
    async respond(serverId: string, action: 'accept' | 'request_changes', feedback: string): Promise<ProjectPlan> {
      if (isMockMode()) return mock.plans.respond(serverId, action, feedback);
      return normalizePlan(await http<Record<string, unknown>>('POST', `/api/v1/servers/${serverId}/plan/respond`, { action, feedback }));
    },
    async generateAssets(serverId: string): Promise<PlanAssets> {
      if (isMockMode()) return mock.plans.generateAssets(serverId);
      return http<PlanAssets>('POST', `/api/v1/servers/${serverId}/plan/assets`);
    },
    async improvePrompt(serverId: string, text: string): Promise<PlanAssets['prompt']> {
      if (isMockMode()) return mock.plans.improvePrompt(serverId, text);
      return http<PlanAssets['prompt']>('POST', `/api/v1/servers/${serverId}/plan/prompt`, { text });
    },
  },
};
