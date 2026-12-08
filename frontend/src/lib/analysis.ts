import type {
  Brief,
  BriefItem,
  BriefStatus,
  ClarificationQuestion,
  ClientReply,
  Deliverable,
  ItemCounts,
  ItemStatus,
  Priority,
  SourceSpan,
} from '../types';
import { uid } from './utils';

/* ────────────────────────────────────────────────────────────────────────────
 * Client-side analysis engine.
 *
 * The FastAPI backend is the source of truth for analysis. This module is the
 * deterministic fallback used by `mockFallback.ts` (so every screen is rich
 * before the backend exists) and also powers the instant what-if maths, the
 * reply merge and the exports in the UI.
 * ────────────────────────────────────────────────────────────────────────── */

interface Requirement {
  key: string;
  label: string;
  category: string;
  weight: number;
  effort: number;
  present: RegExp;
  confirm?: RegExp;
  absent: 'missing' | 'skip';
  onlyIf?: string[];
  toggle: boolean;
  deliverable: boolean;
  blurb?: string;
  confirmedDetail: string;
  unclearDetail: string;
  missingDetail: string;
  question: string;
  priority: Priority;
  extra?: { title: string; question: string };
}

const MONTH =
  '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';

const DEADLINE_CONFIRM = new RegExp(
  [
    `\\d{1,2}(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MONTH}\\b`,
    `\\b${MONTH}\\.?\\s+\\d{1,2}\\b`,
    `(?<![\\d₹.,])\\d{1,2}[/-]\\d{1,2}(?:[/-]\\d{2,4})?\\b`,
    `\\b(?:in|within|before|about|around|approx\\.?|roughly|over|takes?)\\s+(?:the next\\s+)?\\d+\\s*(?:days?|weeks?|months?)\\b`,
    `\\b\\d+\\s*(?:days?|weeks?|months?)\\s+(?:deadline|timeline|turnaround|delivery)\\b`,
    `\\bby\\s+(?:the\\s+)?(?:end of|next|this)\\s+(?:week|month|quarter|year)\\b`,
    `\\bby\\s+(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)\\b`,
  ].join('|'),
  'i',
);

const CATALOG: Requirement[] = [
  /* ── Scope & features ── */
  {
    key: 'storefront',
    label: 'Online storefront',
    category: 'Scope',
    weight: 3,
    effort: 8,
    present: /\b(?:e-?commerce|online (?:store|shop)|web ?store|sell(?:ing)? (?:\w+ ){0,3}online)\b/i,
    absent: 'skip',
    toggle: false,
    deliverable: true,
    confirmedDetail: 'The client wants an online store where customers can browse products and buy.',
    unclearDetail: '',
    missingDetail: '',
    question: '',
    priority: 'high',
  },
  {
    key: 'auth',
    label: 'User accounts & login',
    category: 'Features',
    weight: 3,
    effort: 3,
    present: /\b(?:log ?in|sign ?(?:in|up)|register|registration|user accounts?|accounts?|authentication|user profiles?)\b/i,
    absent: 'skip',
    toggle: true,
    deliverable: true,
    blurb: 'Sign-up, login and user profiles',
    confirmedDetail: 'Users need accounts and a way to sign in.',
    unclearDetail: '',
    missingDetail: 'Not requested in the original message.',
    question: 'Which sign-in methods should users have (email and password, Google, phone OTP)?',
    priority: 'medium',
    extra: { title: 'User roles & permissions', question: 'Are there different user roles (for example customer, staff, admin) with different access?' },
  },
  {
    key: 'payments',
    label: 'Payments & checkout',
    category: 'Features',
    weight: 3,
    effort: 5,
    present: /\b(?:pay(?:ments?)?|checkout|billing|subscriptions?|upi|razorpay|stripe|paytm|paypal|cards?)\b/i,
    confirm: /\b(?:razorpay|stripe|paytm|phonepe|paypal|cashfree|payu|upi|net ?banking|cash on delivery|cod)\b/i,
    absent: 'skip',
    toggle: true,
    deliverable: true,
    blurb: 'Accept online payments at checkout',
    confirmedDetail: 'A payment provider or method is named, so the integration scope is clear.',
    unclearDetail: 'Payments are mentioned, but the gateway and accepted methods are not specified.',
    missingDetail: 'Not requested in the original message.',
    question: 'Which payment gateway and methods (UPI, cards, wallets, cash on delivery) should checkout support?',
    priority: 'high',
    extra: { title: 'Refunds & failed-payment handling', question: 'How should refunds, cancellations and failed payments be handled?' },
  },
  {
    key: 'cart',
    label: 'Shopping cart',
    category: 'Features',
    weight: 3,
    effort: 3,
    present: /\b(?:cart|basket|wish ?list)\b/i,
    absent: 'skip',
    toggle: false,
    deliverable: true,
    confirmedDetail: 'Customers can collect products in a cart before checkout.',
    unclearDetail: '',
    missingDetail: '',
    question: '',
    priority: 'medium',
  },
  {
    key: 'admin',
    label: 'Admin panel',
    category: 'Features',
    weight: 3,
    effort: 6,
    present: /\b(?:admin(?:istrator)?s?|back ?office|cms|content management|manage (?:the |our |my )?(?:products?|content|orders?|users?|inventory))\b/i,
    absent: 'skip',
    toggle: true,
    deliverable: true,
    blurb: 'A back-office for the client’s team',
    confirmedDetail: 'The client’s team needs a back-office to manage content or products.',
    unclearDetail: '',
    missingDetail: 'Not requested in the original message.',
    question: 'What should the team be able to do in the admin panel, and how many people will use it?',
    priority: 'medium',
    extra: { title: 'Admin capabilities & access levels', question: 'Which admin tasks are essential at launch (products, orders, refunds, reports), and who gets which access?' },
  },
  {
    key: 'search',
    label: 'Search & filtering',
    category: 'Features',
    weight: 2,
    effort: 3,
    present: /\b(?:search|filters?|filtering|sort(?:ing)?|categor(?:y|ies)|catalogu?e)\b/i,
    absent: 'skip',
    toggle: true,
    deliverable: true,
    blurb: 'Find items by keyword, category or filter',
    confirmedDetail: 'Users need to find items by search, category or filters.',
    unclearDetail: '',
    missingDetail: 'Not requested in the original message.',
    question: 'What should people be able to search and filter by (name, category, price, tags)?',
    priority: 'low',
    extra: { title: 'Search behaviour', question: 'Is basic keyword search enough, or do you need typo tolerance and suggestions?' },
  },
  {
    key: 'notifications',
    label: 'Email / SMS notifications',
    category: 'Features',
    weight: 2,
    effort: 2,
    present: /\b(?:notifications?|e-?mail (?:alerts?|notifications?|updates?|confirmations?)|sms|whatsapp|push|newsletter|reminders?)\b/i,
    absent: 'skip',
    toggle: true,
    deliverable: true,
    blurb: 'Automatic messages to users',
    confirmedDetail: 'Automatic messages (email, SMS or push) are expected.',
    unclearDetail: '',
    missingDetail: 'Not requested in the original message.',
    question: 'Which events should trigger a message, and through which channels (email, SMS, WhatsApp, push)?',
    priority: 'low',
    extra: { title: 'Message templates & sender identity', question: 'Who writes the message templates, and which sender name or number should be used?' },
  },
  {
    key: 'analytics',
    label: 'Analytics & reporting',
    category: 'Features',
    weight: 2,
    effort: 4,
    present: /\b(?:analytics|reports?|reporting|insights|metrics|kpis?|statistics|charts?)\b/i,
    absent: 'skip',
    toggle: true,
    deliverable: true,
    blurb: 'Dashboards and exportable reports',
    confirmedDetail: 'Dashboards or reports are expected.',
    unclearDetail: '',
    missingDetail: 'Not requested in the original message.',
    question: 'Which numbers or reports do you need to see, and how often?',
    priority: 'low',
    extra: { title: 'Data sources & export formats', question: 'Where does the data come from, and do you need CSV or PDF exports?' },
  },
  {
    key: 'i18n',
    label: 'Multi-language support',
    category: 'Features',
    weight: 2,
    effort: 3,
    present: /\b(?:multi[- ]?language|multilingual|translations?|hindi|marathi|tamil|arabic|locali[sz]ation|languages?)\b/i,
    absent: 'skip',
    toggle: true,
    deliverable: true,
    blurb: 'Show the product in more than one language',
    confirmedDetail: 'More than one interface language is expected.',
    unclearDetail: '',
    missingDetail: 'Not requested in the original message.',
    question: 'Which languages are needed at launch, and who provides the translations?',
    priority: 'low',
    extra: { title: 'Translation ownership', question: 'Will translations be supplied by you, or should they be part of the scope?' },
  },
  {
    key: 'mobile',
    label: 'Mobile app',
    category: 'Features',
    weight: 3,
    effort: 10,
    present: /\b(?:mobile apps?|(?:an?|the) (?:native )?app|android|ios|iphone|react native|flutter|pwa|mobile[- ]friendly|responsive)\b/i,
    confirm: /\b(?:android|ios|iphone|react native|flutter|pwa|responsive|mobile[- ]friendly)\b/i,
    absent: 'skip',
    toggle: false,
    deliverable: true,
    confirmedDetail: 'The target mobile platform or approach is named.',
    unclearDetail: 'A mobile app is mentioned, but the platforms (Android, iOS, responsive web) are not specified.',
    missingDetail: '',
    question: 'Which platforms are in scope: Android, iOS, or a responsive website only?',
    priority: 'medium',
  },
  {
    key: 'shipping',
    label: 'Shipping & delivery rules',
    category: 'Features',
    weight: 2,
    effort: 3,
    present: /\b(?:shipping|delivery|courier|logistics|shiprocket|delhivery|dispatch)\b/i,
    confirm: /\b(?:shiprocket|delhivery|bluedart|dtdc|flat[- ]rate|free shipping|courier partner|pin ?codes?|table rate)\b/i,
    absent: 'missing',
    onlyIf: ['storefront'],
    toggle: false,
    deliverable: true,
    confirmedDetail: 'Shipping partner or rate rules are specified.',
    unclearDetail: 'Shipping is mentioned, but the courier, rates and regions are not defined.',
    missingDetail: 'An online store needs shipping rules, but none were described.',
    question: 'How should shipping work: which courier or aggregator, what rates, and which regions do you serve?',
    priority: 'medium',
  },
  {
    key: 'tax',
    label: 'Tax & invoicing (GST)',
    category: 'Commercials',
    weight: 2,
    effort: 0,
    present: /\b(?:gst|tax(?:es)?|invoice|invoicing|vat)\b/i,
    absent: 'missing',
    onlyIf: ['storefront'],
    toggle: false,
    deliverable: false,
    confirmedDetail: 'Tax or invoicing needs are mentioned.',
    unclearDetail: '',
    missingDetail: 'Selling online usually needs GST-aware pricing and invoices; none were described.',
    question: 'Do you need GST-compliant invoices, and do tax rates differ by product or state?',
    priority: 'medium',
  },
  /* ── Commercials & delivery checklist ── */
  {
    key: 'budget',
    label: 'Budget',
    category: 'Commercials',
    weight: 4,
    effort: 0,
    present: /\bbudget\b|(?:₹|\brs\.?|\binr\b|\busd\b|\$)\s*\d|\b\d[\d,.]*\s*(?:k|lakhs?|lacs?|crores?|inr|rupees|usd)\b/i,
    confirm: /(?:₹|\brs\.?|\binr\b|\busd\b|\$)\s*\d|\b\d[\d,.]*\s*(?:k|lakhs?|lacs?|crores?|inr|rupees|usd)\b/i,
    absent: 'missing',
    toggle: false,
    deliverable: false,
    confirmedDetail: 'A concrete budget figure is given.',
    unclearDetail: 'A budget is mentioned, but no amount or range is stated.',
    missingDetail: 'No budget or price expectation was provided.',
    question: 'What is your budget range in ₹, and is it fixed or flexible?',
    priority: 'high',
  },
  {
    key: 'deadline',
    label: 'Timeline & deadline',
    category: 'Commercials',
    weight: 4,
    effort: 0,
    present: /\b(?:asap|as soon as possible|urgent(?:ly)?|quick(?:ly)?|immediately|soon|deadline|launch(?:ing)?|timeline|diwali|eid|christmas|new year|festival|season)\b/i,
    confirm: DEADLINE_CONFIRM,
    absent: 'missing',
    toggle: false,
    deliverable: false,
    confirmedDetail: 'A date or duration is given.',
    unclearDetail: 'Urgency is mentioned, but there is no concrete date or duration.',
    missingDetail: 'No deadline or timeline was provided.',
    question: 'What is the exact date you need this live, and what happens if it slips?',
    priority: 'high',
  },
  {
    key: 'stack',
    label: 'Tech stack, hosting & domain',
    category: 'Technical',
    weight: 3,
    effort: 0,
    present: /\b(?:react|vue|angular|next\.?js|node(?:\.?js)?|express|django|flask|fastapi|laravel|php|wordpress|shopify|woocommerce|webflow|wix|squarespace|flutter|python|java|supabase|firebase|mern|tailwind|aws|gcp|azure|vercel|netlify|digitalocean|hosting|hosted|domain|cpanel)\b/i,
    absent: 'missing',
    toggle: false,
    deliverable: false,
    confirmedDetail: 'A platform, stack or hosting preference is stated.',
    unclearDetail: '',
    missingDetail: 'No platform, stack, hosting or domain details were given.',
    question: 'Do you have a preferred platform or stack, and who owns hosting and the domain?',
    priority: 'medium',
  },
  {
    key: 'design',
    label: 'Design assets & branding',
    category: 'Design',
    weight: 2,
    effort: 0,
    present: /\b(?:figma|mock-?ups?|wire-?frames?|branding|brand (?:guidelines|assets|kit|identity|colou?rs?)|logo|style ?guide|colou?rs?|palette|fonts?)\b/i,
    absent: 'missing',
    toggle: false,
    deliverable: false,
    confirmedDetail: 'Design assets or branding direction is mentioned.',
    unclearDetail: '',
    missingDetail: 'It is not stated whether designs, a logo or brand colours already exist.',
    question: 'Do you already have a logo, brand colours or designs, or is design part of the scope?',
    priority: 'medium',
  },
  {
    key: 'content',
    label: 'Content & product data',
    category: 'Content',
    weight: 2,
    effort: 0,
    present: /\b(?:content|copy ?writing|photos?|images?|product (?:data|details|catalogue)|descriptions?|spreadsheet|csv)\b/i,
    confirm: /\b(?:(?:we|i)(?:'ll| will| can)? (?:provide|supply|share|send)|(?:content|photos?|images?|data|copy|descriptions?) (?:is|are) (?:ready|provided)|provided by us|ready content)\b/i,
    absent: 'missing',
    toggle: false,
    deliverable: false,
    confirmedDetail: 'The client will supply content and product data.',
    unclearDetail: 'Content is mentioned, but it is not clear who provides it.',
    missingDetail: 'It is not stated who writes the copy or provides photos and product data.',
    question: 'Who provides the copy, photos and product data, and in what format?',
    priority: 'medium',
  },
  {
    key: 'acceptance',
    label: 'Acceptance criteria & sign-off',
    category: 'Delivery',
    weight: 3,
    effort: 0,
    present: /\b(?:acceptance|success (?:criteria|metrics?)|definition of done|sign[- ]?off|milestones?|approval|approve|phases?|revision rounds?|revisions?)\b/i,
    absent: 'missing',
    toggle: false,
    deliverable: false,
    confirmedDetail: 'Approval steps, revisions or milestones are described.',
    unclearDetail: '',
    missingDetail: 'There is no definition of “done”, so the scope can drift without anyone noticing.',
    question: 'How will you judge each deliverable as done, how many revision rounds are included, and who signs off?',
    priority: 'high',
  },
  {
    key: 'support',
    label: 'Post-launch support',
    category: 'Delivery',
    weight: 1,
    effort: 0,
    present: /\b(?:post[- ]launch|maintenance|warranty|hand-?over|training|amc|bug ?fix(?:es)?|(?:ongoing|technical|customer|after[- ]sales) support)\b/i,
    absent: 'missing',
    toggle: false,
    deliverable: false,
    confirmedDetail: 'Support or handover after launch is covered.',
    unclearDetail: '',
    missingDetail: 'No bug-fix window, maintenance or handover is described.',
    question: 'What support do you expect after launch (bug-fix window, maintenance, handover training)?',
    priority: 'low',
  },
];

const CATALOG_BY_KEY = new Map(CATALOG.map((r) => [r.key, r]));

interface VagueDef {
  key: string;
  label: string;
  category: string;
  weight: number;
  priority: Priority;
  match: RegExp;
  resolve: RegExp;
  detail: string;
  question: string;
  dedupe: boolean;
}

const VAGUE: VagueDef[] = [
  {
    key: 'vague:style',
    label: 'Subjective design language',
    category: 'Design',
    weight: 1.5,
    priority: 'medium',
    match: /\b(?:modern|sleek|clean|minimal(?:ist)?|beautiful|attractive|nice[- ]looking|professional[- ]looking|premium|stylish|slick|eye[- ]catching|good[- ]looking|polished|cute|trustworthy)\b/i,
    resolve: /(?:\b(?:figma|mock-?ups?|wire-?frames?|style ?guide|brand|colou?rs?|palette|fonts?|dark mode|screenshots?|references?|inspiration)\b|https?:\/\/)/i,
    detail: 'Style words mean different things to different people. Without references the design may be redone several times.',
    question: 'Can you share two or three reference designs you like, and say what you like about each?',
    dedupe: false,
  },
  {
    key: 'vague:reference',
    label: 'Reference to an existing product',
    category: 'Scope',
    weight: 1.5,
    priority: 'high',
    match: /\b(?:something like|similar to|just like|same as|inspired by|clone of|like (?:nike|amazon|airbnb|uber|apple|zomato|swiggy|flipkart|myntra|shopify|netflix|instagram|facebook|whatsapp|notion|slack|zepto|blinkit)(?:'s)?)\b/i,
    resolve: /\b(?:pages?|homepage|product page|checkout|flows?|features?|only|just the|exclude|without|except)\b/i,
    detail: '“Like X” can imply hundreds of features. Which parts to replicate is not stated.',
    question: 'Which specific pages or features of that reference do you want, and which should we leave out?',
    dedupe: false,
  },
  {
    key: 'vague:quality',
    label: 'Unmeasured quality targets',
    category: 'Technical',
    weight: 1.5,
    priority: 'medium',
    match: /\b(?:fast|speedy|snappy|lightning[- ]fast|high[- ]performance|performant|scalable|robust|secure|reliable|user[- ]friendly|easy to use|intuitive|seamless|smooth)\b/i,
    resolve: /\b(?:\d+(?:\.\d+)?\s?(?:s|sec|secs|seconds|ms)|\d[\d,]*\s*(?:users|concurrent|visitors|requests|orders)|lighthouse|core web vitals|wcag|accessib\w+)\b/i,
    detail: 'Words like “fast” or “user friendly” cannot be tested, so they cannot be accepted or rejected.',
    question: 'What measurable targets matter (for example page loads under 2 seconds, 5,000 concurrent visitors, WCAG AA)?',
    dedupe: false,
  },
  {
    key: 'vague:quantity',
    label: 'Open-ended wording',
    category: 'Scope',
    weight: 1.5,
    priority: 'medium',
    match: /\b(?:some kind of|some sort of|a few|several|many|lots of|various|etc\.?|and so on|stuff|things|whatever|kind of|sort of|kinda|standard|usual|basic)\b/i,
    resolve: /(?:\d+|\n\s*[-*•]|:\s*[\w ]+,\s*[\w ]+)/,
    detail: 'The wording leaves the amount or contents open to interpretation.',
    question: 'Could you list exactly what is included here, so nothing is left to interpretation?',
    dedupe: true,
  },
  {
    key: 'vague:tentative',
    label: 'Tentative requirement',
    category: 'Scope',
    weight: 1,
    priority: 'medium',
    match: /\b(?:maybe|perhaps|possibly|might|not sure|tbd|to be decided|later|down the line|eventually|in the future)\b/i,
    resolve: /\b(?:yes|confirmed|definitely|include(?:d)?|exclude(?:d)?|not (?:needed|required|now)|out of scope|phase\s*(?:2|two)|in scope|skip|must have|nice to have)\b/i,
    detail: 'The request is hedged, so it is unclear whether it belongs to this project.',
    question: 'Is this in scope for the first release, a later phase, or out of scope?',
    dedupe: true,
  },
];

const VAGUE_BY_KEY = new Map(VAGUE.map((v) => [v.key, v]));

/* ───────── helpers ───────── */

interface Hit {
  start: number;
  end: number;
}

function firstMatch(re: RegExp, text: string): Hit | null {
  const m = re.exec(text);
  return m ? { start: m.index, end: m.index + m[0].length } : null;
}

function allMatches(re: RegExp, text: string): Hit[] {
  const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`);
  const out: Hit[] = [];
  let m: RegExpExecArray | null;
  while ((m = g.exec(text)) !== null) {
    if (m[0].length === 0) {
      g.lastIndex++;
      continue;
    }
    out.push({ start: m.index, end: m.index + m[0].length });
  }
  return out;
}

/** Expands a match to the clause that contains it (bounded by sentence punctuation or line breaks). */
function expandClause(text: string, start: number, end: number): Hit {
  const isBoundary = (i: number): boolean => {
    const c = text[i];
    if (c === '\n') return true;
    if ('.!?;,'.includes(c)) {
      const next = text[i + 1];
      return next === undefined || /\s/.test(next);
    }
    return false;
  };
  let s = start;
  while (s > 0 && !isBoundary(s - 1)) s--;
  let e = end;
  while (e < text.length && !isBoundary(e)) e++;
  while (s < e && /\s/.test(text[s])) s++;
  while (e > s && /\s/.test(text[e - 1])) e--;
  if (e - s > 140) {
    s = Math.max(s, start - 50);
    e = Math.min(e, end + 50);
    while (s > 0 && s < start && !/\s/.test(text[s - 1])) s++;
    while (e < text.length && e > end && !/\s/.test(text[e])) e--;
  }
  return { start: s, end: e };
}

function overlaps(a: SourceSpan, b: SourceSpan): boolean {
  return a.doc === b.doc && a.start < b.end && b.start < a.end;
}

function spanFor(text: string, hit: Hit | null, doc: number): { span: SourceSpan | null; quote: string | null } {
  if (!hit) return { span: null, quote: null };
  const c = expandClause(text, hit.start, hit.end);
  return { span: { doc, start: c.start, end: c.end }, quote: text.slice(c.start, c.end) };
}

function makeItem(r: Requirement, status: ItemStatus, text: string, hit: Hit | null, doc: number): BriefItem {
  const { span, quote } = spanFor(text, hit, doc);
  return {
    id: uid('it'),
    key: r.key,
    status,
    category: r.category,
    title: r.label,
    detail: status === 'confirmed' ? r.confirmedDetail : status === 'unclear' ? r.unclearDetail : r.missingDetail,
    quote,
    span,
    question: status === 'confirmed' ? null : r.question,
    priority: r.priority,
    weight: r.weight,
    effort: status === 'missing' ? 0 : r.effort,
    feature_key: r.toggle ? r.key : null,
    from_reply: doc > 0,
  };
}

/* ───────── analysis ───────── */

export function analyzeText(text: string, doc = 0): BriefItem[] {
  const items: BriefItem[] = [];
  const presentKeys = new Set<string>();
  for (const r of CATALOG) {
    if (r.present.test(text) || (r.confirm?.test(text) ?? false)) presentKeys.add(r.key);
  }

  for (const r of CATALOG) {
    const presentHit = firstMatch(r.present, text);
    const confirmHit = r.confirm ? firstMatch(r.confirm, text) : null;
    if (!presentHit && !confirmHit) {
      const allowed = !r.onlyIf || r.onlyIf.every((k) => presentKeys.has(k));
      if (r.absent === 'missing' && allowed) items.push(makeItem(r, 'missing', text, null, doc));
      continue;
    }
    if (r.confirm) {
      items.push(
        confirmHit
          ? makeItem(r, 'confirmed', text, confirmHit, doc)
          : makeItem(r, 'unclear', text, presentHit, doc),
      );
    } else {
      items.push(makeItem(r, 'confirmed', text, presentHit, doc));
    }
  }

  for (const v of VAGUE) {
    const hits = allMatches(v.match, text);
    let chosen: { hit: Hit; span: SourceSpan; quote: string } | null = null;
    for (const hit of hits) {
      const { span, quote } = spanFor(text, hit, doc);
      if (!span || !quote) continue;
      if (v.dedupe && items.some((i) => i.span && overlaps(i.span, span))) continue;
      chosen = { hit, span, quote };
      break;
    }
    if (!chosen) continue;
    items.push({
      id: uid('it'),
      key: v.key,
      status: 'unclear',
      category: v.category,
      title: v.label,
      detail: v.detail,
      quote: chosen.quote,
      span: chosen.span,
      question: v.question,
      priority: v.priority,
      weight: v.weight,
      effort: 0,
      feature_key: null,
      from_reply: doc > 0,
    });
  }
  return items;
}

/* ───────── scoring ───────── */

const STATUS_FACTOR: Record<ItemStatus, number> = { confirmed: 1, unclear: 0.4, missing: 0 };

export function readiness(items: Pick<BriefItem, 'status' | 'weight'>[]): number {
  const total = items.reduce((sum, i) => sum + i.weight, 0);
  if (total === 0) return 0;
  const got = items.reduce((sum, i) => sum + i.weight * STATUS_FACTOR[i.status], 0);
  return Math.round((got / total) * 100);
}

export function readinessLabel(score: number): { label: string; tone: 'bad' | 'warn' | 'ok' } {
  if (score < 40) return { label: 'Not ready to quote', tone: 'bad' };
  if (score < 70) return { label: 'Needs clarification', tone: 'warn' };
  if (score < 90) return { label: 'Almost ready', tone: 'ok' };
  return { label: 'Ready to build', tone: 'ok' };
}

export function countItems(items: Array<Pick<BriefItem, 'status'> & { ui_status?: string }>): ItemCounts {
  let confirmed = 0;
  let unclear = 0;
  let missing = 0;
  for (const i of items) {
    const raw = String(i.status ?? '').toLowerCase();
    const ui = String(i.ui_status ?? '').toLowerCase();
    if (raw === 'confirmed' || raw === 'change_request' || ui === 'confirmed') confirmed += 1;
    else if (raw === 'missing' || ui === 'missing') missing += 1;
    else unclear += 1;
  }
  return { confirmed, unclear, missing };
}

/* ───────── what-if scenarios ───────── */

export interface ToggleFeature {
  key: string;
  label: string;
  blurb: string;
  effort: number;
}

export const TOGGLE_FEATURES: ToggleFeature[] = CATALOG.filter((r) => r.toggle).map((r) => ({
  key: r.key,
  label: r.label,
  blurb: r.blurb ?? '',
  effort: r.effort,
}));

const BASE_EFFORT_DAYS = 3;

export function detectedFeatureKeys(brief: Brief): Set<string> {
  return new Set(brief.items.filter((i) => i.feature_key && i.status !== 'missing').map((i) => i.feature_key as string));
}

export function defaultScenario(brief: Brief): Record<string, boolean> {
  const detected = detectedFeatureKeys(brief);
  return Object.fromEntries(TOGGLE_FEATURES.map((f) => [f.key, detected.has(f.key)]));
}

export interface Scenario {
  score: number;
  baselineScore: number;
  effortDays: number;
  baselineEffortDays: number;
  items: BriefItem[];
  addedQuestions: number;
  changed: boolean;
}

function effortOf(items: BriefItem[]): number {
  return BASE_EFFORT_DAYS + items.reduce((sum, i) => sum + (i.status === 'missing' ? 0 : i.effort), 0);
}

export function computeScenario(brief: Brief, enabled: Record<string, boolean>): Scenario {
  const detected = detectedFeatureKeys(brief);
  const kept = brief.items.filter((i) => !(i.feature_key && enabled[i.feature_key] === false));
  const added: BriefItem[] = [];
  let addedEffort = 0;
  for (const f of TOGGLE_FEATURES) {
    if (!enabled[f.key] || detected.has(f.key)) continue;
    const r = CATALOG_BY_KEY.get(f.key);
    if (!r) continue;
    addedEffort += r.effort;
    const mk = (title: string, question: string): BriefItem => ({
      id: `hyp_${f.key}_${title}`,
      key: `hyp:${f.key}`,
      status: 'missing',
      category: r.category,
      title,
      detail: 'Added by the what-if scenario. Not part of the verified brief.',
      quote: null,
      span: null,
      question,
      priority: r.priority,
      weight: r.weight / 2,
      effort: 0,
      feature_key: f.key,
      from_reply: false,
    });
    added.push(mk(`${r.label}: scope`, r.question));
    if (r.extra) added.push(mk(r.extra.title, r.extra.question));
  }
  const all = [...kept, ...added];
  const calculatedBaseline = readiness(brief.items);
  const baselineScore = Number.isFinite(brief.readiness_score) ? brief.readiness_score : calculatedBaseline;
  const baselineEffortDays = effortOf(brief.items);
  return {
    score: Math.max(0, Math.min(100, readiness(all) + baselineScore - calculatedBaseline)),
    baselineScore,
    effortDays: effortOf(kept) + addedEffort,
    baselineEffortDays,
    items: all,
    addedQuestions: added.length,
    changed: TOGGLE_FEATURES.some((f) => Boolean(enabled[f.key]) !== detected.has(f.key)),
  };
}

/* ───────── questions ───────── */

const PRIORITY_ORDER: Record<Priority, number> = { high: 0, medium: 1, low: 2 };

export function buildQuestions(items: BriefItem[], brief?: Pick<Brief, 'questions' | 'clarification_questions'> | null): ClarificationQuestion[] {
  const perItem = items
    .filter((i) => i.status !== 'confirmed' && i.question)
    .sort(
      (a, b) =>
        PRIORITY_ORDER[a.priority] - PRIORITY_ORDER[b.priority] ||
        (a.status === 'missing' ? 0 : 1) - (b.status === 'missing' ? 0 : 1) ||
        b.weight - a.weight,
    )
    .map((i) => ({ id: `q_${i.id}`, item_id: i.id, text: i.key === 'auth' ? 'Should customers be able to check out as guests, or must they create an account?' : i.question as string, priority: i.priority, status: i.status }));
  if (perItem.length > 0) return perItem;

  const byId = new Map(items.map((i) => [i.id, i]));
  const structured = brief?.clarification_questions ?? [];
  if (structured.length > 0) {
    return structured
      .filter((q) => q.question?.trim())
      .map((q, idx) => {
        const rel = q.related_item_id ? byId.get(q.related_item_id) : undefined;
        const impact = q.impact_score ?? 0;
        const priority: Priority = impact >= 7 ? 'high' : impact >= 4 ? 'medium' : 'low';
        return {
          id: `cq_${q.related_item_id ?? idx}`,
          item_id: q.related_item_id ?? `item_${idx}`,
          text: q.question.trim(),
          priority: rel?.priority ?? priority,
          status: rel?.status && rel.status !== 'confirmed' ? rel.status : 'unclear',
        };
      });
  }

  return (brief?.questions ?? [])
    .filter((q) => typeof q === 'string' && q.trim().length > 0)
    .map((text, idx) => ({
      id: `q_${idx}`,
      item_id: `q_${idx}`,
      text: text.trim(),
      priority: idx < 3 ? 'high' : 'medium',
      status: 'unclear' as const,
    }));
}

export function questionsToMessage(title: string, questions: ClarificationQuestion[]): string {
  const lines = questions.map((q, i) => `${i + 1}. ${q.text}`).join('\n');
  return `Hi! Before we start on "${title}", could you help me with a few quick questions?\n\n${lines}\n\nThanks. Once I have these I can send you a clear scope and quote.`;
}

/* ───────── deliverables ───────── */

const QA_ID = 'qa-handover';

export function syncDeliverables(items: BriefItem[], current: Deliverable[]): Deliverable[] {
  const out = current.filter((d) => d.source_item_id !== QA_ID && d.source_item_id !== 'core');
  const qa: Deliverable = current.find((d) => d.source_item_id === QA_ID) ?? {
    id: uid('dl'),
    title: 'Testing, QA & handover',
    done: false,
    source_item_id: QA_ID,
    is_change_request: false,
  };
  for (const it of items) {
    const r = CATALOG_BY_KEY.get(it.key);
    if (!r?.deliverable || it.status === 'missing') continue;
    if (out.some((d) => d.source_item_id === it.id)) continue;
    out.push({ id: uid('dl'), title: r.label, done: false, source_item_id: it.id, is_change_request: false });
  }
  if (out.length === 0) {
    out.push({ id: uid('dl'), title: 'Core build (scope to be confirmed)', done: false, source_item_id: 'core', is_change_request: false });
  }
  return [...out, qa];
}

/* ───────── brief construction ───────── */

export function deriveTitle(text: string, items: BriefItem[]): string {
  const has = (k: string) => items.some((i) => i.key === k);
  let type = 'Project';
  if (has('storefront')) type = 'E-commerce Website';
  else if (/\bmobile app|android|ios\b/i.test(text) && !/\bwebsite\b/i.test(text)) type = 'Mobile App';
  else if (/\blanding page\b/i.test(text)) type = 'Landing Page';
  else if (/\bdashboard\b/i.test(text)) type = 'Dashboard';
  else if (/\b(?:booking|appointment)\b/i.test(text)) type = 'Booking Website';
  else if (/\bweb ?app\b/i.test(text)) type = 'Web App';
  else if (/\b(?:website|site)\b/i.test(text)) type = 'Website';

  const called = /\b(?:called|named)\s+([A-Z][A-Za-z0-9&'-]*(?:\s+[A-Z][A-Za-z0-9&'-]*){0,2})/.exec(text);
  const suffixed = /\bfor\s+([A-Z][A-Za-z0-9&'-]+\s+(?:Co\b\.?|Inc\b\.?|Ltd\b\.?|LLP|Pvt\b\.?|Labs|Studio|Foods|Clinic))/.exec(text);
  const runs = /\b[Ww]e (?:run|own|operate)\s+([A-Z][\w&'-]*(?:\s[A-Z][\w&'-]*)?)/.exec(text);
  const company = (suffixed?.[1] ?? called?.[1] ?? runs?.[1] ?? '').replace(/[,;:]+$/, '').trim();

  if (type === 'Project' && !company) {
    const words = text.trim().split(/\s+/).slice(0, 6).join(' ');
    return words.length > 0 ? `${words.charAt(0).toUpperCase()}${words.slice(1)}…` : 'Untitled project';
  }
  return company ? `${type} for ${company}` : type;
}

export function deriveStatus(brief: Pick<Brief, 'status' | 'readiness_score' | 'replies'>): BriefStatus {
  if (brief.status === 'published' || brief.status === 'completed') return brief.status;
  if (brief.readiness_score >= 85) return 'verified';
  return brief.replies.length > 0 ? 'clarifying' : 'analysed';
}

export function createBriefFromText(text: string, ownerId: string, createdAt = new Date().toISOString()): Brief {
  const items = analyzeText(text, 0);
  const brief: Brief = {
    id: uid('brf'),
    owner_id: ownerId,
    title: deriveTitle(text, items),
    original_text: text,
    replies: [],
    items,
    deliverables: syncDeliverables(items, []),
    change_requests: [],
    readiness_score: readiness(items),
    status: 'analysed',
    ticket_id: null,
    created_at: createdAt,
    updated_at: createdAt,
  };
  return { ...brief, status: deriveStatus(brief) };
}

/* ───────── client reply loop ───────── */

export interface ReplyResult {
  brief: Brief;
  resolved: number;
  added: number;
}

export function applyReply(brief: Brief, text: string): ReplyResult {
  const doc = brief.replies.length + 1;
  const reply: ClientReply = { id: uid('rp'), text, created_at: new Date().toISOString() };
  const candidates = analyzeText(text, doc);
  let resolved = 0;
  let added = 0;

  const items = brief.items.map((item) => {
    if (item.status === 'confirmed') return item;
    if (item.key.startsWith('vague:')) {
      const v = VAGUE_BY_KEY.get(item.key);
      const hit = v ? firstMatch(v.resolve, text) : null;
      if (!v || !hit) return item;
      const { span, quote } = spanFor(text, hit, doc);
      resolved++;
      return { ...item, status: 'confirmed' as const, detail: 'Clarified in the client’s reply.', quote, span, question: null, from_reply: true };
    }
    const cand = candidates.find((c) => c.key === item.key && c.status === 'confirmed');
    if (!cand) return item;
    resolved++;
    return { ...item, status: 'confirmed' as const, detail: cand.detail, quote: cand.quote, span: cand.span, question: null, effort: cand.effort, from_reply: true };
  });

  const known = new Set(items.map((i) => i.key));
  for (const cand of candidates) {
    if (cand.status === 'missing' || cand.key.startsWith('vague:') || known.has(cand.key)) continue;
    items.push(cand);
    added++;
  }

  const next: Brief = {
    ...brief,
    items,
    replies: [...brief.replies, reply],
    readiness_score: readiness(items),
    deliverables: syncDeliverables(items, brief.deliverables),
    updated_at: new Date().toISOString(),
  };
  return { brief: { ...next, status: deriveStatus(next) }, resolved, added };
}

/* ───────── scope drift (fallback for the backend's Scope Guard) ───────── */

export interface ScopeDrift {
  change_type: 'addition' | 'modification';
  quote: string;
  explanation: string;
  change_title: string;
}

const DRIFT_TRIGGER =
  /\b(?:(?:can|could|would) (?:you|we) (?:please )?(?:also )?(?:add|build|include|make|create|integrate|support|implement)|also (?:add|need|want|include|build|integrate)|one more (?:thing|feature)|we (?:also )?(?:need|want)|please add|what about (?:adding|having)|let'?s add|how about (?:adding|a|an)|add (?:a|an|one more))\b/i;
const DRIFT_CHANGE = /\b(?:instead of|change (?:the|it|this) to|switch (?:it |this )?to|replace|rather than|swap)\b/i;
const DRIFT_NOUN =
  /\b(?:feature|page|section|module|integration|report|dashboard|screen|tab|button|filter|export|api|plugin|automation|reservation|booking|chat|wallet|coupon|review|rating|blog|video|map|calendar|notification|payment|invoice|subscription|loyalty|referral|language|app|login|gallery|forum|tracking)s?\b/i;

export function detectScopeDrift(message: string, brief: Brief): ScopeDrift | null {
  const trigger = DRIFT_TRIGGER.exec(message);
  const change = DRIFT_CHANGE.test(message);
  if (!trigger && !change) return null;
  const quote = message.trim().slice(0, 220);

  for (const r of CATALOG) {
    if (!r.deliverable || !r.present.test(message)) continue;
    const inBrief = brief.items.some((i) => i.key === r.key && i.status !== 'missing');
    if (!inBrief && trigger) {
      return {
        change_type: 'addition',
        quote,
        change_title: `Add ${r.label.toLowerCase()}`,
        explanation: `The verified brief has no deliverable for “${r.label}”. Building it would go beyond the agreed scope.`,
      };
    }
    if (inBrief && change) {
      return {
        change_type: 'modification',
        quote,
        change_title: `Change: ${r.label.toLowerCase()}`,
        explanation: `The brief confirmed “${r.label}” as written. This message changes how it should work.`,
      };
    }
  }

  if (trigger && DRIFT_NOUN.test(message)) {
    const rest = message
      .slice(trigger.index + trigger[0].length)
      .replace(/^[\s,:-]+/, '')
      .split(/[.?!,\n]/)[0]
      .trim()
      .slice(0, 60);
    if (rest.length < 3) return null;
    return {
      change_type: 'addition',
      quote,
      change_title: `Add ${rest}`,
      explanation: `“${rest}” is not covered by any deliverable in the verified brief. Adding it would extend the agreed scope.`,
    };
  }
  return null;
}

/* ───────── exports ───────── */

export function briefToMarkdown(brief: Brief): string {
  const counts = countItems(brief.items);
  const section = (title: string, status: ItemStatus): string => {
    const rows = brief.items.filter((i) => i.status === status);
    if (rows.length === 0) return '';
    const body = rows
      .map((i) => `- **${i.title}**: ${i.detail}${i.quote ? ` _“${i.quote}”_` : ''}${i.from_reply ? ' (from client reply)' : ''}`)
      .join('\n');
    return `## ${title} (${rows.length})\n${body}\n\n`;
  };
  const questions = buildQuestions(brief.items);
  const lines: string[] = [];
  lines.push(`# ${brief.title}`);
  lines.push('');
  lines.push(
    `> Clarification readiness: **${brief.readiness_score}%** · ${counts.confirmed} confirmed, ${counts.unclear} unclear, ${counts.missing} missing`,
  );
  lines.push('');
  lines.push('## Original client message (verbatim)');
  lines.push(brief.original_text.split('\n').map((l) => `> ${l}`).join('\n'));
  lines.push('');
  for (const r of brief.replies) {
    lines.push(`### Client reply (${new Date(r.created_at).toLocaleDateString('en-IN')})`);
    lines.push(r.text.split('\n').map((l) => `> ${l}`).join('\n'));
    lines.push('');
  }
  let md = `${lines.join('\n')}\n`;
  md += section('Confirmed', 'confirmed');
  md += section('Unclear', 'unclear');
  md += section('Missing', 'missing');
  if (questions.length > 0) {
    md += `## Open clarification questions\n${questions.map((q, i) => `${i + 1}. [${q.priority}] ${q.text}`).join('\n')}\n\n`;
  }
  md += `## Deliverables\n${brief.deliverables.map((d) => `- [${d.done ? 'x' : ' '}] ${d.title}${d.is_change_request ? ' _(change request)_' : ''}`).join('\n')}\n`;
  if (brief.change_requests.length > 0) {
    md += `\n## Change requests\n${brief.change_requests.map((c) => `- ${c.title}: _“${c.quote}”_`).join('\n')}\n`;
  }
  return md;
}

export function briefToJson(brief: Brief): string {
  return JSON.stringify(
    {
      ...brief,
      counts: countItems(brief.items),
      questions: buildQuestions(brief.items),
      exported_at: new Date().toISOString(),
    },
    null,
    2,
  );
}

/* ───────── ticket defaults (skills, budget) ───────── */

export const SKILL_OPTIONS = [
  'React', 'TypeScript', 'Node.js', 'Next.js', 'Python', 'FastAPI', 'Django', 'PostgreSQL', 'Supabase', 'Firebase',
  'Flutter', 'React Native', 'Shopify', 'WooCommerce', 'WordPress', 'Webflow', 'Figma', 'UI/UX', 'Tailwind CSS',
  'Razorpay', 'Stripe', 'AWS', 'DevOps', 'SEO', 'Content Writing', 'Data Visualization', 'E-commerce',
];

const SKILL_HINTS: Array<[RegExp, string]> = [
  [/\breact native\b/i, 'React Native'],
  [/\breact\b/i, 'React'],
  [/\btypescript\b/i, 'TypeScript'],
  [/\bnext\.?js\b/i, 'Next.js'],
  [/\bnode(?:\.?js)?\b/i, 'Node.js'],
  [/\bpython\b/i, 'Python'],
  [/\bfastapi\b/i, 'FastAPI'],
  [/\bdjango\b/i, 'Django'],
  [/\bsupabase\b/i, 'Supabase'],
  [/\bfirebase\b/i, 'Firebase'],
  [/\bflutter\b/i, 'Flutter'],
  [/\bshopify\b/i, 'Shopify'],
  [/\bwoocommerce\b/i, 'WooCommerce'],
  [/\bwordpress\b/i, 'WordPress'],
  [/\bwebflow\b/i, 'Webflow'],
  [/\bfigma\b/i, 'Figma'],
  [/\brazorpay\b/i, 'Razorpay'],
  [/\bstripe\b/i, 'Stripe'],
  [/\bseo\b/i, 'SEO'],
  [/\baws\b/i, 'AWS'],
];

function parseRupees(text: string): number[] {
  const re = /(?:₹|\brs\.?\s*|\binr\s*)(\d[\d,]*(?:\.\d+)?)\s*(k|lakhs?|lacs?)?/gi;
  const out: number[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    let v = parseFloat(m[1].replace(/,/g, ''));
    const unit = (m[2] ?? '').toLowerCase();
    if (unit === 'k') v *= 1000;
    else if (unit.startsWith('lakh') || unit.startsWith('lac')) v *= 100000;
    if (Number.isFinite(v) && v > 0) out.push(v);
  }
  return out;
}

export function suggestTicketDefaults(brief: Brief): { skills: string[]; budget_min: number; budget_max: number } {
  const text = [brief.original_text, ...brief.replies.map((r) => r.text)].join('\n');
  const skills = new Set<string>();
  for (const [re, skill] of SKILL_HINTS) if (re.test(text)) skills.add(skill);
  const keys = new Set(brief.items.filter((i) => i.status !== 'missing').map((i) => i.key));
  if (keys.has('storefront')) skills.add('E-commerce');
  if (keys.has('payments') && !skills.has('Stripe')) skills.add('Razorpay');
  if (keys.has('analytics')) skills.add('Data Visualization');
  if (/\b(?:landing page|website|web app|dashboard|storefront)\b/i.test(text) || keys.has('storefront')) skills.add('UI/UX');
  if (skills.size === 0) skills.add('React');

  const amounts = parseRupees(text).slice(0, 2).sort((a, b) => a - b);
  let budget_min = 0;
  let budget_max = 0;
  if (amounts.length === 2) {
    [budget_min, budget_max] = amounts;
  } else if (amounts.length === 1) {
    budget_min = amounts[0];
    budget_max = amounts[0];
  }
  return { skills: Array.from(skills).slice(0, 6), budget_min, budget_max };
}
