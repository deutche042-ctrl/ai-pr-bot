# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

[Inferred from the request] The repository owner and operator who installs the GitHub App, controls the AI reviewer, and needs to change provider settings without editing source or using Wrangler.

## Product Purpose

Review pull requests precisely with an OpenAI-compatible model while keeping expensive reviews manual by default. The admin surface makes the live model configuration, API key status, review policy, and recent job health legible and editable from one password-protected page.

## Positioning

The reviewer is request-driven rather than comment-driven: it stays quiet until a PR author requests the bot as a reviewer or explicitly invokes it. Its operations console exposes the same runtime configuration the Worker actually uses, rather than duplicating settings in documentation.

## Operating Context

The product runs as a Cloudflare Worker with a D1 queue and cron consumer. It is controlled by the repository owner, usually from a desktop browser. Reviews are triggered from GitHub pull requests. Provider changes take effect for subsequent queued or manual reviews.

## Capabilities and Constraints

- Password-protected admin dashboard served from the Worker root.
- Editable LLM base URL, model ID, and reasoning effort.
- Connected GitHub repositories are listed with per-repository controls for disabling reviews entirely or enabling automatic review of new pull requests.
- API key can be replaced from the dashboard but must never be displayed back.
- Provider connection test with model, latency, and error reporting.
- Recent review jobs and current review policy are visible.
- Admin sessions use HttpOnly, Secure, SameSite cookies and short expiry.
- Login attempts are rate-limited in D1.
- Existing GitHub App webhook, D1 queue, and manual-review behavior must remain intact.

## Brand Commitments

No established brand system exists. The admin surface should feel like an operations ledger: calm, precise, and trustworthy rather than decorative or launch-marketing flavored.

## Evidence on Hand

The existing Worker source, D1 schema, River AI configuration, and recent job records are the source of product truth. No customer claims, testimonials, or external proof should be invented.

## Product Principles

1. Show the real runtime state, not a stylized approximation.
2. Keep destructive or costly actions explicit and legible.
3. Protect secrets by making them write-only and never returning them to the browser.
4. Prefer familiar controls and dense operational information over decorative novelty.

## Accessibility & Inclusion

Keyboard-reachable controls, visible focus states, semantic labels, sufficient contrast, and responsive layouts are required.

