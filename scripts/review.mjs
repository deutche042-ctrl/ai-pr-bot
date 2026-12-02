#!/usr/bin/env node
/**
 * AI PR reviewer — plain Node (>=20), zero dependencies.
 *
 * Philosophy: precision over recall.
 * A wrong comment is worse than a missed bug, so every finding has to survive:
 *   1. a quote check  (the quoted code must literally exist in the file)
 *   2. a line check   (the line must be inside a diff hunk, or it can't be inline)
 *   3. a judge pass   (a second, sceptical model call says "definitely a bug?")
 * If anything fails or is unknown, we drop the finding instead of posting it.
 */

import { execSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, appendFileSync } from "node:fs";

// ───────────────────────────── config ─────────────────────────────

const GH = "https://api.github.com";
const TOKEN = need("GITHUB_TOKEN");
const REPO = need("GITHUB_REPOSITORY");
const PR = need("PR_NUMBER");
const LLM_KEY = need("LLM_API_KEY");

const LLM_BASE = (process.env.LLM_BASE_URL || "https://api.groq.com/openai/v1").replace(/\/+$/, "");
const LLM_MODEL = process.env.LLM_MODEL || "llama-3.3-70b-versatile";
const FB_BASE = (process.env.LLM_FALLBACK_URL || "").replace(/\/+$/, "");
const FB_MODEL = process.env.LLM_FALLBACK_MODEL || "";
// مستوى التفكير للمزوّدين اللي بيدعموه (river/deepseek: "low" أو "high")
const REASONING = (process.env.LLM_REASONING_EFFORT || "high").trim();

const MAX_FINDINGS = 5;
const MAX_DIFF_CHARS = 60_000;
const MAX_CONTEXT_CHARS = 90_000;
const MAX_TS_OUTPUT = 8_000;
const TSC_TIMEOUT_MS = 120_000;

// ملفات مش بنراجعها: مولّدة، ضخمة، أو مالها معنى بشرى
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
  blocker: "🔴 **Blocker**",
  "should-fix": "🟡 **Should fix**",
  nit: "🔵 **Nit**",
};

function need(name) {
  const v = process.env[name];
  if (!v) throw new Error(`Missing required env: ${name}`);
  return v;
}

// ───────────────────────────── small utils ─────────────────────────────

const norm = (s) => String(s || "").replace(/\s+/g, " ").trim();
const truncate = (s, n) => (s.length <= n ? s : s.slice(0, n) + "\n… [truncated]");

function stepSummary(md) {
  const path = process.env.GITHUB_STEP_SUMMARY;
  if (!path) return;
  try {
    appendFileSync(path, md + "\n", "utf8");
  } catch {
    /* لا شيء */
  }
}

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

// ───────────────────────────── GitHub API ─────────────────────────────

async function gh(path, init = {}) {
  const res = await fetch(GH + path, {
    ...init,
    headers: {
      Authorization: `Bearer ${TOKEN}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "Content-Type": "application/json",
      ...(init.headers || {}),
    },
  });
  const text = await res.text();
  if (!res.ok) {
    const err = new Error(`GitHub ${init.method || "GET"} ${path} -> ${res.status}: ${text.slice(0, 400)}`);
    err.status = res.status;
    throw err;
  }
  return text ? JSON.parse(text) : null;
}

async function listChangedFiles() {
  const all = [];
  for (let page = 1; page <= 10; page++) {
    const batch = await gh(`/repos/${REPO}/pulls/${PR}/files?per_page=100&page=${page}`);
    all.push(...batch);
    if (batch.length < 100) break;
  }
  return all;
}

const contentCache = new Map();

async function fileContent(path, ref) {
  if (contentCache.has(path)) return contentCache.get(path);
  let out = "";
  try {
    const encoded = path.split("/").map(encodeURIComponent).join("/");
    const data = await gh(`/repos/${REPO}/contents/${encoded}?ref=${ref}`);
    if (data && data.content) {
      out = Buffer.from(data.content, data.encoding === "base64" ? "base64" : "utf8").toString("utf8");
    }
  } catch {
    out = ""; // ملف محذوف أو كبير: مفيش محتوى، وبالتالي مفيش quote check
  }
  if (out.length > 60_000) out = out.slice(0, 60_000);
  contentCache.set(path, out);
  return out;
}

// ───────────────────────────── diff parsing ─────────────────────────────

/**
 * بترجّع أرقام السطور الصالحة في النسخة الجديدة من الملف.
 * GitHub بيقبل inline comment بس على سطر ظاهر جوه hunk.
 */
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
    // "-\" و "\" ما بيحركوش عدّاد النسخة الجديدة
  }
  return lines;
}

// ───────────────────────────── LLM ─────────────────────────────

async function llmChat(messages, { base = LLM_BASE, model = LLM_MODEL, temperature = 0.1, maxTokens = 4000 } = {}) {
  const payload = { model, messages, temperature, max_tokens: maxTokens };
  if (REASONING) payload.reasoning_effort = REASONING;

  const send = async (body) => {
    const res = await fetch(`${base}/chat/completions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${LLM_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return { res, text: await res.text() };
  };

  let { res, text } = await send(payload);

  // بعض المزوّدين مش بيقبلوا reasoning_effort: بنشيلها ونجرب تاني بدل ما نفشل
  if (!res.ok && res.status === 400 && /reasoning/i.test(text) && payload.reasoning_effort) {
    delete payload.reasoning_effort;
    ({ res, text } = await send(payload));
  }

  if (!res.ok) {
    const err = new Error(`LLM ${res.status}: ${text.slice(0, 300)}`);
    err.status = res.status;
    throw err;
  }
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(`LLM returned non-JSON response: ${text.slice(0, 300)}`);
  }
  return data?.choices?.[0]?.message?.content || "";
}

async function ask(messages, opts = {}) {
  try {
    return await llmChat(messages, opts);
  } catch (e) {
    if (!FB_BASE) throw e;
    console.error(`Primary model failed (${e.message}); trying fallback`);
    return await llmChat(messages, { ...opts, base: FB_BASE, model: FB_MODEL || opts.model });
  }
}

// ───────────────────────────── prompts ─────────────────────────────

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

const JUDGE_SYSTEM = `You are a strict verifier. For each candidate finding, decide if it is DEFINITELY a real bug.

Be sceptical. Drop the finding if:
- the code already handles it (check the quote and context)
- it depends on an assumption that is not shown in the code
- it is a style, naming, or preference issue
- you cannot point to the exact mechanism that fails

Answer ONLY with a JSON array: [{"i":<index>,"keep":true|false,"reason":"<short>"}]`;

// ───────────────────────────── main ─────────────────────────────

async function main() {
  const pr = await gh(`/repos/${REPO}/pulls/${PR}`);
  const headSha = pr.head.sha;

  if (pr.draft) {
    console.log("Draft PR — skipping.");
    return;
  }

  // 1) الملفات المتغيّرة
  const files = await listChangedFiles();
  const skipped = [];
  const changed = [];

  for (const f of files) {
    if (IGNORE.some((re) => re.test(f.filename))) {
      skipped.push(`${f.filename} (ignored)`);
    } else if (!f.patch) {
      skipped.push(`${f.filename} (binary or too large)`);
    } else {
      changed.push(f);
    }
  }

  if (changed.length === 0) {
    await postReview(pr, headSha, "No reviewable code changes in this PR.", []);
    console.log("Nothing to review.");
    return;
  }

  // 2) الـ diff (بسقف)
  let diffText = "";
  const reviewable = [];
  for (const f of changed) {
    const block = `\n===== ${f.filename} (${f.status}, +${f.additions}/-${f.deletions}) =====\n${f.patch}\n`;
    if (diffText.length + block.length > MAX_DIFF_CHARS) {
      skipped.push(`${f.filename} (diff too large)`);
      continue;
    }
    diffText += block;
    reviewable.push(f);
  }

  // 3) الملفات كاملة بعد التغيير — أكبر ليڤر للدقة
  let contextText = "";
  for (const f of reviewable) {
    if (f.status === "removed") continue;
    const content = await fileContent(f.filename, headSha);
    if (!content) continue;
    const block = `\n===== FULL FILE: ${f.filename} =====\n${content}\n`;
    if (contextText.length + block.length > MAX_CONTEXT_CHARS) {
      skipped.push(`${f.filename} (not sent as full context: too large)`);
      continue;
    }
    contextText += block;
  }

  // 4) أخطاء الـ TypeScript لو المشروع فيه tsconfig
  const tscOut = runTsc(reviewable.map((f) => f.filename));

  // 5) نداء المراجعة
  const userPrompt = [
    `PR: ${pr.title}`,
    pr.body ? `Description:\n${truncate(pr.body, 2000)}` : "",
    `<compiler_errors>\n${tscOut || "(none captured)"}\n</compiler_errors>`,
    `<diff>${diffText}</diff>`,
    `<full_files_after_change>${contextText}</full_files_after_change>`,
    "Return the JSON array now.",
  ]
    .filter(Boolean)
    .join("\n\n");

  const rawAnswer = await ask(
    [
      { role: "system", content: REVIEWER_SYSTEM },
      { role: "user", content: userPrompt },
    ],
    { temperature: 0.1, maxTokens: 3000 }
  );

  const candidates = parseJsonArray(rawAnswer) || [];
  console.log(`Model proposed ${candidates.length} candidate(s).`);
  stepSummary(`## Raw candidates\n\n\`\`\`json\n${truncate(rawAnswer, 6000)}\n\`\`\``);

  // 6) تحقق ميكانيكي: الاقتباس موجود + السطر جوه hunk
  const hunkMap = new Map(reviewable.map((f) => [f.filename, validNewLines(f.patch)]));
  const verified = [];
  const moved = []; // صالحة لكن مش قابلة لتعليق inline

  for (const c of candidates) {
    if (!c || typeof c.file !== "string" || typeof c.claim !== "string") continue;
    const lines = hunkMap.get(c.file);
    if (!lines) continue; // الملف مش من ضمن اللي راجعناها
    const content = await fileContent(c.file, headSha);
    const quote = typeof c.quote === "string" ? c.quote : "";
    if (quote.trim().length < 4) continue;
    if (!norm(content).includes(norm(quote))) continue; // quote مش موجود → مرفوض
    const line = Number(c.line);
    if (Number.isInteger(line) && lines.has(line)) {
      verified.push({ ...c, line });
    } else {
      moved.push({ ...c, line: Number.isInteger(line) ? line : 0 });
    }
  }
  console.log(`${verified.length} passed the quote+line check, ${moved.length} could not be inlined.`);

  // 7) judge pass — الموديل يشوف الشكوك على نفسه
  // بيعدّي عليه الاتنين: اللي هيتعلّق inline واللي هيتكتب في الملخص.
  const checked = [
    ...verified.map((v) => ({ ...v, inline: true })),
    ...moved.map((v) => ({ ...v, inline: false })),
  ];

  let kept = [];
  if (checked.length > 0) {
    const judgeInput = checked.map((v, i) => ({
      i,
      file: v.file,
      line: v.line,
      quote: v.quote,
      claim: v.claim,
      why: v.why,
    }));
    let keepIdx = new Set();
    try {
      const verdictRaw = await ask(
        [
          { role: "system", content: JUDGE_SYSTEM },
          { role: "user", content: JSON.stringify(judgeInput, null, 1) },
        ],
        { temperature: 0, maxTokens: 1500 }
      );
      const verdicts = parseJsonArray(verdictRaw) || [];
      keepIdx = new Set(verdicts.filter((v) => v && v.keep === true).map((v) => Number(v.i)));
    } catch (e) {
      console.error(`Judge pass failed (${e.message}); dropping all findings to stay precise.`);
    }
    kept = checked.filter((_, i) => keepIdx.has(i));
  }

  const finalFindings = kept.filter((v) => v.inline).slice(0, MAX_FINDINGS);
  const movedFinal = kept.filter((v) => !v.inline).slice(0, 3);

  // 8) منع التكرار: علّم كل finding بماركر ثابت
  const existing = await gh(`/repos/${REPO}/pulls/${PR}/comments?per_page=100`).catch(() => []);
  const posted = new Set(
    (existing || [])
      .map((c) => (typeof c.body === "string" ? /<!-- ai-review:[0-9a-f]{10} -->/.exec(c.body)?.[0] : null))
      .filter(Boolean)
  );

  const comments = [];
  for (const f of finalFindings) {
    const marker = `<!-- ai-review:${createHash("sha1").update(`${f.file}|${norm(f.quote)}`).digest("hex").slice(0, 10)} -->`;
    if (posted.has(marker)) continue;
    comments.push({
      path: f.file,
      line: f.line,
      side: "RIGHT",
      body: [
        `${SEVERITY[f.severity] || "🟡 **Should fix**"} ${f.claim}`,
        f.why ? `\n**Why it matters:** ${f.why}` : "",
        f.fix ? `\n**Fix:** ${f.fix}` : "",
        `\n${marker}`,
      ]
        .filter(Boolean)
        .join(""),
    });
  }

  // 9) الملخص
  const summary = buildSummary({ pr, reviewed: reviewable.length, skipped, posted: comments.length, moved: movedFinal });
  await postReview(pr, headSha, summary, comments);

  stepSummary(`\n## Verdict\n\n- reviewed files: ${reviewable.length}\n- inline comments posted: ${comments.length}\n- skipped: ${skipped.length}`);
  console.log(`Done. Posted ${comments.length} inline comment(s) on ${REPO}#${PR}.`);
}

function runTsc(changedFiles) {
  if (!existsSync("tsconfig.json")) return "";
  try {
    const out = execSync("npx --yes tsc --noEmit --pretty false 2>&1", {
      encoding: "utf8",
      timeout: TSC_TIMEOUT_MS,
      maxBuffer: 8 * 1024 * 1024,
    });
    return filterTsc(out, changedFiles);
  } catch (e) {
    // tsc بترجّع exit code غير صفري لما تلاقي أخطاء — ده هو الاستخدام الطبيعي
    return filterTsc(`${e.stdout || ""}${e.stderr || ""}`, changedFiles);
  }
}

function filterTsc(raw, changedFiles) {
  if (!raw) return "";
  const relevant = raw
    .split("\n")
    .filter((line) => changedFiles.some((f) => line.includes(f)))
    .slice(0, 40)
    .join("\n");
  return truncate(relevant, MAX_TS_OUTPUT);
}

function buildSummary({ pr, reviewed, skipped, posted, moved }) {
  const parts = [`## 🤖 AI review`, ""];
  parts.push(`Reviewed **${reviewed}** changed file(s) — posted **${posted}** inline comment(s).`);
  if (posted === 0) {
    parts.push("", "_No high-confidence issues found._");
  }
  if (moved.length > 0) {
    parts.push("", "**Not anchored to a diff line** (mentioned here instead):");
    for (const m of moved.slice(0, 5)) {
      parts.push(`- \`${m.file}\`${m.line ? `:${m.line}` : ""} — ${m.claim}`);
    }
  }
  if (skipped.length > 0) {
    parts.push("", "<details><summary>Skipped</summary>", "", ...skipped.map((s) => `- ${s}`), "", "</details>");
  }
  parts.push(
    "",
    `<sub>Generated by an automated review. The model can be wrong — verify before acting. ${pr.head.sha.slice(0, 7)}</sub>`
  );
  return parts.join("\n");
}

async function postReview(pr, headSha, body, comments) {
  const payload = { commit_id: headSha, event: "COMMENT", body, comments };
  try {
    await gh(`/repos/${REPO}/pulls/${PR}/reviews`, {
      method: "POST",
      body: JSON.stringify(payload),
    });
  } catch (e) {
    if (e.status !== 422 || comments.length === 0) throw e;
    // لو GitHub رفض سطر منهم، انشر الملخص بس
    console.error(`Inline comments rejected (${e.message}); posting the summary only.`);
    await gh(`/repos/${REPO}/pulls/${PR}/reviews`, {
      method: "POST",
      body: JSON.stringify({
        commit_id: headSha,
        event: "COMMENT",
        body: `${body}\n\n> ⚠️ Inline comments were rejected by GitHub for this diff, so they are omitted.`,
        comments: [],
      }),
    });
  }
}

// ───────────────────────────── run ─────────────────────────────

main().catch(async (e) => {
  console.error(e);
  try {
    await gh(`/repos/${REPO}/issues/${PR}/comments`, {
      method: "POST",
      body: JSON.stringify({
        body: `## ⚠️ AI review failed\n\n\`\`\`\n${String(e.message || e).slice(0, 800)}\n\`\`\`\n\nCheck the workflow run logs.`,
      }),
    });
  } catch {
    /* لو حتى التعليق فشل، مش هيحصل حاجة أكتر */
  }
  process.exit(1);
});
