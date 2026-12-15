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

export interface PendingConfirmationProposalSummary {
  id: string;
  ticket_id: string;
  freelancer_id: string;
  freelancer_name?: string | null;
  price: number;
  timeline_days: number;
  status: string;
  confirmation_expires_at?: string | null;
}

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
  pending_confirmation_proposal?: PendingConfirmationProposalSummary | null;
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

export type ReportStatus = 'open' | 'under_review' | 'resolved' | 'dismissed';

/** A row of the admin dispute queue: a project dispute (default) or a general report (`kind: 'general'`). */
export interface Dispute {
  id: string;
  /** Absent on older/demo data, which are always project disputes. */
  kind?: 'project' | 'general';
  /** Null for a general report that isn't about a project. */
  ticket_id: string | null;
  ticket_title?: string | null;
  server_id: string | null;
  raised_by: string | null;
  reason: string;
  status: ReportStatus;
  reporter_name?: string | null;
  reporter_role?: string | null;
  reported_target?: 'user' | 'admin' | null;
  reported_user_id?: string | null;
  reported_name?: string | null;
  reported_role?: string | null;
  admin_notes?: string | null;
  resolution: DisputeResolution | null;
  resolution_note: string | null;
  resolved_by: string | null;
  resolved_at: string | null;
  created_at: string;
}

/* ───────── Admin warnings (POST /api/v1/admin/warnings, GET /api/v1/warnings/mine) ───────── */

/** What the recipient sees: no internal note, no issuing admin, no reporter. */
export interface UserWarning {
  id: string;
  title: string;
  message: string;
  is_read: boolean;
  created_at: string;
  read_at: string | null;
  reference: string | null;
  ticket_id: string | null;
  ticket_title: string | null;
}

export interface AdminWarning {
  id: string;
  user_id: string;
  user_name: string | null;
  user_role: string | null;
  report_id: string | null;
  dispute_id: string | null;
  source_kind: 'general' | 'project' | null;
  ticket_id: string | null;
  ticket_title: string | null;
  issued_by: string | null;
  issued_by_name: string | null;
  title: string;
  message: string;
  admin_note: string | null;
  is_read: boolean;
  created_at: string;
  read_at: string | null;
}

export interface WarningInput {
  report_id?: string;
  dispute_id?: string;
  user_id: string;
  title: string;
  message: string;
  admin_note?: string;
}

/* ───────── Report Dispute (POST /api/v1/reports) ───────── */

export interface ReportPerson {
  id: string;
  name: string;
  role: 'client' | 'freelancer';
  email_hint: string | null;
}

export interface ReportProject {
  id: string;
  title: string;
  status: string;
  counterpart_id: string | null;
  counterpart_name: string | null;
}

export interface ReportInput {
  target_type: 'user' | 'admin';
  reported_user_id: string | null;
  ticket_id: string | null;
  reason: string;
}

export interface MyReport {
  id: string;
  reported_target: 'user' | 'admin';
  reported_user_id: string | null;
  reported_name: string | null;
  reported_role: string | null;
  ticket_id: string | null;
  ticket_title: string | null;
  reason: string;
  status: ReportStatus;
  created_at: string;
}

/* ───────── Admin platform directory (GET /api/v1/admin/clients|freelancers) ───────── */

export interface AdminPage<T> {
  items: T[];
  total: number;
  page: number;
  page_size: number;
}

export interface AdminListParams {
  q?: string;
  page?: number;
  pageSize?: number;
}

interface AdminPerson {
  id: string;
  name: string;
  email: string | null;
  avatar_url: string | null;
  created_at: string;
}

export interface AdminClientSummary extends AdminPerson {
  tickets_posted: number;
  projects_total: number;
  projects_completed: number;
  projects_active: number;
  disputes_count: number;
}

export interface AdminCollaborator {
  id: string;
  name: string;
  avatar_url: string | null;
  projects_count: number;
  completed_count: number;
  last_project_at: string;
}

export interface AdminClientTicket extends AdminProjectDispute {
  id: string;
  title: string;
  status: string;
  created_at: string;
  published_at: string | null;
  completed_at: string | null;
  budget_min: number | string;
  budget_max: number | string;
  agreed_price: number | string | null;
  proposals_count: number;
  server_id: string | null;
  server_status: string | null;
  freelancer_id: string | null;
  freelancer_name: string | null;
  client_name?: string | null;
}

export interface AdminDisputeRef {
  id: string;
  ticket_id: string;
  ticket_title: string;
  status: 'open' | 'resolved';
  resolution: DisputeResolution | null;
  reason: string;
  created_at: string;
  resolved_at?: string | null;
  raised_by?: string | null;
  raised_by_name?: string | null;
  raised_by_role?: string | null;
  other_party_name?: string | null;
  /** Whether the viewed user raised the dispute or it was raised against them. */
  direction?: 'raised_by_user' | 'against_user';
}

/** Dispute summary attached to a project row of a user's profile (all optional: older API responses omit them). */
export interface AdminProjectDispute {
  is_disputed?: boolean;
  dispute_id?: string | null;
  dispute_status?: 'open' | 'resolved' | null;
  dispute_reason?: string | null;
  dispute_resolution?: DisputeResolution | null;
  dispute_raised_at?: string | null;
  disputes_total?: number;
}

/** A general report (not a project dispute) the user submitted or received. */
export interface AdminUserReport {
  id: string;
  direction: 'received' | 'submitted';
  category: string;
  status: 'open' | 'under_review' | 'resolved' | 'dismissed';
  reason: string;
  created_at: string;
  reporter_name: string | null;
  reporter_role: string | null;
  reported_name: string | null;
  reported_role: string | null;
  ticket_id: string | null;
  ticket_title: string | null;
}

export interface AdminDisputeStats {
  /** Distinct projects with any dispute (open or resolved) or currently disputed. */
  projects_disputed: number;
  disputes_open?: number;
  disputes_resolved?: number;
  reports_received?: number;
  reports_submitted?: number;
}

export interface AdminClientDetail extends AdminPerson {
  reports?: AdminUserReport[];
  warnings?: AdminWarning[];
  stats: AdminDisputeStats & {
    tickets_total: number;
    tickets_posted: number;
    tickets_draft: number;
    tickets_open: number;
    tickets_cancelled: number;
    projects_total: number;
    projects_active: number;
    projects_completed: number;
    disputes_count: number;
  };
  tickets: AdminClientTicket[];
  freelancers: AdminCollaborator[];
  disputes: AdminDisputeRef[];
}

export interface AdminFreelancerSummary extends AdminPerson {
  headline: string | null;
  skills: string[];
  proposals_count: number;
  projects_completed: number;
  projects_active: number;
  rating: number | null;
  review_count: number;
}

export interface AdminFreelancerProject extends AdminProjectDispute {
  freelancer_id?: string | null;
  freelancer_name?: string | null;
  server_id: string;
  ticket_id: string;
  title: string;
  server_status: string;
  ticket_status: string;
  agreed_price: number | string;
  client_id: string;
  client_name: string;
  created_at: string;
  completed_at: string | null;
}

export interface AdminFreelancerProposal {
  id: string;
  ticket_id: string;
  ticket_title: string;
  ticket_status: string;
  client_name: string;
  price: number | string;
  timeline_days: number;
  status: string;
  created_at: string;
}

export interface AdminFreelancerDetail extends AdminPerson {
  warnings?: AdminWarning[];
  disputes?: AdminDisputeRef[];
  reports?: AdminUserReport[];
  has_freelancer_profile: boolean;
  headline: string | null;
  bio: string | null;
  skills: string[];
  location: string | null;
  availability: string | null;
  portfolio_url: string | null;
  github_url: string | null;
  min_project_budget: number | string | null;
  max_project_budget: number | string | null;
  last_active_at: string | null;
  stats: AdminDisputeStats & {
    proposals_total: number;
    proposals_pending: number;
    proposals_accepted: number;
    proposals_rejected: number;
    proposals_withdrawn: number;
    projects_total: number;
    projects_active: number;
    projects_completed: number;
    rating: number | null;
    review_count: number;
  };
  projects: AdminFreelancerProject[];
  proposals: AdminFreelancerProposal[];
  clients: AdminCollaborator[];
  past_projects: Array<{ id: string; title: string; brief_summary: string; completed_at: string | null }>;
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
  /** True when phone and email were withheld: they unlock only after the proposal confirmation creates a project. */
  contact_hidden?: boolean;
}
