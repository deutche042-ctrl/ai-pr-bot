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

## Admin dashboard

Open the Worker root:

```text
https://ai-pr-bot.deutche042.workers.dev
```

The password-protected dashboard can:

- change the LLM base URL, model ID, and reasoning effort;
- replace the provider API key without ever displaying the current key;
- test the provider connection and report model latency or the provider error;
- list every repository connected through the GitHub App;
- disable reviews entirely for a repository, or enable automatic review only for selected repositories;
- show current review policy, queue counts, and recent review jobs.

The dashboard password and session/encryption secrets are Cloudflare secrets, not repository files. Login sessions are HttpOnly, Secure, SameSite cookies and expire after one hour. Failed logins are rate-limited in D1.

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
- `DASHBOARD_PASSWORD`
- `CONFIG_ENCRYPTION_KEY`
- `SESSION_SECRET`

## Update the LLM API key

The preferred path is the admin dashboard. The key is encrypted before it is stored in D1 and is never returned to the browser.

For CLI-based rotation, run this locally and paste the new River AI key only into Wrangler's hidden prompt:

```powershell
npx wrangler secret put LLM_API_KEY --config wrangler.jsonc
```

Do not put the key in `wrangler.jsonc`, `.dev.vars`, a GitHub Actions file, a commit, or a chat message.

## Deploy

```powershell
npm install
npm run check
npm test
npx wrangler d1 execute ai-pr-bot --remote --file worker/migrations/0002_admin.sql
npx wrangler d1 execute ai-pr-bot --remote --file worker/migrations/0003_repo_policies.sql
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
