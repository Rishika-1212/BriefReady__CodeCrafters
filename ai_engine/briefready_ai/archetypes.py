"""Deterministic domain checklists per project archetype.

Each :class:`ChecklistItem` is a thing a freelancer *must* know before quoting. The firewall
uses :func:`is_addressed` to test the raw client text against the item's regex patterns (and,
for budget / deadline, against the preprocessor's MONEY / DATE entities). If the client never
touched the topic, the item is injected as a ``missing`` requirement - regardless of what the
LLM did or did not notice. That is what guarantees e.g. "payment gateway" and "inventory" are
never silently skipped for a shop, or "page count" and "content ownership" for a website.

``guess_archetype`` is a keyword-scoring fallback used when Gemini is unavailable.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from functools import lru_cache
from typing import Optional

from .schemas import Importance, PreprocessedText, ProjectArchetype, RequirementCategory

C = RequirementCategory
I = Importance


@dataclass(frozen=True)
class ChecklistItem:
    key: str
    label: str
    description: str
    category: RequirementCategory
    importance: Importance
    question: str
    impact_cost: int  # 0-3
    impact_timeline: int  # 0-3
    impact_scope: int  # 0-3
    patterns: tuple[str, ...] = ()
    entity_labels: tuple[str, ...] = ()  # addressed if the preprocessor found one of these

    @property
    def impact_score(self) -> int:
        return self.impact_cost + self.impact_timeline + self.impact_scope


def _ci(key, label, description, category, importance, question, cost, timeline, scope, patterns=(), entities=()):
    return ChecklistItem(key, label, description, category, importance, question, cost, timeline, scope,
                         tuple(patterns), tuple(entities))


# --------------------------------------------------------------------------------------
# Universal items (apply to every archetype)
# --------------------------------------------------------------------------------------
UNIVERSAL: tuple[ChecklistItem, ...] = (
    _ci("budget", "Budget", "The budget or budget range for the project.", C.BUDGET, I.CRITICAL,
        "What is your budget (or budget range) for this project, and in which currency?", 3, 1, 2,
        patterns=[r"(?:₹|\brs\.?|\binr\b|\busd\b|\$|€|£)\s?\d", r"\b\d[\d,\.]*\s?(?:k|lakhs?|lacs?|crores?|rupees|dollars)\b"],
        entities=("MONEY",)),
    _ci("deadline", "Deadline", "A concrete delivery date or duration.", C.TIMELINE, I.CRITICAL,
        "What is your target launch / delivery date, and is it a hard deadline?", 2, 3, 2,
        patterns=[r"\b(?:deadline|due date|launch date|go[- ]live)\b.{0,40}\d"],
        entities=("DATE",)),
    _ci("milestones", "Milestones / phases", "Whether delivery is phased (MVP, phase 2) and what each phase contains.",
        C.TIMELINE, I.STANDARD,
        "Should this be delivered in phases (e.g. an MVP first)? If so, what goes in each phase?", 1, 2, 3,
        patterns=[r"\bmilestones?\b", r"\bphases?\b", r"\bmvp\b", r"\bsprints?\b", r"\bfirst release\b"]),
    _ci("must_vs_nice", "Must-have vs nice-to-have", "Which features are mandatory and which can be dropped or deferred.",
        C.CORE_SCOPE, I.STANDARD,
        "Which features are must-haves for launch and which are nice-to-haves that could wait?", 2, 2, 3,
        patterns=[r"must[- ]have", r"nice[- ]to[- ]have", r"out of scope", r"not included", r"priorit", r"\bphase 2\b"]),
    _ci("target_audience", "Target audience", "Who the product is for.", C.CORE_SCOPE, I.STANDARD,
        "Who is the target audience (who will use this, and roughly how many of them)?", 1, 0, 2,
        patterns=[r"\btarget\b", r"\baudience\b", r"\bdemographic", r"\bpersonas?\b", r"\bage group\b"]),
    _ci("tech_constraints", "Technology constraints", "Required / forbidden technologies, existing systems to integrate with.",
        C.FUNCTIONAL_TECHNICAL, I.STANDARD,
        "Are there any technology, platform or existing-system constraints we must respect?", 2, 1, 2,
        patterns=[r"tech(?:nology)? stack", r"\b(?:react|angular|vue|next\.?js|node|django|flask|laravel|php|python|java|\.net|flutter|swift|kotlin|wordpress|shopify|webflow)\b", r"existing (?:system|site|website|app|codebase|api)"]),
    _ci("success_criteria", "Acceptance criteria", "How the client will judge the work as done and accepted.",
        C.CONTENT_ACCEPTANCE, I.STANDARD,
        "How will you decide the project is finished and accepted? Any measurable success criteria?", 1, 1, 2,
        patterns=[r"acceptance", r"success (?:criteria|metric|measure)", r"definition of done", r"\bkpis?\b", r"measured by", r"sign[- ]?off"]),
    _ci("decision_maker", "Approver / decision maker", "Who gives feedback and final approval.",
        C.CONTENT_ACCEPTANCE, I.MINOR,
        "Who will give feedback and final approval on the client side?", 0, 2, 1,
        patterns=[r"\bapprov", r"decision[- ]maker", r"stakeholders?", r"point of contact", r"\bpoc\b", r"sign[- ]?off"]),
    _ci("post_launch_support", "Post-launch support", "Maintenance, bug-fix warranty, training and handover after delivery.",
        C.CONTENT_ACCEPTANCE, I.MINOR,
        "What do you expect after launch: bug-fix warranty, maintenance, training or handover?", 2, 0, 1,
        patterns=[r"maintenance", r"post[- ]launch", r"support after", r"warranty", r"hand ?over", r"training"]),
)

# --------------------------------------------------------------------------------------
# Archetype-specific items
# --------------------------------------------------------------------------------------
ECOMMERCE: tuple[ChecklistItem, ...] = (
    _ci("payment_gateway", "Payment gateway", "Which payment provider(s) and methods checkout must support.",
        C.FUNCTIONAL_TECHNICAL, I.CRITICAL,
        "Which payment gateway and payment methods (cards, UPI, COD, wallets) should checkout support?", 3, 2, 3,
        patterns=[r"\b(?:stripe|razorpay|paypal|paytm|payu|cashfree|phonepe|upi|braintree|adyen|square|mollie|ccavenue|instamojo|authorize\.net|cash on delivery|cod)\b", r"payment gateway"]),
    _ci("inventory", "Inventory management", "Stock tracking, SKUs / variants and low-stock handling.",
        C.FUNCTIONAL_TECHNICAL, I.CRITICAL,
        "Do you need inventory management (stock levels, variants / SKUs, low-stock alerts), or is stock handled elsewhere?", 3, 2, 3,
        patterns=[r"inventory", r"stock (?:management|tracking|levels?|count)", r"\bskus?\b", r"warehouse", r"out of stock"]),
    _ci("product_catalog", "Catalogue size", "Number of products / variants / categories at launch.",
        C.CORE_SCOPE, I.CRITICAL,
        "Roughly how many products, variants and categories will the store launch with?", 2, 2, 3,
        patterns=[r"\b\d[\d,]*\+?\s*(?:products|skus?|items|listings|variants|categories)\b", r"catalou?g(?:ue)? (?:size|of)", r"product (?:count|catalou?g(?:ue)?)"]),
    _ci("shipping_tax", "Shipping & tax", "Shipping providers, rates, regions and tax (GST / VAT) handling.",
        C.FUNCTIONAL_TECHNICAL, I.STANDARD,
        "How should shipping and tax work (providers, rate rules, regions served, GST / VAT)?", 2, 2, 2,
        patterns=[r"shipping", r"delivery", r"courier", r"shiprocket", r"delhivery", r"fedex", r"\bdhl\b", r"logistics", r"\btax\b", r"\bgst\b", r"\bvat\b"]),
    _ci("platform_choice", "Platform / stack", "Hosted platform (Shopify, WooCommerce ...) or custom build.",
        C.FUNCTIONAL_TECHNICAL, I.STANDARD,
        "Do you want a hosted platform (Shopify, WooCommerce ...) or a fully custom build?", 3, 2, 2,
        patterns=[r"shopify", r"woocommerce", r"magento", r"bigcommerce", r"wix", r"squarespace", r"prestashop", r"wordpress", r"\bcustom\b", r"\b(?:react|next\.?js|laravel|django|node)\b"]),
    _ci("accounts_checkout", "Accounts & checkout flow", "Guest checkout vs mandatory accounts, wishlist, order history.",
        C.FUNCTIONAL_TECHNICAL, I.STANDARD,
        "Should customers be able to check out as guests, or must they create an account?", 1, 1, 2,
        patterns=[r"guest checkout", r"user accounts?", r"customer accounts?", r"sign[- ]?up", r"log ?in", r"registration", r"wishlist"]),
    _ci("order_admin", "Order & admin management", "Back-office to view / fulfil orders and manage products.",
        C.FUNCTIONAL_TECHNICAL, I.STANDARD,
        "Who will manage orders and products day to day, and what should the admin panel let them do?", 2, 2, 2,
        patterns=[r"\badmin", r"dashboard", r"order (?:management|tracking)", r"back[- ]?office", r"\bcms\b"]),
    _ci("product_content", "Product content ownership", "Who supplies product photos, descriptions and pricing data.",
        C.CONTENT_ACCEPTANCE, I.STANDARD,
        "Who will provide product photos, descriptions and pricing data, and in what format?", 1, 2, 1,
        patterns=[r"product (?:photos?|images?|descriptions?|data|content)", r"photograph(?:s|er|y)?\s+(?:will be\s+|is\s+|are\s+)?(?:provided|supplied|taken|done|shot)", r"copywriting", r"(?:we|i)(?:'ll| will)? (?:provide|supply|send)"]),
    _ci("returns_refunds", "Returns & refunds", "Return / refund / cancellation flow.",
        C.FUNCTIONAL_TECHNICAL, I.MINOR,
        "Do you need a returns / refunds / cancellations flow in the system?", 1, 1, 2,
        patterns=[r"\breturns?\b", r"refund", r"exchange", r"cancel"]),
    _ci("regions_currency", "Regions & currencies", "Countries served, currencies and languages.",
        C.CORE_SCOPE, I.STANDARD,
        "Which countries / currencies / languages should the store support at launch?", 1, 1, 2,
        patterns=[r"currenc", r"international", r"countries", r"worldwide", r"domestic", r"\blanguages?\b", r"\bregions?\b"]),
)

WEB_APP: tuple[ChecklistItem, ...] = (
    _ci("core_workflows", "Core user workflows", "The main flows / features users must be able to complete.",
        C.CORE_SCOPE, I.CRITICAL,
        "Can you list the 3-5 core things a user must be able to do in the app?", 3, 3, 3,
        patterns=[r"\bworkflows?\b", r"user flows?", r"user stor(?:y|ies)", r"use cases?", r"\bfeatures?\b", r"\bmodules?\b", r"\bscreens?\b"]),
    _ci("user_roles_auth", "User roles & authentication", "Roles, permissions and sign-in method.",
        C.FUNCTIONAL_TECHNICAL, I.CRITICAL,
        "What user roles exist (e.g. admin, member) and how should people sign in (email, Google, SSO)?", 2, 2, 3,
        patterns=[r"\broles?\b", r"authenticat", r"\bsso\b", r"oauth", r"log ?in", r"sign[- ]?in", r"permissions?", r"\badmin"]),
    _ci("integrations_apis", "Integrations & APIs", "Third-party services and APIs to connect.",
        C.FUNCTIONAL_TECHNICAL, I.STANDARD,
        "Which third-party services or APIs must it integrate with (payments, email / SMS, CRM, maps ...)?", 3, 3, 3,
        patterns=[r"\bapis?\b", r"integrat", r"third[- ]party", r"webhook", r"zapier", r"slack", r"salesforce", r"\bcrm\b", r"\berp\b", r"stripe", r"google (?:maps|calendar)", r"\bsms\b"]),
    _ci("data_migration", "Data & migration", "Database, existing data, import / export needs.",
        C.FUNCTIONAL_TECHNICAL, I.STANDARD,
        "Is there existing data to migrate or import, and what must be exportable?", 2, 2, 2,
        patterns=[r"database", r"migrat", r"\bimport", r"\bexport", r"\bcsv\b", r"existing data", r"postgres", r"mysql", r"mongodb", r"firebase", r"supabase"]),
    _ci("hosting_deploy", "Hosting & deployment", "Where it runs and who handles deployment.",
        C.FUNCTIONAL_TECHNICAL, I.STANDARD,
        "Where should it be hosted, and who owns deployment and hosting costs?", 2, 1, 1,
        patterns=[r"host(?:ing|ed)?\b", r"\baws\b", r"azure", r"\bgcp\b", r"google cloud", r"vercel", r"netlify", r"heroku", r"digitalocean", r"deploy", r"on[- ]prem", r"\bdocker\b", r"kubernetes"]),
    _ci("scale_performance", "Expected scale", "Concurrent users, data volume, uptime expectations.",
        C.FUNCTIONAL_TECHNICAL, I.STANDARD,
        "How many users do you expect at launch and in a year (and how many at the same time)?", 2, 1, 2,
        patterns=[r"\b\d[\d,\.]*\s?[kKmM]?\+?\s*(?:users|concurrent|requests|visitors|daily active|monthly active|dau|mau)\b"]),
    _ci("security_compliance", "Security & compliance", "Regulatory or security standards (GDPR, HIPAA, 2FA ...).",
        C.FUNCTIONAL_TECHNICAL, I.STANDARD,
        "Are there security or compliance requirements (GDPR, HIPAA, DPDP, 2FA, audits)?", 2, 1, 2,
        patterns=[r"gdpr", r"hipaa", r"soc ?2", r"\bpci\b", r"compliance", r"encrypt", r"2fa", r"two[- ]factor", r"security audit", r"data protection", r"dpdp"]),
    _ci("admin_panel", "Admin panel", "Back-office for managing users and content.",
        C.FUNCTIONAL_TECHNICAL, I.STANDARD,
        "Does it need an admin panel? What should admins be able to manage?", 2, 2, 2,
        patterns=[r"admin(?:istrator)? (?:panel|dashboard|portal)", r"back[- ]?office", r"\bcms\b", r"moderation"]),
)

MOBILE_APP: tuple[ChecklistItem, ...] = (
    _ci("target_platforms", "Target platforms", "iOS, Android or both.", C.CORE_SCOPE, I.CRITICAL,
        "Which platforms must it run on: iOS, Android or both (and minimum OS versions)?", 3, 3, 3,
        patterns=[r"\bios\b", r"android", r"iphone", r"ipad", r"both platforms", r"cross[- ]platform", r"play store", r"app store"]),
    _ci("tech_approach", "Native vs cross-platform", "Native, Flutter, React Native or PWA.", C.FUNCTIONAL_TECHNICAL, I.STANDARD,
        "Do you have a preference between native and cross-platform (Flutter / React Native)?", 3, 2, 1,
        patterns=[r"native", r"flutter", r"react native", r"swift", r"kotlin", r"expo", r"ionic", r"xamarin", r"cross[- ]platform", r"\bpwa\b"]),
    _ci("backend_api", "Backend & API", "Existing backend or one to be built.", C.FUNCTIONAL_TECHNICAL, I.CRITICAL,
        "Is there an existing backend / API, or does one need to be built as part of this project?", 3, 3, 3,
        patterns=[r"back[- ]?end", r"\bapis?\b", r"\bserver\b", r"firebase", r"supabase", r"database", r"existing (?:api|system)", r"\brest\b", r"graphql"]),
    _ci("auth_accounts", "Accounts & sign-in", "Sign-up / login methods.", C.FUNCTIONAL_TECHNICAL, I.STANDARD,
        "How should users sign up and log in (email, phone OTP, Google / Apple)?", 1, 1, 2,
        patterns=[r"log ?in", r"sign[- ]?(?:up|in)", r"\botp\b", r"authenticat", r"accounts?", r"registration"]),
    _ci("push_notifications", "Push notifications", "Notification types and triggers.", C.FUNCTIONAL_TECHNICAL, I.STANDARD,
        "Does the app need push notifications? For which events?", 1, 1, 2,
        patterns=[r"notifications?", r"\bfcm\b", r"\bapns\b", r"onesignal"]),
    _ci("device_features", "Device features", "Camera, GPS, Bluetooth, biometrics and similar.", C.FUNCTIONAL_TECHNICAL, I.STANDARD,
        "Does it need device features such as camera, GPS, Bluetooth or biometrics?", 2, 2, 2,
        patterns=[r"camera", r"\bgps\b", r"location", r"bluetooth", r"biometric", r"face id", r"touch id", r"\bnfc\b", r"sensors?", r"microphone", r"maps?\b"]),
    _ci("offline_support", "Offline support", "Whether it must work without a network.", C.FUNCTIONAL_TECHNICAL, I.MINOR,
        "Must the app work offline? If so, what should work and how should data sync?", 2, 2, 2,
        patterns=[r"offline", r"\bsync", r"\bcache"]),
    _ci("store_publishing", "Store publishing", "Developer accounts, store listing and release process.", C.CONTENT_ACCEPTANCE, I.STANDARD,
        "Do you already have Apple / Google developer accounts, and should we handle store submission?", 1, 2, 1,
        patterns=[r"app store", r"play store", r"publish", r"store listing", r"developer account", r"testflight", r"submission"]),
    _ci("monetization", "Monetisation", "Free, paid, subscriptions, ads, in-app purchases.", C.CORE_SCOPE, I.STANDARD,
        "How will the app make money (free, paid, subscriptions, in-app purchases, ads)?", 2, 2, 3,
        patterns=[r"in[- ]app purchases?", r"subscriptions?", r"\bads\b", r"admob", r"\bfree\b", r"\bpaid\b", r"freemium", r"monetiz"]),
)

UI_UX_DESIGN: tuple[ChecklistItem, ...] = (
    _ci("deliverable_type", "Design deliverables", "Wireframes, hi-fi mockups, prototype, design system.", C.CORE_SCOPE, I.CRITICAL,
        "Which deliverables do you need: wireframes, high-fidelity mockups, a clickable prototype, a design system?", 3, 3, 3,
        patterns=[r"wireframes?", r"mock-?ups?", r"prototype", r"high[- ]fidelity", r"hi[- ]?fi\b", r"low[- ]fidelity", r"lo[- ]?fi\b", r"design system", r"ui kit", r"user flows?", r"clickable"]),
    _ci("screen_count", "Number of screens / flows", "How many screens or flows are in scope.", C.CORE_SCOPE, I.CRITICAL,
        "Roughly how many screens or user flows are in scope?", 3, 3, 3,
        patterns=[r"\b(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten)\s*(?:screens?|pages?|flows?|views?|templates?)\b", r"number of (?:screens|pages)"]),
    _ci("platform_breakpoints", "Platforms & breakpoints", "Web / iOS / Android, responsive breakpoints.", C.FUNCTIONAL_TECHNICAL, I.STANDARD,
        "Which platforms and screen sizes should the designs target?", 2, 2, 2,
        patterns=[r"\bios\b", r"android", r"\bweb\b", r"desktop", r"mobile", r"responsive", r"tablet", r"breakpoints?"]),
    _ci("brand_guidelines", "Brand & design system", "Existing brand guidelines, logo, style guide.", C.CONTENT_ACCEPTANCE, I.STANDARD,
        "Do you have brand guidelines, a logo and a style guide I should follow?", 1, 2, 2,
        patterns=[r"brand(?:ing)? (?:guide|guidelines|colou?rs|assets|kit)", r"style guide", r"design system", r"\blogo\b", r"existing design", r"colou?r palette", r"typography", r"\bfonts?\b"]),
    _ci("research_personas", "Research & personas", "User research, personas, usability testing.", C.CORE_SCOPE, I.MINOR,
        "Is user research, persona work or usability testing part of the job?", 2, 2, 2,
        patterns=[r"user research", r"personas?", r"usability test", r"user interviews?", r"competitor", r"benchmark", r"heuristic"]),
    _ci("tooling_handoff", "Tooling & dev handoff", "Figma / Sketch and how designs are handed to developers.", C.FUNCTIONAL_TECHNICAL, I.STANDARD,
        "Which design tool do you use (Figma, Sketch ...) and what should the developer handoff include?", 1, 1, 2,
        patterns=[r"figma", r"sketch", r"adobe xd", r"framer", r"zeplin", r"hand-?off", r"export assets"]),
    _ci("revision_rounds", "Revision rounds", "How many feedback / revision rounds are included.", C.CONTENT_ACCEPTANCE, I.STANDARD,
        "How many rounds of revisions should be included?", 2, 2, 1,
        patterns=[r"revisions?", r"rounds? of (?:changes|feedback|edits)", r"iterations?", r"feedback rounds?"]),
    _ci("accessibility", "Accessibility", "WCAG level or accessibility needs.", C.FUNCTIONAL_TECHNICAL, I.MINOR,
        "Is there an accessibility requirement (e.g. WCAG AA)?", 1, 1, 1,
        patterns=[r"accessib", r"wcag", r"a11y", r"screen reader"]),
)

INFORMATIONAL_WEBSITE: tuple[ChecklistItem, ...] = (
    _ci("page_count_sitemap", "Page count & sitemap", "Which pages / sections the site has.", C.CORE_SCOPE, I.CRITICAL,
        "How many pages does the site need, and what are they (home, about, services, contact ...)?", 3, 3, 3,
        patterns=[r"\b(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|single|multi)[- ]?(?:pages?|sections?)\b", r"sitemap", r"site map", r"page structure", r"(?:home|about|contact|services|portfolio|gallery|blog)\s+page", r"one[- ]pager"]),
    _ci("content_ownership", "Content ownership", "Who writes the copy and supplies images / video / logo.", C.CONTENT_ACCEPTANCE, I.CRITICAL,
        "Who will supply the text, photos, videos and logo - you, or should we create / source them?", 2, 3, 2,
        patterns=[r"(?:copy|content|text|photos?|images?|videos?|logo|assets?)\s+(?:will be |is |are )?(?:provided|supplied|written|created|prepared)", r"copywriting", r"content writer", r"stock (?:photos|images)", r"photograph(?:s|er|y)?\s+(?:will be\s+|is\s+|are\s+)?(?:provided|supplied|taken|done|shot)", r"ready content", r"(?:we|i|client)(?:'ll| will)? (?:provide|supply|write|send)"]),
    _ci("cms_editing", "Content editing (CMS)", "Whether the client edits content themselves.", C.FUNCTIONAL_TECHNICAL, I.STANDARD,
        "Do you want to edit the content yourself later (CMS), or will we make the updates?", 2, 2, 2,
        patterns=[r"\bcms\b", r"wordpress", r"\bwix\b", r"squarespace", r"webflow", r"\bghost\b", r"strapi", r"contentful", r"sanity", r"edit(?:ing)? (?:the )?(?:content|pages|text)", r"update(?:s)? (?:it )?(?:myself|ourselves)"]),
    _ci("domain_hosting", "Domain & hosting", "Existing domain / hosting or new purchase.", C.FUNCTIONAL_TECHNICAL, I.STANDARD,
        "Do you already have a domain name and hosting, or should we set those up?", 1, 1, 1,
        patterns=[r"domain", r"host(?:ing|ed)?\b", r"godaddy", r"namecheap", r"cloudflare", r"netlify", r"vercel", r"\bdns\b", r"\bssl\b", r"bluehost", r"hostinger", r"existing (?:site|website)"]),
    _ci("forms_integrations", "Forms & integrations", "Contact forms, newsletter, booking, maps, analytics.", C.FUNCTIONAL_TECHNICAL, I.STANDARD,
        "Which forms and integrations are needed (contact form, newsletter, booking, WhatsApp, maps, analytics)?", 1, 1, 2,
        patterns=[r"contact form", r"\bforms?\b", r"newsletter", r"mailchimp", r"booking", r"calendly", r"whatsapp", r"google maps", r"analytics", r"chat widget"]),
    _ci("seo", "SEO", "SEO basics and analytics set-up.", C.FUNCTIONAL_TECHNICAL, I.MINOR,
        "Do you need SEO set-up (meta tags, sitemap, Search Console, analytics)?", 1, 1, 1,
        patterns=[r"\bseo\b", r"search engine", r"analytics", r"meta tags?", r"keywords?"]),
    _ci("design_reference", "Design references & branding", "Logo, brand colours, inspiration sites.", C.CONTENT_ACCEPTANCE, I.STANDARD,
        "Can you share example sites you like and your brand assets (logo, colours, fonts)?", 1, 2, 2,
        patterns=[r"\blogo\b", r"\bbrand", r"colou?rs?", r"reference sites?", r"inspiration", r"similar to", r"mood ?board", r"figma", r"\btheme\b", r"\btemplate\b"]),
    _ci("portfolio_items", "Portfolio / gallery items", "How many projects / images appear, and their format.", C.CORE_SCOPE, I.STANDARD,
        "How many projects, case studies or gallery images should be displayed, and who prepares them?", 1, 2, 2,
        patterns=[r"\b\d+\s*(?:projects?|case studies|works?|pieces|images|photos)\b", r"gallery", r"case stud(?:y|ies)", r"portfolio items?"]),
)

_BY_ARCHETYPE: dict[ProjectArchetype, tuple[ChecklistItem, ...]] = {
    ProjectArchetype.ECOMMERCE: ECOMMERCE,
    ProjectArchetype.WEB_APP: WEB_APP,
    ProjectArchetype.MOBILE_APP: MOBILE_APP,
    ProjectArchetype.UI_UX_DESIGN: UI_UX_DESIGN,
    ProjectArchetype.INFORMATIONAL_WEBSITE: INFORMATIONAL_WEBSITE,
    ProjectArchetype.OTHER: (),
}


def get_checklist(archetype: ProjectArchetype) -> tuple[ChecklistItem, ...]:
    """Archetype-specific items first (they are the ones most likely to be critical), then universal."""
    return (*_BY_ARCHETYPE.get(archetype, ()), *UNIVERSAL)


def checklist_by_key(archetype: ProjectArchetype) -> dict[str, ChecklistItem]:
    return {c.key: c for c in get_checklist(archetype)}


@lru_cache(maxsize=None)
def _compiled(item_key: str, patterns: tuple[str, ...]) -> tuple[re.Pattern[str], ...]:
    return tuple(re.compile(p, re.IGNORECASE | re.DOTALL) for p in patterns)


def is_addressed(item: ChecklistItem, text: str, pre: Optional[PreprocessedText] = None) -> bool:
    """True if the client text touches this checklist topic (patterns or detected entities)."""
    if any(p.search(text) for p in _compiled(item.key, item.patterns)):
        return True
    if pre is not None and item.entity_labels:
        return any(e.label in item.entity_labels for e in pre.entities)
    return False


# --------------------------------------------------------------------------------------
# Deterministic archetype guess (fallback when Gemini is unavailable)
# --------------------------------------------------------------------------------------
_ARCHETYPE_KEYWORDS: dict[ProjectArchetype, tuple[str, ...]] = {
    ProjectArchetype.ECOMMERCE: (
        r"e-?commerce", r"online (?:store|shop)", r"\bshop\b", r"\bcart\b", r"checkout", r"storefront",
        r"shopify", r"woocommerce", r"sell (?:products|online)", r"\bproducts?\b", r"\binventory\b",
    ),
    ProjectArchetype.MOBILE_APP: (
        r"mobile app", r"\bandroid\b", r"\bios\b", r"iphone", r"app store", r"play store", r"flutter", r"react native", r"\bapk\b",
    ),
    ProjectArchetype.UI_UX_DESIGN: (
        r"ui\s?/\s?ux", r"\bux\b", r"wireframes?", r"mock-?ups?", r"prototype", r"figma", r"design system", r"redesign", r"user flows?",
    ),
    ProjectArchetype.WEB_APP: (
        r"web app", r"\bsaas\b", r"dashboard", r"\bportal\b", r"\bcrm\b", r"admin panel", r"platform", r"\blogin\b", r"user accounts?", r"\bapi\b",
    ),
    ProjectArchetype.INFORMATIONAL_WEBSITE: (
        r"portfolio", r"landing page", r"brochure", r"company (?:site|website)", r"\bblog\b", r"about (?:us|page)", r"\bwebsite\b", r"\bweb ?site\b", r"\bpages?\b",
    ),
}
_TIE_ORDER = (
    ProjectArchetype.ECOMMERCE, ProjectArchetype.MOBILE_APP, ProjectArchetype.UI_UX_DESIGN,
    ProjectArchetype.WEB_APP, ProjectArchetype.INFORMATIONAL_WEBSITE,
)


def guess_archetype(text: str) -> tuple[ProjectArchetype, float]:
    """Keyword-score classifier. Returns ``(archetype, confidence 0-1)``; ``other`` if nothing matches."""
    scores = {
        a: sum(1 for kw in kws if re.search(kw, text, re.IGNORECASE))
        for a, kws in _ARCHETYPE_KEYWORDS.items()
    }
    best = max(_TIE_ORDER, key=lambda a: (scores[a], -_TIE_ORDER.index(a)))
    top = scores[best]
    if top == 0:
        return ProjectArchetype.OTHER, 0.0
    rest = sum(scores.values()) - top
    return best, round(top / (top + rest), 2)
