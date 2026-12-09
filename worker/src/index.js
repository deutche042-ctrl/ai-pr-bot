/**
 * AI PR reviewer backend on Cloudflare Workers.
 *
 * Flow:
 *   GitHub webhook -> POST /webhook -> verify signature -> enqueue in D1 -> 200
 *   Cron (every minute) -> claim pending job -> fetch diff -> LLM -> verify -> post review
 *
 * Auto-review is disabled by default. A review starts only when:
 *   - the GitHub App is requested as a reviewer on a PR, or
 *   - a write-capable user comments `/ai-review` or mentions the bot.
 *
 * Optional AUTO_REVIEW_REPOS can be set to a comma-separated repository allowlist
 * when automatic reviews are wanted for selected repositories.
 */

import {
  appMention,
  isManualReviewCommand,
  isReviewerRequest,
  isWritePermission,
  shouldAutoReview,
} from "./triggers.js";
import { handleAdminRequest } from "./admin.js";
import { getPolicyConfig, getRuntimeConfig } from "./config.js";

const GH = "https://api.github.com";
const enc = new TextEncoder();

const MAX_FINDINGS = 5;
const MAX_DIFF_CHARS = 60_000;
const MAX_CONTEXT_CHARS = 90_000;
const JOBS_PER_RUN = 3;

const IGNORE = [
  /(^|\/)package-lock\.json$/,
  /(^|\/)pnpm-lock\.yaml$/,
  /(^|\/)yarn\.lock$/,
  /\.min\.(js|css)$/,
  /(^|\/)dist\//,
  /(^|\/)build\//,
  /(^|\/)out\//,
  /(^|\/)node_modules\//,
  /(^|\/)vendor\//,
  /\.snap$/,
  /(^|\/)__snapshots__\//,
  /\.generated\./,
  /\.d\.ts$/,
  /\.(png|jpe?g|gif|svg|ico|webp|avif|pdf|zip|gz|tar|mp4|mp3|woff2?|ttf|eot)$/i,
];

const SEVERITY = {
  blocker: "**Blocker**",
  "should-fix": "**Should fix**",
  nit: "**Nit**",
};

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "POST" && url.pathname === "/webhook") {
      return handleWebhook(request, env);
    }
    if (request.method === "GET" && url.pathname === "/health") {
      return Response.json(
        { ok: true, service: "ai-pr-bot" },
        { headers: { "Cache-Control": "no-store" } }
      );
    }
    const adminResponse = await handleAdminRequest(request, env, url);
    return adminResponse || new Response("not found\n", { status: 404 });
  },

  async scheduled(_event, env) {
    await processJobs(env);
  },
};

async function handleWebhook(request, env) {
  const raw = await request.text();
  const sig = request.headers.get("x-hub-signature-256") || "";
  if (!(await verifySignature(raw, sig, env.WEBHOOK_SECRET))) {
    return new Response("bad signature\n", { status: 401 });
  }

  const event = request.headers.get("x-github-event") || "";
  if (event === "ping") return new Response("pong\n");

  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    return new Response("bad json\n", { status: 400 });
  }

  if (event !== "pull_request" && event !== "issue_comment") {
    return new Response("ignored\n");
  }

  const repo = payload.repository;
  if (!repo?.full_name) return new Response("ignored\n");

  let installationId = payload.installation?.id ?? 0;
  if (!installationId) {
    installationId = await resolveInstallation(env, repo.full_name).catch(() => 0);
  }
  if (!installationId) {
    return new Response("no installation for repo\n", { status: 202 });
  }

  if (event === "issue_comment") {
    return handleIssueComment(payload, env, repo, installationId);
  }
  return handlePullRequest(payload, env, repo, installationId);
}

async function handlePullRequest(payload, env, repo, installationId) {
  const pr = payload.pull_request;
  if (!pr || pr.draft) return new Response("ignored\n");

  const action = payload.action;
  if (action === "review_requested") {
    if (!isReviewerRequest(payload.requested_reviewer, env.GITHUB_APP_LOGIN)) {
      return new Response("ignored\n");
    }
    return queueReview(env, {
      repo: repo.full_name,
      installationId,
      pr: pr.number,
      headSha: pr.head.sha,
    });
  }

  if (!["opened", "reopened", "ready_for_review"].includes(action)) {
    return new Response("ignored\n");
  }

  const policy = await getPolicyConfig(env);
  if (shouldAutoReview(policy.autoReviewRepos, repo.full_name)) {
    return queueReview(env, {
      repo: repo.full_name,
      installationId,
      pr: pr.number,
      headSha: pr.head.sha,
    });
  }

  await postManualReviewPrompt(env, installationId, repo.full_name, pr.number).catch((error) => {
    console.error("manual review prompt failed", error);
  });
  return new Response("manual review prompt posted\n");
}

async function handleIssueComment(payload, env, repo, installationId) {
  if (payload.action !== "created") return new Response("ignored\n");

  const issue = payload.issue;
  const comment = payload.comment;
  if (!issue?.pull_request || !comment?.body || issue.state !== "open") {
    return new Response("ignored\n");
  }
  if (comment.user?.type === "Bot") return new Response("ignored\n");
  if (!isManualReviewCommand(comment.body, env.GITHUB_APP_LOGIN)) {
    return new Response("ignored\n");
  }

  const token = await installationToken(env, installationId);
  const [owner, name] = repo.full_name.split("/");
  const permission = await ghFetch(
    token,
    `/repos/${owner}/${name}/collaborators/${encodeURIComponent(comment.user.login)}/permission`
  ).catch(() => null);

  if (!isWritePermission(permission?.permission)) {
    return new Response("review command requires write access\n", { status: 403 });
  }

  const pr = await ghFetch(token, `/repos/${owner}/${name}/pulls/${issue.number}`);
  if (pr.draft || pr.state !== "open") return new Response("ignored\n");

  return queueReview(env, {
    repo: repo.full_name,
    installationId,
    pr: pr.number,
    headSha: pr.head.sha,
  });
}

async function queueReview(env, { repo, installationId, pr, headSha }) {
  try {
    await env.DB.prepare(
      `INSERT INTO jobs (repo, installation_id, pr, head_sha, status, attempts, last_error)
       VALUES (?, ?, ?, ?, 'pending', 0, NULL)
       ON CONFLICT (repo, pr, head_sha) DO UPDATE SET
         installation_id = excluded.installation_id,
         status = CASE
           WHEN jobs.status IN ('pending', 'running') THEN jobs.status
           ELSE 'pending'
         END,
         attempts = CASE
           WHEN jobs.status IN ('pending', 'running') THEN jobs.attempts
           ELSE 0
         END,
         last_error = CASE
           WHEN jobs.status IN ('pending', 'running') THEN jobs.last_error
           ELSE NULL
         END,
         updated_at = datetime('now')`
    )
      .bind(repo, installationId, pr, headSha)
      .run();
  } catch (error) {
    console.error("enqueue failed", error);
    return new Response("enqueue failed\n", { status: 500 });
  }

  return new Response("queued\n");
}

async function postManualReviewPrompt(env, installationId, repoFullName, prNumber) {
  const token = await installationToken(env, installationId);
  const [owner, repo] = repoFullName.split("/");
  const comments = await ghFetch(
    token,
    `/repos/${owner}/${repo}/issues/${prNumber}/comments?per_page=100`
  ).catch(() => []);

  const marker = "<!-- ai-pr-reviewer:manual-prompt -->";
  if ((comments || []).some((comment) => String(comment.body || "").includes(marker))) return;

  const mention = appMention(env.GITHUB_APP_LOGIN);
  await ghFetch(token, `/repos/${owner}/${repo}/issues/${prNumber}/comments`, {
    method: "POST",
    body: JSON.stringify({
      body: [
        marker,
        "## AI review is manual",
        "",
        "Auto-review is disabled for this repository. To run a review, either:",
        "",
        `- request **${mention}** as a reviewer, or`,
        `- comment \`@${mention} review\``,
        "- or comment `/ai-review`",
        "",
        "_A review starts only after one of those actions._",
      ].join("\n"),
    }),
  });
}

async function verifySignature(raw, header, secret) {
  if (!secret || !header.startsWith("sha256=")) return false;
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(raw)));
  const hex = [...mac].map((b) => b.toString(16).padStart(2, "0")).join("");
  const expected = header.slice(7);
  if (hex.length !== expected.length) return false;

  let diff = 0;
  for (let i = 0; i < hex.length; i++) {
    diff |= hex.charCodeAt(i) ^ expected.charCodeAt(i);
  }
  return diff === 0;
}

const b64url = (bytes) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

async function appJwt(env) {
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(enc.encode(JSON.stringify({ alg: "RS256", typ: "JWT" })));
  const payload = b64url(
    enc.encode(JSON.stringify({ iat: now - 60, exp: now + 540, iss: String(env.GITHUB_APP_ID) }))
  );
  const key = await importPrivateKey(env.GITHUB_PRIVATE_KEY);
  const sig = await crypto.subtle.sign(
    { name: "RSASSA-PKCS1-v1_5" },
    key,
    enc.encode(`${header}.${payload}`)
  );
  return `${header}.${payload}.${b64url(sig)}`;
}

async function importPrivateKey(pem) {
  const body = String(pem)
    .replace(/-----BEGIN PRIVATE KEY-----/, "")
    .replace(/-----END PRIVATE KEY-----/, "")
    .replace(/\\n/g, "\n")
    .replace(/\s+/g, "");
  const der = Uint8Array.from(atob(body), (c) => c.charCodeAt(0));
  return crypto.subtle.importKey(
    "pkcs8",
    der,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"]
  );
}

async function resolveInstallation(env, repoFullName) {
  const jwt = await appJwt(env);
  const res = await fetch(`${GH}/repos/${repoFullName}/installation`, {
    headers: {
      Authorization: `Bearer ${jwt}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "ai-pr-bot",
    },
  });
  if (!res.ok) return 0;
  const data = await res.json();
  return data.id || 0;
}

async function installationToken(env, installationId) {
  const jwt = await appJwt(env);
  const res = await fetch(`${GH}/app/installations/${installationId}/access_tokens`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${jwt}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "ai-pr-bot",
    },
  });
  if (!res.ok) {
    throw new Error(`installation token failed: ${res.status} ${await res.text()}`);
  }
  const data = await res.json();
  return data.token;
}

async function processJobs(env) {
  const { results } = await env.DB.prepare(
    `SELECT id, repo, installation_id, pr, head_sha FROM jobs
     WHERE status = 'pending' ORDER BY id LIMIT ?`
  )
    .bind(JOBS_PER_RUN)
    .all();

  for (const job of results || []) {
    const claimed = await env.DB.prepare(
      `UPDATE jobs SET status = 'running', updated_at = datetime('now')
       WHERE id = ? AND status = 'pending'`
    )
      .bind(job.id)
      .run();
    if (!claimed.meta?.changes) continue;

    try {
      const debug = await runReview(env, job);
      await env.DB.prepare(
        `UPDATE jobs SET status = 'done', debug = ?, updated_at = datetime('now') WHERE id = ?`
      )
        .bind(String(debug || "").slice(0, 1800), job.id)
        .run();
    } catch (error) {
      console.error(`job ${job.id} failed`, error);
      await env.DB.prepare(
        `UPDATE jobs SET status = 'failed', attempts = attempts + 1,
         last_error = ?, updated_at = datetime('now') WHERE id = ?`
      )
        .bind(String(error.message || error).slice(0, 900), job.id)
        .run();
      await reportFailure(env, job, error).catch(() => {});
    }
  }
}

async function reportFailure(env, job, error) {
  const token = await installationToken(env, job.installation_id);
  const [owner, repo] = job.repo.split("/");
  await ghFetch(token, `/repos/${owner}/${repo}/issues/${job.pr}/comments`, {
    method: "POST",
    body: JSON.stringify({
      body: `## AI review failed\n\n\`\`\`\n${String(error.message || error).slice(0, 800)}\n\`\`\``,
    }),
  });
}

async function runReview(env, job) {
  const runtime = await getRuntimeConfig(env);
  const token = await installationToken(env, job.installation_id);
  const [owner, repo] = job.repo.split("/");
  const api = (path, init) => ghFetch(token, `/repos/${owner}/${repo}${path}`, init);

  const pr = await api(`/pulls/${job.pr}`);
  if (pr.draft || pr.state !== "open") return "";
  const headSha = pr.head.sha;

  const files = [];
  for (let page = 1; page <= 10; page++) {
    const batch = await api(`/pulls/${job.pr}/files?per_page=100&page=${page}`);
    files.push(...batch);
    if (batch.length < 100) break;
  }

  const skipped = [];
  const changed = [];
  for (const file of files) {
    if (IGNORE.some((re) => re.test(file.filename))) {
      skipped.push(`${file.filename} (ignored)`);
    } else if (!file.patch) {
      skipped.push(`${file.filename} (binary or too large)`);
    } else {
      changed.push(file);
    }
  }

  if (changed.length === 0) {
    await postReview(api, job.pr, headSha, "No reviewable code changes in this PR.", []);
    return "";
  }

  let diffText = "";
  const reviewable = [];
  for (const file of changed) {
    const block = `\n===== ${file.filename} (${file.status}, +${file.additions}/-${file.deletions}) =====\n${file.patch}\n`;
    if (diffText.length + block.length > MAX_DIFF_CHARS) {
      skipped.push(`${file.filename} (diff too large)`);
      continue;
    }
    diffText += block;
    reviewable.push(file);
  }

  const contentCache = new Map();
  const readFile = async (path) => {
    if (contentCache.has(path)) return contentCache.get(path);
    let out = "";
    try {
      const encoded = path.split("/").map(encodeURIComponent).join("/");
      const data = await api(`/contents/${encoded}?ref=${headSha}`);
      if (data?.content) {
        const decoded = atob(String(data.content).replace(/\n/g, ""));
        out = new TextDecoder().decode(Uint8Array.from(decoded, (c) => c.charCodeAt(0)));
      }
    } catch {
      out = "";
    }
    if (out.length > 60_000) out = out.slice(0, 60_000);
    contentCache.set(path, out);
    return out;
  };

  let contextText = "";
  for (const file of reviewable) {
    if (file.status === "removed") continue;
    const content = await readFile(file.filename);
    if (!content) continue;
    const block = `\n===== FULL FILE: ${file.filename} =====\n${content}\n`;
    if (contextText.length + block.length > MAX_CONTEXT_CHARS) {
      skipped.push(`${file.filename} (full context too large)`);
      continue;
    }
    contextText += block;
  }

  const userPrompt = [
    `PR: ${pr.title}`,
    pr.body ? `Description:\n${truncate(pr.body, 2000)}` : "",
    `<diff>${diffText}</diff>`,
    `<full_files_after_change>${contextText}</full_files_after_change>`,
    "Return the JSON array now.",
  ]
    .filter(Boolean)
    .join("\n\n");

  const rawAnswer = await ask(
    env,
    runtime,
    [
      { role: "system", content: REVIEWER_SYSTEM },
      { role: "user", content: userPrompt },
    ],
    { temperature: 0.1, maxTokens: 3000 }
  );

  const candidates = parseJsonArray(rawAnswer) || [];
  const hunkMap = new Map(reviewable.map((file) => [file.filename, validNewLines(file.patch)]));
  const verified = [];
  const moved = [];

  for (const candidate of candidates) {
    if (!candidate || typeof candidate.file !== "string" || typeof candidate.claim !== "string") {
      continue;
    }
    const lines = hunkMap.get(candidate.file);
    if (!lines) continue;

    const content = await readFile(candidate.file);
    const quote = typeof candidate.quote === "string" ? candidate.quote : "";
    if (quote.trim().length < 4) continue;
    if (!norm(content).includes(norm(quote))) continue;

    const line = Number(candidate.line);
    if (Number.isInteger(line) && lines.has(line)) {
      verified.push({ ...candidate, line });
    } else {
      moved.push({ ...candidate, line: Number.isInteger(line) ? line : 0 });
    }
  }

  const checked = [
    ...verified.map((finding) => ({ ...finding, inline: true })),
    ...moved.map((finding) => ({ ...finding, inline: false })),
  ];

  let kept = [];
  let judgeRaw = "";
  if (checked.length > 0) {
    let keepIdx = new Set();
    try {
      judgeRaw = await ask(
        env,
        runtime,
        [
          { role: "system", content: JUDGE_SYSTEM },
          {
            role: "user",
            content: JSON.stringify(
              checked.map((finding, i) => ({
                i,
                file: finding.file,
                line: finding.line,
                quote: finding.quote,
                claim: finding.claim,
                why: finding.why,
              })),
              null,
              1
            ),
          },
        ],
        { temperature: 0, maxTokens: 1500 }
      );
      const verdicts = parseJsonArray(judgeRaw) || [];
      keepIdx = new Set(
        verdicts.filter((verdict) => verdict && verdict.keep === true).map((verdict) => Number(verdict.i))
      );
    } catch (error) {
      console.error("judge failed, dropping all", error);
    }
    kept = checked.filter((_, i) => keepIdx.has(i));
  }

  const finalFindings = kept.filter((finding) => finding.inline).slice(0, MAX_FINDINGS);
  const movedFinal = kept.filter((finding) => !finding.inline).slice(0, 3);

  const existing = await api(`/pulls/${job.pr}/comments?per_page=100`).catch(() => []);
  const posted = new Set(
    (existing || [])
      .map((comment) =>
        typeof comment.body === "string"
          ? /<!-- ai-review:[0-9a-f]{10} -->/.exec(comment.body)?.[0]
          : null
      )
      .filter(Boolean)
  );

  const comments = [];
  for (const finding of finalFindings) {
    const marker = `<!-- ai-review:${await sha1Hex(`${finding.file}|${norm(finding.quote)}`, 10)} -->`;
    if (posted.has(marker)) continue;
    comments.push({
      path: finding.file,
      line: finding.line,
      side: "RIGHT",
      body: [
        `${SEVERITY[finding.severity] || "**Should fix**"} ${finding.claim}`,
        finding.why ? `\n**Why it matters:** ${finding.why}` : "",
        finding.fix ? `\n**Fix:** ${finding.fix}` : "",
        `\n${marker}`,
      ]
        .filter(Boolean)
        .join(""),
    });
  }

  const summary = buildSummary({
    reviewed: reviewable.length,
    skipped,
    posted: comments.length,
    moved: movedFinal,
    sha: headSha,
    model: runtime.model,
  });
  await postReview(api, job.pr, headSha, summary, comments);

  return JSON.stringify({
    candidates: candidates.length,
    verified: verified.length,
    moved: moved.length,
    kept: kept.length,
    posted: comments.length,
    raw: String(rawAnswer).slice(0, 900),
    judge: String(judgeRaw || "").slice(0, 400),
  });
}

async function ghFetch(token, path, init = {}) {
  const res = await fetch(GH + path, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "Content-Type": "application/json",
      "User-Agent": "ai-pr-bot",
      ...(init.headers || {}),
    },
  });
  const text = await res.text();
  if (!res.ok) {
    const error = new Error(
      `GitHub ${init.method || "GET"} ${path} -> ${res.status}: ${text.slice(0, 300)}`
    );
    error.status = res.status;
    throw error;
  }
  return text ? JSON.parse(text) : null;
}

async function postReview(api, prNumber, headSha, body, comments) {
  const payload = { commit_id: headSha, event: "COMMENT", body, comments };
  try {
    await api(`/pulls/${prNumber}/reviews`, { method: "POST", body: JSON.stringify(payload) });
  } catch (error) {
    if (error.status !== 422 || comments.length === 0) throw error;
    await api(`/pulls/${prNumber}/reviews`, {
      method: "POST",
      body: JSON.stringify({
        commit_id: headSha,
        event: "COMMENT",
        body: `${body}\n\n> Inline comments were rejected by GitHub for this diff, so they are omitted.`,
        comments: [],
      }),
    });
  }
}

async function llmChat(env, runtime, messages, { temperature = 0.1, maxTokens = 4000 } = {}) {
  const base = String(runtime.baseUrl || "").replace(/\/+$/, "");
  const payload = {
    model: runtime.model,
    messages,
    temperature,
    max_tokens: maxTokens,
  };
  const reasoning = String(runtime.reasoning || "").trim();
  if (reasoning) payload.reasoning_effort = reasoning;

  const send = async (body) => {
    const res = await fetch(`${base}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${runtime.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
    return { res, text: await res.text() };
  };

  let { res, text } = await send(payload);
  if (!res.ok && res.status === 400 && /reasoning/i.test(text) && payload.reasoning_effort) {
    delete payload.reasoning_effort;
    ({ res, text } = await send(payload));
  }
  if (!res.ok) throw new Error(`LLM ${res.status}: ${text.slice(0, 300)}`);

  const data = JSON.parse(text);
  return data?.choices?.[0]?.message?.content || "";
}

const ask = (env, runtime, messages, opts) => llmChat(env, runtime, messages, opts);

const REVIEWER_SYSTEM = `You are a senior engineer reviewing a pull request. You are paid to find REAL defects, not to comment.

Report ONLY:
- logic errors and wrong conditions
- edge cases that actually break (empty, null, undefined, 0, huge input)
- race conditions, missing awaits, unhandled rejections
- security problems (injection, authz checks, leaked secrets, unsafe parsing)
- broken error handling and failure paths
- data loss, wrong migrations, backward-incompatible API changes

NEVER report:
- style, naming, formatting, import order, missing comments
- "consider adding", "you might want to", speculative suggestions
- missing tests as a general opinion
- anything a linter or the TypeScript compiler already catches
- things defined elsewhere that you simply did not see (check the full files provided first)

If you are not certain the bug is real, do not report it. An empty array is the correct answer for most PRs.

Return ONLY a JSON array, no prose and no markdown fences.
Each item:
{"file":"<path exactly as in the diff>","line":<line number in the NEW file>,"quote":"<the exact code on that line>","severity":"blocker|should-fix|nit","claim":"<what is wrong, one sentence>","why":"<why it matters>","fix":"<concrete fix>"}

Return at most ${MAX_FINDINGS} items.`;

const JUDGE_SYSTEM = `You are a strict but fair verifier. For each candidate finding, decide if it reports a real defect.

KEEP when you can name (a) a concrete input the function's own signature allows, and (b) the objectively wrong result that input produces: NaN, undefined, a crash, a wrong value, a leaked secret, data loss. Standard JavaScript semantics count as proof - you do NOT need a written contract to know that dividing by zero yields NaN, that reading a property of undefined throws, or that an unawaited promise is not a value.

DROP when:
- the quoted code already guards the case
- the finding is style, naming, formatting, or a preference
- the claimed mechanism is not in the quoted line
- the scenario needs an input the code cannot receive, or the harm is speculative

Answer ONLY with a JSON array: [{"i":<index>,"keep":true|false,"reason":"<short>"}]`;

const norm = (value) => String(value || "").replace(/\s+/g, " ").trim();
const truncate = (value, limit) =>
  value.length <= limit ? value : value.slice(0, limit) + "\n... [truncated]";

function parseJsonArray(text) {
  if (!text) return null;
  const start = text.indexOf("[");
  const end = text.lastIndexOf("]");
  if (start === -1 || end <= start) return null;
  try {
    const value = JSON.parse(text.slice(start, end + 1));
    return Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

async function sha1Hex(value, length) {
  const digest = await crypto.subtle.digest("SHA-1", enc.encode(value));
  const hex = [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  return length ? hex.slice(0, length) : hex;
}

function validNewLines(patch) {
  const lines = new Set();
  if (!patch) return lines;
  let newLine = 0;
  for (const raw of patch.split("\n")) {
    const head = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
    if (head) {
      newLine = Number(head[1]);
      continue;
    }
    if (raw.startsWith("+++") || raw.startsWith("---")) continue;
    if (raw.startsWith("+") || raw.startsWith(" ")) {
      lines.add(newLine);
      newLine += 1;
    }
  }
  return lines;
}

function buildSummary({ reviewed, skipped, posted, moved, sha, model }) {
  const parts = ["## AI review", ""];
  parts.push(`Reviewed **${reviewed}** changed file(s) and posted **${posted}** inline comment(s).`);
  if (posted === 0) parts.push("", "_No high-confidence issues found._");
  if (moved.length > 0) {
    parts.push("", "**Not anchored to a diff line** (mentioned here instead):");
    for (const finding of moved) {
      parts.push(`- \`${finding.file}\`${finding.line ? `:${finding.line}` : ""} - ${finding.claim}`);
    }
  }
  if (skipped.length > 0) {
    parts.push(
      "",
      "<details><summary>Skipped</summary>",
      "",
      ...skipped.map((item) => `- ${item}`),
      "",
      "</details>"
    );
  }
  parts.push(
    "",
    `<sub>Generated by an automated review with \`${model}\`. The model can be wrong - verify before acting. ${sha.slice(0, 7)}</sub>`
  );
  return parts.join("\n");
}
