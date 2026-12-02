# Architecture (Draft v0.1)

Goal: any business pastes one `<script>` tag on its existing site and gets a branded, knowledge-grounded chatbot it configures itself.

Items marked **[decide]** are open choices. Prices and cost figures are placeholders to validate.

---

## 1. Principles

1. **Tenant is the unit of everything**: config, knowledge, keys, quotas, analytics, billing. Nothing global except the platform.
2. **Config is data, not code.** No per-client deploys or config files. A new client is a new row.
3. **Industry-agnostic core, industry templates on top** (nonprofit, clinic, retail, real estate, ...).
4. **Never trust the embedding page.** Public key plus origin allowlist; no secrets client-side.
5. **Cost is first-class.** Every LLM call is metered, capped and attributable to a tenant.
6. **Nothing tenant-specific is hardcoded.** Origins, hours/timezone, hard rules, topics, fallback copy, trigger keywords, connectors and handoff targets all live in per-bot data.

---

## 2. Recommended stack **[decide]**

| Concern | Recommendation | Why |
|---|---|---|
| Admin + API | Next.js (App Router) on Vercel | One deployable for dashboard and API |
| DB | Postgres (Neon or Supabase) + pgvector | Relational tenants/billing plus vector retrieval; Row-Level Security |
| Cache / rate limit | Upstash Redis | Per-tenant counters, config cache |
| Auth | Clerk or Supabase Auth | Orgs, roles, invites, MFA. Don't hand-roll |
| Billing | Stripe (Checkout, Portal, metered usage) | Standard |
| Email | Resend (per-tenant reply-to / sender) | Simple |
| Widget | One built, versioned JS file on a CDN | Keeps "one script tag"; a build step is fine |
| Secrets | Encrypt tenant LLM keys at rest (KMS / libsodium envelope) | Never store keys in plaintext |

---

## 3. Tenancy model

```
Organization (billing entity)
 └─ Bot (1..n per org by plan)            ← what gets embedded on a site
     ├─ Config (versioned, draft/publish)
     ├─ Knowledge sources → chunks → embeddings
     ├─ Collections (events, products, staff, ...) + card templates
     ├─ Actions / triggers
     ├─ Sessions, messages, feedback, handoffs
     └─ Allowed origins + public key
```

The bot is the data-isolation boundary; the org is the billing/user boundary. Every table carries `bot_id`; Postgres RLS enforces it so a missed `WHERE` can't leak across clients.

---

## 4. Data model (Postgres, abridged)

```sql
create table orgs (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  plan text not null default 'trial',
  stripe_customer_id text,
  created_at timestamptz default now()
);

create table org_members (
  org_id uuid references orgs, user_id text not null,
  role text not null check (role in ('owner','admin','editor','viewer')),
  primary key (org_id, user_id)
);

create table bots (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references orgs,
  name text not null,
  public_key text unique not null,              -- pk_live_xxx, safe to expose
  allowed_origins text[] not null default '{}', -- exact origins, e.g. https://client.com
  timezone text not null default 'UTC',
  published_config_id uuid,
  status text default 'active',
  created_at timestamptz default now()
);

create table bot_configs (                       -- versioned
  id uuid primary key default gen_random_uuid(),
  bot_id uuid not null references bots,
  version int not null,
  is_draft boolean default true,
  config jsonb not null,                         -- validated against schema (section 5)
  created_by text, created_at timestamptz default now(),
  unique (bot_id, version)
);

create table llm_credentials (                   -- optional bring-your-own-key
  bot_id uuid references bots, provider text,
  encrypted_key bytea not null, key_hint text,
  primary key (bot_id, provider)
);

create table knowledge_sources (
  id uuid primary key default gen_random_uuid(),
  bot_id uuid not null references bots,
  kind text check (kind in ('file','url','sitemap','faq','text','connector')),
  title text, uri text, status text,             -- pending|processing|ready|error
  always_include boolean default false,          -- core facts injected on every message
  last_synced_at timestamptz
);

create table knowledge_chunks (
  id uuid primary key default gen_random_uuid(),
  bot_id uuid not null, source_id uuid references knowledge_sources on delete cascade,
  content text not null, embedding vector(1536), tsv tsvector,   -- hybrid retrieval
  metadata jsonb
);

create table collections (                       -- events, products, staff, listings, ...
  id uuid primary key default gen_random_uuid(),
  bot_id uuid not null, slug text, label text,
  connector jsonb,                               -- {type:'csv'|'rest'|'wordpress'|...}
  field_map jsonb,                               -- source field -> card slot
  card_template text default 'list',             -- list|carousel|directory
  inject_into_context boolean default false,
  cache_ttl_s int default 3600
);

create table actions (                           -- triggers -> behaviour
  id uuid primary key default gen_random_uuid(),
  bot_id uuid not null, name text,
  trigger jsonb,                                 -- {keywords:[...]} | {semantic:{examples:[...],threshold:0.8}}
  type text check (type in ('show_collection','handoff','form','link','canned_reply')),
  params jsonb, priority int default 100, enabled boolean default true
);

create table sessions (id uuid primary key, bot_id uuid not null, started_at timestamptz, outcome text, visitor_hash text);
create table messages (id bigserial primary key, session_id uuid, bot_id uuid not null, role text, content text, topic text, action_id uuid, tokens_in int, tokens_out int, created_at timestamptz default now());
create table feedback (id bigserial primary key, bot_id uuid not null, message_id bigint, rating smallint, created_at timestamptz default now());
create table handoffs (id uuid primary key default gen_random_uuid(), bot_id uuid not null, session_id uuid, payload_enc bytea, status text, created_at timestamptz default now());
create table usage_daily (bot_id uuid, day date, messages int, tokens_in bigint, tokens_out bigint, primary key (bot_id, day));
```

Notes:
- Handoff PII (name, email, phone) is encrypted and retention-limited; it never enters analytics tables.
- `visitor_hash` is a salted hash of (IP, UA): unique-visitor counts without storing IPs.
- A retention job deletes messages/sessions older than each bot's setting.

---

## 5. Bot config schema

Validated server-side (Zod / JSON Schema) on every save; never persist a raw request body.

```jsonc
{
  "identity":   { "name": "", "title": "", "status": "", "avatarUrl": "", "welcome": "", "greetingBubble": true },
  "persona":    { "systemPrompt": "", "tone": "professional", "tones": [], "guidelines": [], "languages": "auto" },
  "guardrails": { "hardRules": [], "templateId": "", "refuseOutOfScope": true },
  "hours":      { "timezone": "UTC", "weekly": { "mon": ["09:00","17:00"] }, "afterHoursMessage": "" },
  "handoff":    { "channels": [ { "type": "email", "to": "" }, { "type": "slack", "webhook": "" }, { "type": "webhook", "url": "" } ],
                  "collect": ["name","email","phone","message"], "triggerKeywords": [], "message": "" },
  "appearance": { "colors": {}, "size": "large", "position": {}, "animation": "pop", "typing": "stream", "icon": "", "sounds": {} },
  "quickReplies": [],
  "model":      { "provider": "managed", "model": "", "maxTokens": 1024, "byok": false },
  "privacy":    { "retentionDays": 30, "consentBanner": true, "storeTranscripts": true }
}
```

---

## 6. Embed and widget

```html
<script src="https://cdn.example.com/widget/v1.js" data-key="pk_live_xxx" async></script>
```

- Widget calls `GET /v1/widget-config?key=pk_live_xxx`: CDN-cached with `ETag` and stale-while-revalidate. Publishing in the dashboard **purges** the cache.
- The server checks `Origin` against `allowed_origins` on **every** API call; the public key alone is not enough.
- **Shadow DOM** for style isolation; no dependence on host DOM IDs.
- Versioned URLs (`/v1/`, `/v1.4.2/`); `v1.js` follows minor versions.
- Optional JS API: `window.Chat('open'|'close'|'identify'|'setContext')`; SPA route-change detection; per-page context via `data-context`.
- Real **streaming** (SSE), with buffered fallback.
- Accessibility (WCAG 2.1 AA): focus trap, ARIA live region, keyboard use, reduced motion.
- Localizable UI strings; bot replies follow the visitor's language via the LLM.
- Consent banner and storage notice driven by `privacy` config; localStorage keys namespaced by bot key.

---

## 7. Chat request pipeline

```
POST /v1/chat   { sessionId, message, history? }   headers: Origin, x-bot-key
 1. Resolve bot by public key; verify Origin is in allowed_origins
 2. Rate limit: per (bot, ip) burst + per-bot monthly quota from plan -> 429 with friendly message
 3. Load published config (Redis cache keyed by config id)
 4. Input checks: length, basic abuse / injection heuristics
 5. Fast-path actions (no LLM): handoff keywords, canned replies, collection triggers
 6. Optional semantic action match (embedding similarity)
 7. Retrieval: always-include sources + hybrid (vector + BM25) top-k, conversation-aware query
 8. Prompt assembly: persona + tone + guidelines + hard rules + hours state + retrieved context
 9. LLM call via provider adapter (managed key or BYOK), streaming
10. Structured output (tool call / JSON): {reply, suggestions[], topic, needs_handoff}
11. Post-process: sanitize, optional citations, PII scrub for logs
12. Async: log message + tokens, increment usage_daily, enqueue analytics
```

Provider adapters: OpenAI-compatible base URLs cover most providers; add native adapters where needed (Anthropic, Gemini). Default to a **managed** provider with a cheap, fast model, a stronger model on higher tiers, and BYOK for power users. **[decide]** default model; benchmark on your own eval set first.

Retrieval: keyword-score retrieval with hand-authored keyword lists per section is cheap but doesn't scale across tenants. Use hybrid retrieval over auto-chunked content; "always-include" sources hold core facts and escalation rules.

---

## 8. Knowledge ingestion

Sources, in build order:
1. **FAQ / text editor** (Q&A pairs and free text).
2. **File upload** (.txt, .md, .pdf, .docx).
3. **Website crawl** (URL or sitemap, same-domain, respects robots.txt, scheduled re-crawl). Powers one-click onboarding.
4. **Connectors**: WordPress REST, Wix Data API, Shopify, Google Sheets/Docs, Notion, generic REST/JSON, CSV.

Pipeline: fetch, clean, chunk (about 300 to 500 tokens, with overlap), embed, store. Runs as background jobs (Inngest / Trigger.dev / QStash). The UI shows status, last sync and page count, plus **"questions this bot couldn't answer"** from analytics.

---

## 9. Collections and cards

One generic mechanism replaces per-content-type endpoints (events, resources, services, staff...):
- A **connector** (where data lives), a **field map** (which fields fill title / subtitle / image / url / badge) and a **card template** (list / carousel / directory).
- Actions reference a collection: "when the visitor says [keywords/examples], show collection X".
- Shared cache layer with TTL and a manual "refresh now".
- Directory-style collections can also feed retrieval context (`inject_into_context`).

Lets a restaurant show menu items, a clinic show providers, a realtor show listings, with no code.

---

## 10. Handoff / escalation

- Triggers: keyword fast-path (no LLM call), AI-initiated (structured flag), explicit button.
- Form: name, email, phone, message (configurable). AI-written subject and summary, full transcript, reply-to set to the visitor.
- Channels: email (platform sender or tenant domain), Slack/Teams webhook, generic webhook, CRM/Zapier. Later: live-agent takeover.
- Business-hours behaviour comes from `hours` config; the server computes `isOpen` and the widget just renders it.
- Optional confirmation email to the visitor.
- Dashboard **handoff inbox** with status (new / contacted / closed): a lightweight retention hook.
- **[idea]** A contact-center bridge (e.g. Five9) as a premium integration.

---

## 11. Dashboard

1. **Onboarding wizard**: business name, website URL, crawl, pick brand colours/logo from the site, industry template, test chat, install snippet. Target: working bot in about 5 minutes.
2. Bot settings (identity, persona/tone, hours, handoff, appearance) with **live preview** (iframe + postMessage) and draft/publish with version history and rollback.
3. Knowledge (sources, status, retrieval tester).
4. Collections and actions.
5. Conversations (transcripts, search, filters by outcome/topic).
6. Insights: top questions, **unanswered questions**, thumbs ratings, handoff rate, estimated deflection.
7. Install (snippet, domain allowlist, verify-installation check).
8. Team and billing (invites, roles, Stripe portal, usage vs quota).
9. Agency tier: multi-client switcher, white-label (brand, custom domain, hide "powered by").

---

## 12. Plans, metering, billing **[decide]**

Meter **messages answered by the LLM** per bot per month. Fast-path / card responses cost little and can be free or discounted.

Illustrative tiers (placeholders):

| | Trial | Starter | Growth | Scale / Agency |
|---|---|---|---|---|
| Bots | 1 | 1 | 3 | 10+ |
| Messages / mo | small cap, 14 days | low | mid | high / custom |
| Connectors | none | basic | all | all + custom |
| Handoff channels | email | email + Slack | all | all + SLA |
| Branding | "Powered by" | "Powered by" | removable | white-label |
| Models | managed default | managed default | + premium model | + BYOK |

Rules: hard monthly cap with a graceful fallback message (never silently overspend); soft alerts at 80%; overage or upgrade prompt; per-bot **cost circuit breaker** on abnormal spikes. Default to bundled LLM usage; BYOK as an advanced option.

---

## 13. Security and compliance checklist

- Tenant isolation: RLS on every tenant table, plus automated cross-tenant tests in CI.
- Public key plus Origin allowlist; strict CORS echo (no `*` on data endpoints); CSP-friendly widget (no inline eval).
- Admin auth via IdP (MFA), RBAC, audit log of config/key/knowledge changes. No shared admin password.
- Constant-time comparison for any shared secret; encrypt LLM keys and handoff PII; never log secrets or PII-bearing prompts.
- Prompt-injection defences: treat retrieved/crawled content as untrusted data, keep hard rules in the system prompt, limit tools, cap output size, red-team per release.
- Abuse controls: per-IP and per-bot rate limits, length caps, bot detection hook, per-bot kill switch.
- Data rights: per-visitor export/delete, retention settings, DPA template, subprocessor list, GDPR / PIPEDA / CCPA posture documented.
- Supply chain: pinned deps and lockfile review, `npm audit` / Socket in CI, no auto-run editor tasks, repo hygiene check (`scripts/check-hygiene.mjs`), branch protection, signed commits, secret scanning, minimal-scope tokens, 2FA on GitHub and hosting.
- Backups, point-in-time recovery, incident runbook, status page.

---

## 14. Observability and quality

- Structured logs and traces (request id through retrieval and LLM), error tracking.
- Per-bot dashboards: latency (p50/p95), token spend, retrieval hit rate, handoff rate.
- Eval harness: golden Q&A set per industry template, run on prompt/model/retrieval changes; track groundedness and refusal correctness.

---

## 15. Phased roadmap

| Phase | Scope | Exit criterion |
|---|---|---|
| 1 Multi-tenant core | orgs/bots/keys/origins, config schema and versioning, authenticated dashboard (identity, persona, appearance, handoff), widget v1 on CDN with Shadow DOM, chat pipeline with structured output, per-bot quotas | Two isolated bots live |
| 2 Knowledge and onboarding | FAQ/file/URL-crawl ingestion, hybrid retrieval, one-click onboarding wizard, unanswered-question insights | New client live in under 10 minutes with no manual KB writing |
| 3 Monetize | Stripe plans, metering, caps and circuit breaker, usage UI, trial flow, legal docs | First paying customers |
| 4 Content and integrations | Collections/cards, WordPress/Shopify/Sheets/Wix connectors, Slack/webhook handoff, handoff inbox | New verticals supported without code |
| 5 Scale | Agency/white-label, custom domains, eval harness, SSO, live-agent handoff | Reseller channel |

---

## 16. Go-to-market notes **[decide]**

- Pick **one wedge** first (e.g. nonprofits, community clinics, local services); a narrow niche lets you ship good templates and tight onboarding before going horizontal.
- Differentiators: 5-minute onboarding from a URL, live site-data cards without code, safety-first guardrails for regulated verticals, easy human handoff.
- Pilot with 3 to 5 friendly clients at a discount in exchange for feedback and testimonials before public pricing.

---

## 17. Open questions

1. Stack as proposed, or lighter (plain Vercel functions + simpler admin)?
2. Which vertical first?
3. Managed LLM key (absorb cost, price into plans) vs BYOK-only to start?
4. Solo build or team (affects early CI/process investment)?
