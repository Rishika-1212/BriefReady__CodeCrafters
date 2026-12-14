export type Role = 'client' | 'freelancer' | 'admin';
export type Availability = 'available' | 'part_time' | 'busy';
export type Priority = 'high' | 'medium' | 'low';
export type BriefStatus = 'analysed' | 'clarifying' | 'verified' | 'published' | 'completed';

export interface SourceSpan {
  doc: number;
  start: number;
  end: number;
}

export interface ClientReply {
  id: string;
  text: string;
  created_at: string;
  resolved?: number;
}

export interface User {
  id: string;
  name: string;
  email: string | null;
  role: Role;
  isGuest?: boolean;
  isLocal?: boolean;
  email_verified?: boolean;
  is_anonymous?: boolean;
  avatar_color?: string;
}
export type AppUser = User;

export type ItemStatus = 'confirmed' | 'unclear' | 'missing';
export type RawItemStatus = ItemStatus | 'tbc';
export type ItemCategory =
  | 'scope'
  | 'platform'
  | 'integrations'
  | 'budget'
  | 'timeline'
  | 'deliverables'
  | 'assets'
  | 'revisions'
  | 'other'
  | (string & {});

export interface BriefItem {
  id: string;
  key: string;
  feature_key?: string | null;
  title: string;
  detail: string;
  status: ItemStatus;
  ui_status?: ItemStatus;
  category: ItemCategory;
  quote?: string | null;
  source_quote?: string;
  span?: SourceSpan | null;
  weight: number;
  priority: Priority;
  effort: number;
  from_reply?: boolean;
  added_in?: 'initial' | 'reply' | 'scope_change';
  question: string | null;
  scope_flag_id?: string;
}

export interface Deliverable {
  id: string;
  title: string;
  done?: boolean;
  source_item_id?: string | null;
  description?: string;
  acceptance_criteria?: string;
  is_change_request?: boolean;
  due_date?: string | null;
}

export interface BriefCounts {
  confirmed: number;
  unclear: number;
  missing: number;
  tbc?: number;
  change_requests?: number;
  open_questions?: number;
}
export type ItemCounts = BriefCounts;

export interface ClarificationQuestion {
  id: string;
  item_id: string;
  itemTitle?: string;
  text: string;
  question?: string;
  priority: Priority;
  status: ItemStatus;
}

export interface Brief {
  id: string;
  title: string;
  original_text: string;
  language?: string;
  summary?: string;
  readiness_score: number;
  readiness_label?: 'Ready' | 'Needs clarification' | 'Too vague';
  status: BriefStatus;
  owner_id: string;
  created_at: string;
  updated_at: string;
  items: BriefItem[];
  deliverables: Deliverable[];
  replies: ClientReply[];
  questions?: string[];
  clarification_questions?: Array<{
    rank?: number;
    question: string;
    related_item_id?: string | null;
    impact_cost?: number;
    impact_timeline?: number;
    impact_scope?: number;
    impact_score?: number;
  }>;
  open_questions?: string[];
  contradictions?: string[];
  change_requests: Array<{ id: string; title: string; quote: string; created_at: string }>;
  ticket_id?: string | null;
  server_id?: string | null;
  is_demo?: boolean;
}

export interface BriefPatch {
  title?: string;
  deliverables?: Deliverable[];
}

export type TicketStatus =
  | 'draft'
  | 'open'
  | 'assigned'
  | 'in_progress'
  | 'delivered'
  | 'completed'
  | 'closed'
  | 'cancelled'
  | 'disputed';

export interface Ticket {
  id: string;
  brief_id: string;
  title: string;
  summary: string;
  status: TicketStatus;
  skills: string[];
  budget_min: number;
  budget_max: number;
  deadline: string | null;
  readiness_score: number;
  counts: BriefCounts;
  tbc_count?: number;
  tbc_factor?: string | null;
  client_id: string;
  owner_id?: string;
  client_name: string;
  created_at: string;
  proposals_count: number;
  proposal_count?: number;
  server_id?: string | null;
  brief?: Brief;
  my_proposal?: Proposal | null;
  is_demo?: boolean;
}

export interface TicketFilters {
  mine?: boolean;
  q?: string;
  skill?: string;
  budget_min?: number;
  budget_max?: number;
}

export interface TicketCreateInput {
  brief_id: string;
  skills: string[];
  budget_min: number;
  budget_max: number;
  deadline: string | null;
  publish?: boolean;
}

export interface Proposal {
  id: string;
  ticket_id: string;
  freelancer_id: string;
  freelancer_name: string;
  price: number;
  timeline_days: number;
  note: string;
  assumptions?: string[];
  status: 'pending' | 'accepted_pending_confirmation' | 'accepted' | 'rejected' | 'withdrawn' | 'expired';
  accepted_at?: string | null;
  confirmation_expires_at?: string | null;
  created_at: string;
  rating: number;
  rating_avg?: number | null;
  completion_rate: number;
  reviews_count: number;
  review_count?: number;
  is_demo?: boolean;
}

export interface ProposalInput {
  price: number;
  timeline_days: number;
  note: string;
  assumptions?: string[];
}

export interface ProposalDraft {
  ticket_id: string;
  suggested_price: number | null;
  suggested_timeline_days: number | null;
  proposal_note: string;
  confirmed_scope_summary: string[];
  assumptions: string[];
  tbc_items: string[];
  tbc_factor: string;
  degraded?: boolean;
}

export type ChannelKind = 'general' | 'progress' | 'requirements' | 'deliverables' | 'custom';

export interface Channel {
  id: string;
  server_id: string;
  name: string;
  kind: ChannelKind;
  read_only: boolean;
}

export type MilestoneStatus =
  | 'pending'
  | 'in_progress'
  | 'submitted'
  | 'accepted'
  | 'revision_requested';

export interface Milestone {
  id: string;
  server_id: string;
  deliverable_id: string | null;
  title: string;
  description?: string;
  status: MilestoneStatus;
  is_change_request?: boolean;
  due_date: string | null;
  submission_note: string | null;
  submission_url: string | null;
  revision_count: number;
  max_revisions: number;
  revision_notes?: string | null;
  revision_note?: string | null;
  started_at?: string | null;
  submitted_at: string | null;
  auto_accept_at: string | null;
  accepted_at: string | null;
  auto_accepted?: boolean;
}

export interface ChangeRequest {
  id: string;
  server_id: string;
  message_id: string | null;
  title: string;
  description: string;
  status: 'pending' | 'accepted_client' | 'accepted_freelancer' | 'accepted' | 'rejected';
  proposed_by: string;
  client_accepted: boolean;
  freelancer_accepted: boolean;
  impact_summary?: string | null;
  created_at: string;
}

export interface BriefVersion {
  id: string;
  server_id: string;
  version_number: number;
  version?: number;
  change_request_id: string | null;
  snapshot_json: Record<string, unknown>;
  brief?: Record<string, unknown>;
  summary?: string | null;
  created_at: string;
}

export interface ProjectServer {
  id: string;
  ticket_id: string;
  name: string;
  status: 'active' | 'completed' | 'archived' | 'disputed';
  client_id: string;
  owner_id?: string;
  client_name: string;
  freelancer_id: string;
  freelancer_name: string;
  price: number;
  agreed_price?: number;
  brief_version?: number;
  pending_scope_flags?: number;
  channels: Channel[];
  milestones: Milestone[];
  change_requests?: ChangeRequest[];
  brief_versions?: BriefVersion[];
  brief: Brief;
  created_at: string;
}

export interface FileMeta {
  name: string;
  size: number;
  url: string | null;
  path?: string | null;
}

export type ScopeFlagStatus = 'open' | 'pending_approval' | 'accepted' | 'dismissed';

export interface ScopeFlagMeta {
  status: ScopeFlagStatus;
  change_type: 'addition' | 'modification' | 'contradiction';
  quote: string;
  explanation: string;
  reason?: string;
  change_title: string;
  change_request_id?: string | null;
  client_accepted?: boolean;
  freelancer_accepted?: boolean;
  triggered_by?: string;
}

export interface Message {
  id: string;
  channel_id: string;
  sender_id: string | null;
  sender_name: string;
  kind: 'text' | 'system' | 'file' | 'scope_flag' | 'brief_pin' | 'deliverable';
  body: string;
  meta?: FileMeta | ScopeFlagMeta | Record<string, unknown> | null;
  created_at: string;
}

export interface SendMessageInput {
  body: string;
  kind?: Message['kind'];
  meta?: FileMeta | ScopeFlagMeta | null;
}

export interface ScoreBreakdown {
  relevance: number;
  rating_adjusted: number;
  completion_rate: number;
  active_days_ago: number;
  contributions: {
    relevance: number; // 0.50 * semantic
    skills: number; // 0.25 * skills
    reputation: number; // 0.15 * reputation
    recency: number; // 0.10 * recency
  };
}

export interface FreelancerResult {
  id: string;
  name: string;
  headline: string;
  skills: string[];
  min_project_budget: number;
  max_project_budget?: number | null;
  availability: 'available' | 'part_time' | 'busy';
  location: string;
  rating: number;
  reviews_count: number;
  projects_completed: number;
  bio: string;
  score: number;
  breakdown: ScoreBreakdown;
  is_new_talent: boolean;
  reserved_slot: boolean;
  match_reasons?: string[];
  is_demo?: boolean;
}

export interface FreelancerSearchParams {
  q?: string;
  skills?: string[];
  budget_max?: number | null;
  availability?: 'available' | 'part_time' | 'busy' | 'any';
  ticket_id?: string | null;
}

export interface Review {
  id: string;
  server_id: string;
  reviewer_id: string;
  reviewer_name: string;
  reviewee_id: string;
  reviewee_name: string;
  rating: number;
  comment: string;
  counts_for_ranking: boolean;
  ineligible_reason?: string | null;
  created_at: string;
}

export type DisputeResolution = 'resume' | 'complete' | 'cancel';

export interface Dispute {
  id: string;
  ticket_id: string;
  server_id: string | null;
  raised_by: string;
  reason: string;
  status: 'open' | 'resolved';
  resolution: DisputeResolution | null;
  resolution_note: string | null;
  resolved_by: string | null;
  resolved_at: string | null;
  created_at: string;
}


/* ───────── Freelancer: jobs, plans, build assets ───────── */

/** A ticket the freelancer has applied to, with the state of their own proposal. */
export interface FreelancerJob {
  ticket: Ticket;
  proposal: Proposal;
  server_id: string | null;
  /** Other freelancers who applied to the same ticket (excludes the caller). */
  other_applicants: number;
}

export type PlanStatus = 'draft' | 'pending_client' | 'accepted' | 'changes_requested';

export interface PlanSummaryItem {
  id: string;
  title: string;
  detail: string;
}

export interface PlanSummary {
  headline: string;
  confirmed: PlanSummaryItem[];
  unclear: PlanSummaryItem[];
  missing: PlanSummaryItem[];
  deliverables: PlanSummaryItem[];
}

export interface PlanTask {
  id: string;
  title: string;
  hours: number;
}

export interface PlanMilestone {
  id: string;
  title: string;
  due_date: string;
  deliverable_id?: string | null;
}

export interface PlanMonth {
  month: number;
  title: string;
  focus: string;
  start_date: string;
  end_date: string;
  tasks: PlanTask[];
  milestones: PlanMilestone[];
}

export interface PlanCost {
  hourly_rate: number;
  hours: number;
  subtotal: number;
  contingency_pct: number;
  contingency: number;
  /** System estimate (rounded). */
  total: number;
  per_month: Array<{ month: number; hours: number; amount: number }>;
}

export interface DiagramNode {
  id: string;
  label: string;
  layer: number;
}
export interface PlanDiagram {
  id: string;
  title: string;
  description: string;
  nodes: DiagramNode[];
  edges: Array<{ from: string; to: string; label?: string }>;
}

export interface PlanAssets {
  diagrams: PlanDiagram[];
  prompt: { text: string; improved: boolean; changes: string[]; original?: string | null };
  prototype: { title: string; idea: string; screens: string[]; interactions: string[] };
}

export interface ProjectPlan {
  id: string;
  server_id: string;
  version: number;
  status: PlanStatus;
  summary: PlanSummary;
  months: PlanMonth[];
  cost: PlanCost;
  /** The price the freelancer is asking. Defaults to `cost.total`. */
  final_cost: number;
  /** Structure the first generated version had: [[task title, hours], ...] per month. Used to detect edits. */
  baseline: { months: Array<Array<[string, number]>>; total_cost: number };
  plan_note: string;
  cost_note: string;
  client_feedback: string | null;
  assets: PlanAssets | null;
  created_at: string;
  updated_at: string;
  submitted_at: string | null;
  decided_at: string | null;
}

export interface PlanSaveInput {
  months: PlanMonth[];
  final_cost: number | null;
  plan_note: string;
  cost_note: string;
}

export interface EducationEntry { institution: string; degree: string; years: string; details: string }
export interface ExperienceEntry { company: string; role: string; period: string; details: string }
export interface ActivityEntry { title: string; details: string }
export interface CertificateEntry { title: string; link: string }
export interface ProjectLinkEntry { title: string; url: string }

/** A freelancer's resume-style profile. Entered once at sign-up (no file upload) and shown to clients. */
export interface FreelancerProfile {
  display_name: string;
  headline: string;
  bio: string;
  skills: string[];
  min_project_budget: number;
  availability: 'available' | 'part_time' | 'busy';
  location: string;
  portfolio_url?: string | null;
  github_url?: string | null;
  categories: string[];
  phone: string;
  contact_email: string;
  education: EducationEntry[];
  experience: ExperienceEntry[];
  extracurricular: ActivityEntry[];
  certificates: CertificateEntry[];
  project_links: ProjectLinkEntry[];
  onboarded: boolean;
  /** Sent on the wizard's last step; the server then marks the profile complete. */
  complete?: boolean;
}

export interface PublicFreelancerProfile extends FreelancerProfile {
  id: string;
  name: string;
}
