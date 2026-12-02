# AI Chatbot Platform

A multi-tenant, embeddable AI chatbot service. A business adds one `<script>` tag to its existing website and gets a branded chatbot that answers from its own content, shows live data cards, and hands off to a human.

> Status: **design phase.** No application code yet. See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Goals

- **Embed anywhere**: one script tag, works on Wix, WordPress, Shopify, custom sites.
- **Self-serve**: paste a website URL, get a working bot in minutes.
- **Customizable per client**: identity, tone, guardrails, hours, colours, handoff, all stored as data, never as per-client deploys.
- **Safe by default**: tenant isolation, origin allowlists, encrypted keys, metered usage.

## Embed (target)

```html
<script src="https://cdn.example.com/widget/v1.js" data-key="pk_live_xxx" async></script>
```

## Repo layout (planned)

```
apps/web        Next.js: dashboard + public API
packages/widget Embeddable widget (built to a single versioned JS file)
packages/core   Chat pipeline, retrieval, provider adapters
db/             Migrations (Postgres + pgvector)
docs/           Architecture and decisions
scripts/        Repo hygiene checks
```

## Contributing / security

Read [SECURITY.md](SECURITY.md) before opening this repo in an editor or running anything. CI runs `scripts/check-hygiene.mjs` on every push.
