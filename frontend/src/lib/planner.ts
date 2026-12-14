import type {
  Brief,
  BriefItem,
  PlanAssets,
  PlanCost,
  PlanDiagram,
  PlanMonth,
  PlanSummary,
  PlanSummaryItem,
  PlanTask,
  ProjectPlan,
} from '../types';
import { uid } from './utils';

/* ────────────────────────────────────────────────────────────────────────────
 * Project planner. Pure functions, no I/O.
 *
 * Used directly in demo mode and mirrored by backend/app/modules/plans/planner.py
 * so the live API produces the same shape. Keep the two in sync.
 * ────────────────────────────────────────────────────────────────────────── */

export const HOURLY_RATE = 800; // ₹ per hour, used for the cost estimate
export const HOURS_PER_MONTH = 120; // productive hours in one month
export const MAX_MONTHS = 12;
const DAY_MS = 86_400_000;

const roundTo = (n: number, step: number): number => Math.round(n / step) * step;
const isoDate = (d: Date): string => d.toISOString().slice(0, 10);
const addDays = (d: Date, days: number): Date => new Date(d.getTime() + days * DAY_MS);

/* ───────── summary ───────── */

function toSummaryItem(i: BriefItem): PlanSummaryItem {
  return { id: i.id, title: i.title, detail: i.detail || i.question || '' };
}

export function buildSummary(brief: Brief): PlanSummary {
  const confirmed = brief.items.filter((i) => i.status === 'confirmed').map(toSummaryItem);
  const unclear = brief.items.filter((i) => i.status === 'unclear').map(toSummaryItem);
  const missing = brief.items.filter((i) => i.status === 'missing').map(toSummaryItem);
  const deliverables = brief.deliverables.map((d) => ({ id: d.id, title: d.title, detail: d.description ?? '' }));
  const tbc = unclear.length + missing.length;
  const headline =
    brief.summary?.trim() ||
    `${brief.title}: ${confirmed.length} confirmed requirement${confirmed.length === 1 ? '' : 's'}, ${tbc} still to clarify, ${deliverables.length} deliverable${deliverables.length === 1 ? '' : 's'}.`;
  return { headline, confirmed, unclear, missing, deliverables };
}

/* ───────── cost ───────── */

export function sumHours(months: PlanMonth[]): number {
  return months.reduce((n, m) => n + m.tasks.reduce((h, t) => h + (Number(t.hours) || 0), 0), 0);
}

/** Cost from hours: hourly rate plus a contingency of 5% per unresolved item (max 25%). */
export function estimateCost(months: PlanMonth[], unresolved: number): PlanCost {
  const per_month = months.map((m) => {
    const hours = m.tasks.reduce((h, t) => h + (Number(t.hours) || 0), 0);
    return { month: m.month, hours, amount: hours * HOURLY_RATE };
  });
  const hours = per_month.reduce((n, m) => n + m.hours, 0);
  const subtotal = hours * HOURLY_RATE;
  const contingency_pct = Math.min(25, Math.max(0, unresolved) * 5);
  const contingency = Math.round((subtotal * contingency_pct) / 100);
  return {
    hourly_rate: HOURLY_RATE,
    hours,
    subtotal,
    contingency_pct,
    contingency,
    total: roundTo(subtotal + contingency, 500),
    per_month,
  };
}

/* ───────── plan generation ───────── */

interface Draft {
  title: string;
  hours: number;
  deliverableId?: string | null;
}

function monthDates(start: Date, month: number): { start_date: string; end_date: string } {
  return { start_date: isoDate(addDays(start, (month - 1) * 30)), end_date: isoDate(addDays(start, month * 30 - 1)) };
}

export function generatePlan(
  brief: Brief,
  opts: { timelineDays?: number | null; startDate?: Date } = {},
): { months: PlanMonth[]; cost: PlanCost } {
  const start = opts.startDate ?? new Date();
  const byId = new Map(brief.items.map((i) => [i.id, i]));
  const unresolved = brief.items.filter((i) => i.status === 'unclear' || i.status === 'missing');

  const setup: Draft = { title: 'Kickoff, requirement sign-off and project setup', hours: 12 };
  const clarify: Draft[] = unresolved.slice(0, 6).map((i) => ({ title: `Clarify with client: ${i.title}`, hours: 2 }));
  const work: Draft[] = brief.deliverables.length
    ? brief.deliverables.map((d) => {
        const effort = (d.source_item_id ? byId.get(d.source_item_id)?.effort : undefined) ?? 1;
        return { title: d.title, hours: Math.round(10 + 10 * Math.max(1, Math.min(5, effort))), deliverableId: d.id };
      })
    : brief.items
        .filter((i) => i.status === 'confirmed')
        .map((i) => ({ title: i.title, hours: Math.round(10 + 10 * Math.max(1, Math.min(5, i.effort || 1))), deliverableId: i.id }));
  const qa: Draft = { title: 'QA, bug fixing and handover', hours: 16 };

  const body = [setup, ...clarify, ...work];
  const bodyHours = body.reduce((n, t) => n + t.hours, 0);
  const total = bodyHours + qa.hours;

  let monthCount = opts.timelineDays ? Math.ceil(opts.timelineDays / 30) : Math.ceil(total / HOURS_PER_MONTH);
  monthCount = Math.max(1, Math.min(MAX_MONTHS, monthCount, body.length + 1));

  // Spread the tasks across months in order, aiming for even hours.
  const buckets: Draft[][] = Array.from({ length: monthCount }, () => []);
  const target = total / monthCount;
  let m = 0;
  let acc = 0;
  for (const t of body) {
    if (m < monthCount - 1 && acc >= target * (m + 1) - t.hours / 2 && buckets[m].length > 0) m += 1;
    buckets[m].push(t);
    acc += t.hours;
  }
  buckets[monthCount - 1].push(qa);

  const months: PlanMonth[] = buckets.map((tasks, idx) => {
    const month = idx + 1;
    const { start_date, end_date } = monthDates(start, month);
    const deliverables = tasks.filter((t) => t.deliverableId);
    const milestones = deliverables.map((t, k) => ({
      id: uid('pm'),
      title: t.title,
      due_date: isoDate(addDays(new Date(start_date), Math.round(((k + 1) / (deliverables.length + (month === monthCount ? 1 : 0))) * 28))),
      deliverable_id: t.deliverableId ?? null,
    }));
    if (month === monthCount) {
      milestones.push({ id: uid('pm'), title: 'Final handover', due_date: end_date, deliverable_id: null });
    }
    const first = tasks.find((t) => t.deliverableId) ?? tasks[0];
    return {
      month,
      title: month === 1 ? 'Foundation' : month === monthCount ? 'Delivery & handover' : `Build phase ${month - 1}`,
      focus: first ? first.title : 'Planning',
      start_date,
      end_date,
      tasks: tasks.map((t) => ({ id: uid('pt'), title: t.title, hours: t.hours })),
      milestones,
    };
  });

  return { months, cost: estimateCost(months, unresolved.length) };
}

export function baselineOf(months: PlanMonth[]): Array<Array<[string, number]>> {
  return months.map((m) => m.tasks.map((t): [string, number] => [t.title.trim(), Number(t.hours) || 0]));
}

/** True when the months/tasks/hours differ from the generated baseline. */
export function planDiffers(months: PlanMonth[], baseline: ProjectPlan['baseline']): boolean {
  return JSON.stringify(baselineOf(months)) !== JSON.stringify(baseline.months);
}

export function unresolvedCount(summary: PlanSummary): number {
  return summary.unclear.length + summary.missing.length;
}

/** Re-flows month dates after months are added or removed, and keeps milestone dates inside their month. */
export function normalizeMonths(months: PlanMonth[], start: Date = new Date()): PlanMonth[] {
  const first = months[0]?.start_date ? new Date(months[0].start_date) : start;
  return months.map((m, idx) => {
    const month = idx + 1;
    const { start_date, end_date } = monthDates(first, month);
    return {
      ...m,
      month,
      start_date,
      end_date,
      milestones: m.milestones.map((ms) => (ms.due_date >= start_date && ms.due_date <= end_date ? ms : { ...ms, due_date: end_date })),
    };
  });
}

export function newTask(): PlanTask {
  return { id: uid('pt'), title: 'New task', hours: 8 };
}

export function validatePlanNotes(
  plan: Pick<ProjectPlan, 'baseline' | 'cost'>,
  months: PlanMonth[],
  finalCost: number,
  planNote: string,
  costNote: string,
  estimate: PlanCost,
): { plan_note?: string; cost_note?: string } {
  const errors: { plan_note?: string; cost_note?: string } = {};
  if (planDiffers(months, plan.baseline) && planNote.trim().length < 20) {
    errors.plan_note = 'You changed the plan. Explain your approach in at least 20 characters.';
  }
  if (Math.round(finalCost) !== Math.round(estimate.total) && costNote.trim().length < 20) {
    errors.cost_note = 'Your price differs from the estimate. Explain why in at least 20 characters.';
  }
  return errors;
}

/* ───────── build assets: diagrams, prompt, prototype ───────── */

const INTEGRATIONS: Array<[RegExp, string]> = [
  [/\b(stripe|razorpay|payment|checkout|upi)\b/i, 'Payment gateway'],
  [/\b(sms|otp|twilio)\b/i, 'SMS / OTP provider'],
  [/\b(email|mail|newsletter|reminder)s?\b/i, 'Email service'],
  [/\b(google|oauth|sso)\b/i, 'Google sign-in'],
  [/\b(shiprocket|courier|shipping|delivery tracking)\b/i, 'Courier API'],
  [/\b(maps?|location|geo)\b/i, 'Maps API'],
  [/\b(gst|invoice|invoicing)\b/i, 'Invoice generator'],
  [/\b(analytics|reports?|dashboard)\b/i, 'Analytics store'],
];

const STACKS: Array<[RegExp, string]> = [
  [/next\.?js/i, 'Next.js'],
  [/\breact\b/i, 'React'],
  [/flutter/i, 'Flutter'],
  [/react native/i, 'React Native'],
  [/webflow/i, 'Webflow'],
  [/node/i, 'Node.js'],
  [/python|django|fastapi|flask/i, 'Python API'],
  [/supabase/i, 'Supabase'],
  [/firebase/i, 'Firebase'],
  [/postgres/i, 'PostgreSQL'],
];

function corpus(brief: Brief): string {
  return `${brief.title} ${brief.original_text} ${brief.items.map((i) => `${i.title} ${i.detail}`).join(' ')}`;
}

function detectStack(brief: Brief): { frontend: string; backend: string; data: string } {
  const text = corpus(brief);
  const found = STACKS.filter(([re]) => re.test(text)).map(([, n]) => n);
  const frontend = found.find((n) => ['Next.js', 'React', 'Flutter', 'React Native', 'Webflow'].includes(n)) ?? 'Web app (React)';
  const backend = found.find((n) => ['Node.js', 'Python API', 'Supabase', 'Firebase'].includes(n)) ?? 'REST API';
  const data = found.find((n) => ['PostgreSQL', 'Supabase', 'Firebase'].includes(n)) ?? 'Database';
  return { frontend, backend, data };
}

export function buildDiagrams(brief: Brief, months: PlanMonth[]): PlanDiagram[] {
  const stack = detectStack(brief);
  const text = corpus(brief);
  const integrations = INTEGRATIONS.filter(([re]) => re.test(text)).map(([, n]) => n).slice(0, 4);

  const architecture: PlanDiagram = {
    id: 'architecture',
    title: 'System architecture',
    description: 'How the main parts talk to each other, inferred from the confirmed requirements.',
    nodes: [
      { id: 'users', label: 'Users', layer: 0 },
      { id: 'web', label: stack.frontend, layer: 1 },
      { id: 'api', label: stack.backend, layer: 2 },
      { id: 'db', label: stack.data, layer: 3 },
      ...integrations.map((label, i) => ({ id: `int${i}`, label, layer: 3 })),
    ],
    edges: [
      { from: 'users', to: 'web', label: 'uses' },
      { from: 'web', to: 'api', label: 'requests' },
      { from: 'api', to: 'db', label: 'reads / writes' },
      ...integrations.map((_, i) => ({ from: 'api', to: `int${i}` })),
    ],
  };

  const roadmap: PlanDiagram = {
    id: 'roadmap',
    title: 'Delivery roadmap',
    description: 'Month by month milestones from the approved plan.',
    nodes: [
      { id: 'start', label: 'Kickoff', layer: 0 },
      ...months.flatMap((m) =>
        (m.milestones.length ? m.milestones : [{ id: `m${m.month}`, title: m.title }]).map((ms) => ({
          id: `n_${ms.id}`,
          label: ms.title.length > 34 ? `${ms.title.slice(0, 32)}…` : ms.title,
          layer: m.month,
        })),
      ),
    ],
    edges: [],
  };
  // Chain: kickoff -> first node of each month -> first node of next month
  const firstOfLayer = new Map<number, string>();
  roadmap.nodes.forEach((n) => {
    if (!firstOfLayer.has(n.layer)) firstOfLayer.set(n.layer, n.id);
  });
  for (let l = 1; l <= months.length; l += 1) {
    const prev = firstOfLayer.get(l - 1);
    roadmap.nodes.filter((n) => n.layer === l).forEach((n) => {
      if (prev) roadmap.edges.push({ from: prev, to: n.id });
    });
  }
  return [architecture, roadmap];
}

export function buildPrototype(brief: Brief): PlanAssets['prototype'] {
  const screens = (brief.deliverables.length ? brief.deliverables.map((d) => d.title) : brief.items.filter((i) => i.status === 'confirmed').map((i) => i.title)).slice(0, 8);
  const confirmed = brief.items.filter((i) => i.status === 'confirmed').slice(0, 3).map((i) => i.title.toLowerCase());
  return {
    title: `${brief.title}: clickable prototype`,
    idea: `A clickable, no-backend prototype that walks the client through the core journey${confirmed.length ? ` (${confirmed.join(', ')})` : ''} using sample data, so scope and look-and-feel can be approved before the build starts.`,
    screens,
    interactions: ['Navigate between every screen from the main menu', 'Fill and submit the primary form with sample data', 'Show one empty, one loading and one error state', 'Add a feedback button so the client can comment on each screen'],
  };
}

export function buildPrompt(brief: Brief, months: PlanMonth[]): string {
  const stack = detectStack(brief);
  const confirmed = brief.items.filter((i) => i.status === 'confirmed');
  const unresolved = brief.items.filter((i) => i.status !== 'confirmed');
  const lines = [
    'Act as a senior full-stack engineer and build the project described below.',
    '',
    `Project: ${brief.title}`,
    `Stack: ${stack.frontend} + ${stack.backend} + ${stack.data}`,
    '',
    'Confirmed requirements:',
    ...(confirmed.length ? confirmed.map((i) => `- ${i.title}${i.detail ? `: ${i.detail}` : ''}`) : ['- (none confirmed yet)']),
    '',
    'Deliverables:',
    ...(brief.deliverables.length ? brief.deliverables.map((d) => `- ${d.title}`) : ['- See the requirements above']),
    '',
    'Phases:',
    ...months.map((m) => `- Month ${m.month} (${m.title}): ${m.tasks.map((t) => t.title).join('; ')}`),
    '',
    'Out of scope until the client confirms:',
    ...(unresolved.length ? unresolved.map((i) => `- ${i.title}`) : ['- Nothing pending']),
    '',
    'Output: working, tested code with a short README, clean commits per deliverable, and no features beyond the confirmed scope.',
  ];
  return lines.join('\n');
}

export function buildAssets(brief: Brief, months: PlanMonth[], prompt?: string): PlanAssets {
  return {
    diagrams: buildDiagrams(brief, months),
    prompt: { text: prompt ?? buildPrompt(brief, months), improved: false, changes: [] },
    prototype: buildPrototype(brief),
  };
}

/* ───────── prompt improvement ───────── */

const TYPOS: Record<string, string> = {
  teh: 'the', recieve: 'receive', adress: 'address', wich: 'which', wiht: 'with', thier: 'their', definately: 'definitely',
  seperate: 'separate', occured: 'occurred', paymnet: 'payment', pyament: 'payment', authentification: 'authentication',
  autentication: 'authentication', databse: 'database', datbase: 'database', dashbord: 'dashboard', responsve: 'responsive',
  reponsive: 'responsive', ligin: 'login', loign: 'login', pasword: 'password', passwrod: 'password', functionlity: 'functionality',
  fucntion: 'function', funtion: 'function', requirment: 'requirement', requirments: 'requirements', apllication: 'application',
  aplication: 'application', websit: 'website', wesite: 'website', mobil: 'mobile', secuirty: 'security', securty: 'security',
  perfomance: 'performance', performace: 'performance', integeration: 'integration', intergration: 'integration',
  deploymnet: 'deployment', develope: 'develop', develpoment: 'development', desing: 'design', desgin: 'design',
  bakend: 'backend', fronend: 'frontend', frontned: 'frontend', cuztomer: 'customer', custmer: 'customer',
};

export interface PromptImprovement {
  text: string;
  changes: string[];
}

export function improvePrompt(raw: string, fallbackBase: string): PromptImprovement {
  const changes: string[] = [];
  let text = raw.replace(/\r\n/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();

  let fixed = 0;
  text = text.replace(/\b[A-Za-z]+\b/g, (w) => {
    const hit = TYPOS[w.toLowerCase()];
    if (!hit) return w;
    fixed += 1;
    return w[0] === w[0].toUpperCase() ? hit[0].toUpperCase() + hit.slice(1) : hit;
  });
  if (fixed > 0) changes.push(`Fixed ${fixed} spelling mistake${fixed === 1 ? '' : 's'}`);

  const squeezed = text.replace(/ {2,}/g, ' ');
  if (squeezed !== text) {
    text = squeezed;
    changes.push('Removed extra spaces');
  }
  const capitalised = text.replace(/(^|[.!?]\s+)([a-z])/g, (_m, p: string, c: string) => `${p}${c.toUpperCase()}`);
  if (capitalised !== text) {
    text = capitalised;
    changes.push('Capitalised sentences');
  }

  const words = text.split(/\s+/).filter(Boolean).length;
  const structured = /requirements|deliverables|constraints|output/i.test(text);
  if (words < 40 || !structured) {
    text = `${text}\n\n--- Added context from the approved plan ---\n${fallbackBase}`;
    changes.push(words < 40 ? 'Prompt was short, so the approved plan context was added' : 'Added the missing structure: requirements, deliverables and output format');
  } else if (!/^(act as|you are)/i.test(text)) {
    text = `Act as a senior full-stack engineer.\n\n${text}`;
    changes.push('Added a role line so the assistant knows what to do');
  }
  if (!/[.!?:]$/.test(text.trim())) text = `${text.trim()}.`;
  if (changes.length === 0) changes.push('Prompt was already clear. No changes needed');
  return { text, changes };
}

/* ───────── light text clean-up for anything the freelancer types (notes, task and milestone names) ───────── */

/** Fixes common spelling mistakes, spacing and sentence capitals. Never adds content. */
export function polishText(raw: string, opts: { sentence?: boolean } = {}): string {
  let text = raw.replace(/\r\n/g, '\n').replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (!text) return text;
  text = text.replace(/\b[A-Za-z]+\b/g, (w) => {
    const hit = TYPOS[w.toLowerCase()];
    if (!hit) return w;
    return w[0] === w[0].toUpperCase() ? hit[0].toUpperCase() + hit.slice(1) : hit;
  });
  text = text.replace(/\bi\b/g, 'I').replace(/\s+([,.!?;:])/g, '$1');
  text = text.replace(/(^|[.!?]\s+)([a-z])/g, (_m, p: string, c: string) => `${p}${c.toUpperCase()}`);
  if (opts.sentence && !/[.!?:]$/.test(text)) text += '.';
  return text;
}

/** For the client's project description: clean it up and list what a freelancer will still need to ask. */
export function improveRequirement(raw: string): PromptImprovement {
  const changes: string[] = [];
  let text = polishText(raw);
  if (text !== raw.trim()) changes.push('Fixed spelling, spacing and capital letters');
  const missing: string[] = [];
  if (!/(₹|rs\.?\s?\d|inr|\$|budget)/i.test(text)) missing.push('your budget');
  if (!/(deadline|within|weeks?|months?|days?|by\s+\d|launch|\bdue\b)/i.test(text)) missing.push('when you need it live');
  if (!/(web|website|app|android|ios|mobile|dashboard|api|landing|store|portal)/i.test(text)) missing.push('what you are building (website, app, dashboard…)');
  if (!/(users?|customers?|admin|staff|members?|visitors?)/i.test(text)) missing.push('who will use it');
  if (!/(logo|photos?|content|brand|design|figma|copy|assets?)/i.test(text)) missing.push('what material you will provide (logo, photos, content)');
  if (text && !/[.!?]$/.test(text)) text += '.';
  if (missing.length > 0) {
    text += `\n\nAlso, please confirm: ${missing.join('; ')}.`;
    changes.push(`Added questions about ${missing.length} missing detail${missing.length === 1 ? '' : 's'}`);
  }
  if (changes.length === 0) changes.push('Your description is already clear');
  return { text, changes };
}
