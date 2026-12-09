# ai-pr-bot

Precision-first AI pull-request reviewer for a GitHub App, deployed as a Cloudflare Worker with a D1 job queue.

## Review behavior

Automatic review is **off by default**.

- Opening or reopening a PR posts a short comment explaining how to request a review.
- A review runs when the GitHub App is requested as a reviewer.
- A review also runs when a user with write access comments:
  - `@ai-pr-reviewer-deutche042 review`
  - `/ai-review`

To opt specific repositories back into automatic review, set `AUTO_REVIEW_REPOS` to a comma-separated repository allowlist in `wrangler.jsonc`.

## Cloudflare configuration

The Worker is named `ai-pr-bot` and uses:

- D1 binding `DB`
- D1 database `ai-pr-bot` (`91a47bbd-caa0-416f-bf7d-bf862f6d3501`)
- Cron trigger `* * * * *`
- `LLM_BASE_URL=https://api.river.ai/v1`
- `LLM_MODEL=deepseek-ai/DeepSeek-V4.1-Flash-1017`
- `LLM_REASONING_EFFORT=high`

Secrets are stored in Cloudflare, never in this repository:

- `GITHUB_APP_ID`
- `GITHUB_PRIVATE_KEY`
- `WEBHOOK_SECRET`
- `LLM_API_KEY`

## Update the LLM API key

Run this locally and paste the new River AI key only into Wrangler's hidden prompt:

```powershell
npx wrangler secret put LLM_API_KEY --config wrangler.jsonc
```

Do not put the key in `wrangler.jsonc`, `.dev.vars`, a GitHub Actions file, a commit, or a chat message.

## Deploy

```powershell
npm install
npm run check
npm test
npx wrangler deploy --keep-vars
```

The Worker URL for this account is:

```text
https://ai-pr-bot.deutche042.workers.dev
```

Use this GitHub App webhook URL:

```text
https://ai-pr-bot.deutche042.workers.dev/webhook
```

The GitHub App must subscribe to these webhook events:

- `Pull request` for review requests and new-PR prompts
- `Issue comment` for `/ai-review` and bot mentions

## Optional GitHub Actions workflow

`.github/workflows/review.yml` is a separate reusable workflow. If another repository calls it, that repository must provide its own `LLM_API_KEY` secret. The Worker's Cloudflare secret and a caller repository's Actions secret are independent.
