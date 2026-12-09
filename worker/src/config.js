import { listInstallationRepositories } from "./github.js";
import { shouldAutoReview } from "./triggers.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

const DEFAULT_BASE_URL = "https://api.river.ai/v1";
const DEFAULT_MODEL = "deepseek-ai/DeepSeek-V4.1-Flash-1017";
const DEFAULT_REASONING = "high";
const ALLOWED_REASONING = new Set(["low", "medium", "high"]);

export async function getPolicyConfig(env) {
  const rows = await readSettingRows(env);
  return {
    autoReviewRepos: rows.get("auto_review_repos") ?? env.AUTO_REVIEW_REPOS ?? "",
  };
}

export async function getRepoPolicy(env, repoFullName) {
  const repo = validateRepoName(repoFullName);
  const row = await env.DB.prepare(
    `SELECT review_enabled, auto_review FROM repo_settings WHERE repo = ?`
  )
    .bind(repo)
    .first()
    .catch(() => null);

  if (row) {
    return {
      reviewEnabled: Boolean(row.review_enabled),
      autoReview: Boolean(row.auto_review),
    };
  }

  const globalPolicy = await getPolicyConfig(env);
  return {
    reviewEnabled: true,
    autoReview: shouldAutoReview(globalPolicy.autoReviewRepos, repo),
  };
}

export async function saveRepoPolicy(env, input) {
  const repo = validateRepoName(input.repo);
  const reviewEnabled = input.reviewEnabled === true || input.reviewEnabled === "1";
  const autoReview = reviewEnabled && (input.autoReview === true || input.autoReview === "1");

  await env.DB.prepare(
    `INSERT INTO repo_settings (repo, review_enabled, auto_review, updated_at)
     VALUES (?, ?, ?, datetime('now'))
     ON CONFLICT (repo) DO UPDATE SET
       review_enabled = excluded.review_enabled,
       auto_review = excluded.auto_review,
       updated_at = excluded.updated_at`
  )
    .bind(repo, reviewEnabled ? 1 : 0, autoReview ? 1 : 0)
    .run();

  return { repo, reviewEnabled, autoReview };
}

export async function getRuntimeConfig(env) {
  const rows = await readSettingRows(env);
  const encryptedKey = rows.get("llm_api_key_enc") || "";

  return {
    baseUrl: rows.get("llm_base_url") || env.LLM_BASE_URL || DEFAULT_BASE_URL,
    model: rows.get("llm_model") || env.LLM_MODEL || DEFAULT_MODEL,
    reasoning: rows.get("llm_reasoning_effort") ?? env.LLM_REASONING_EFFORT ?? DEFAULT_REASONING,
    autoReviewRepos: rows.get("auto_review_repos") ?? env.AUTO_REVIEW_REPOS ?? "",
    apiKey: encryptedKey ? await decryptSecret(env, encryptedKey) : env.LLM_API_KEY,
  };
}

export async function getAdminSnapshot(env) {
  const rows = await readSettingRows(env);
  const encryptedKey = rows.get("llm_api_key_enc") || "";
  const jobs = await env.DB.prepare(
    `SELECT id, repo, pr, status, attempts, last_error, updated_at
     FROM jobs ORDER BY id DESC LIMIT 5`
  )
    .all()
    .catch(() => ({ results: [] }));

  const counts = await env.DB.prepare(
    `SELECT status, COUNT(*) AS count FROM jobs GROUP BY status`
  )
    .all()
    .catch(() => ({ results: [] }));

  const statusCounts = Object.fromEntries(
    (counts.results || []).map((row) => [row.status, Number(row.count)])
  );

  const policies = await env.DB.prepare(
    `SELECT repo, review_enabled, auto_review, updated_at FROM repo_settings`
  )
    .all()
    .catch(() => ({ results: [] }));
  const policyMap = new Map((policies.results || []).map((row) => [row.repo, row]));
  const fallbackAutoReview = rows.get("auto_review_repos") ?? env.AUTO_REVIEW_REPOS ?? "";

  let repositories = [];
  let repositoryError = "";
  try {
    const connected = await listInstallationRepositories(env);
    repositories = connected.map((repo) => {
      const policy = policyMap.get(repo.fullName);
      return {
        ...repo,
        reviewEnabled: policy ? Boolean(policy.review_enabled) : true,
        autoReview: policy
          ? Boolean(policy.auto_review)
          : shouldAutoReview(fallbackAutoReview, repo.fullName),
        policyUpdatedAt: policy?.updated_at || "",
      };
    });
  } catch (error) {
    repositoryError = error.message || "Could not load connected repositories.";
  }

  const repoSummary = {
    total: repositories.length,
    reviewsEnabled: repositories.filter((repo) => repo.reviewEnabled).length,
    autoReview: repositories.filter((repo) => repo.autoReview).length,
  };

  return {
    baseUrl: rows.get("llm_base_url") || env.LLM_BASE_URL || DEFAULT_BASE_URL,
    model: rows.get("llm_model") || env.LLM_MODEL || DEFAULT_MODEL,
    reasoning: rows.get("llm_reasoning_effort") ?? env.LLM_REASONING_EFFORT ?? DEFAULT_REASONING,
    autoReviewRepos: rows.get("auto_review_repos") ?? env.AUTO_REVIEW_REPOS ?? "",
    apiKeyConfigured: Boolean(encryptedKey || env.LLM_API_KEY),
    apiKeyUpdatedAt: rows.get("llm_api_key_updated_at") || "",
    jobs: jobs.results || [],
    statusCounts,
    repositories,
    repositoryError,
    repoSummary,
  };
}

export async function saveRuntimeConfig(env, input) {
  const baseUrl = validateBaseUrl(input.baseUrl);
  const model = validateModel(input.model);
  const reasoning = validateReasoning(input.reasoning);
  const autoReviewRepos = validateRepoList(input.autoReviewRepos);
  const newApiKey = String(input.apiKey || "").trim();

  if (newApiKey.length > 2_000 || /[\r\n]/.test(newApiKey)) {
    throw new Error("The API key is too long or contains a newline.");
  }

  const now = new Date().toISOString();
  const statements = [
    upsertSetting(env, "llm_base_url", baseUrl, now),
    upsertSetting(env, "llm_model", model, now),
    upsertSetting(env, "llm_reasoning_effort", reasoning, now),
    upsertSetting(env, "auto_review_repos", autoReviewRepos, now),
  ];

  if (newApiKey) {
    statements.push(
      upsertSetting(env, "llm_api_key_enc", await encryptSecret(env, newApiKey), now),
      upsertSetting(env, "llm_api_key_updated_at", now, now)
    );
  }

  await env.DB.batch(statements);
}

export async function testModelConnection(env, input = {}) {
  const stored = await getRuntimeConfig(env);
  const baseUrl = input.baseUrl ? validateBaseUrl(input.baseUrl) : stored.baseUrl;
  const model = input.model ? validateModel(input.model) : stored.model;
  const reasoning = input.reasoning !== undefined
    ? validateReasoning(input.reasoning)
    : stored.reasoning;
  const candidateKey = String(input.apiKey || "").trim();
  const apiKey = candidateKey || stored.apiKey;

  if (!apiKey) throw new Error("No API key is configured.");

  const payload = {
    model,
    messages: [{ role: "user", content: "Reply with exactly OK." }],
    temperature: 0,
    max_tokens: 16,
  };
  if (reasoning) payload.reasoning_effort = reasoning;

  const started = Date.now();
  const send = async (body) => {
    const response = await fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
    return { response, text: await response.text() };
  };

  let { response, text } = await send(payload);
  if (!response.ok && response.status === 400 && /reasoning/i.test(text) && payload.reasoning_effort) {
    delete payload.reasoning_effort;
    ({ response, text } = await send(payload));
  }

  if (!response.ok) {
    const safeText = redactSecret(text, apiKey).slice(0, 500);
    throw new Error(`Provider ${response.status}: ${safeText}`);
  }

  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("The provider returned a non-JSON response.");
  }

  const reply = String(data?.choices?.[0]?.message?.content || "").trim();
  return {
    ok: true,
    model,
    latencyMs: Date.now() - started,
    reply: reply.slice(0, 160),
  };
}

export function validateBaseUrl(value) {
  const text = String(value || "").trim().replace(/\/+$/, "");
  if (!text || text.length > 300) throw new Error("Enter a valid base URL.");

  let url;
  try {
    url = new URL(text);
  } catch {
    throw new Error("The base URL is not valid.");
  }
  if (url.protocol !== "https:") throw new Error("The base URL must use HTTPS.");
  return text;
}

export function validateModel(value) {
  const text = String(value || "").trim();
  if (!text || text.length > 200 || /[\r\n]/.test(text)) {
    throw new Error("Enter a valid model ID.");
  }
  return text;
}

export function validateReasoning(value) {
  const text = String(value || "").trim().toLowerCase();
  if (!text) return "";
  if (!ALLOWED_REASONING.has(text)) {
    throw new Error("Reasoning effort must be low, medium, high, or off.");
  }
  return text;
}

export function validateRepoList(value) {
  const repos = String(value || "")
    .split(/[\s,]+/)
    .map((repo) => repo.trim().toLowerCase())
    .filter(Boolean);

  if (repos.length > 100) throw new Error("The auto-review list is too long.");
  for (const repo of repos) {
    if (!/^[a-z0-9_.-]+\/[a-z0-9_.-]+$/.test(repo)) {
      throw new Error(`Invalid repository: ${repo}`);
    }
  }
  return [...new Set(repos)].join(", ");
}

export function validateRepoName(value) {
  const repo = String(value || "").trim().toLowerCase();
  if (!/^[a-z0-9_.-]+\/[a-z0-9_.-]+$/.test(repo)) {
    throw new Error("Invalid repository name.");
  }
  return repo;
}

async function readSettingRows(env) {
  try {
    const { results } = await env.DB.prepare("SELECT key, value FROM settings").all();
    return new Map((results || []).map((row) => [row.key, row.value]));
  } catch {
    return new Map();
  }
}

function upsertSetting(env, key, value, now) {
  return env.DB.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  ).bind(key, value, now);
}

async function encryptionKey(env) {
  if (!env.CONFIG_ENCRYPTION_KEY) throw new Error("Dashboard encryption is not configured.");
  const raw = base64UrlToBytes(env.CONFIG_ENCRYPTION_KEY);
  if (raw.byteLength !== 32) throw new Error("Dashboard encryption key must be 32 bytes.");
  return crypto.subtle.importKey("raw", raw, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

async function encryptSecret(env, plaintext) {
  const key = await encryptionKey(env);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, encoder.encode(plaintext))
  );
  const combined = new Uint8Array(iv.byteLength + ciphertext.byteLength);
  combined.set(iv);
  combined.set(ciphertext, iv.byteLength);
  return bytesToBase64Url(combined);
}

async function decryptSecret(env, encoded) {
  const key = await encryptionKey(env);
  const combined = base64UrlToBytes(encoded);
  if (combined.byteLength < 29) throw new Error("Stored API key is invalid.");
  const iv = combined.slice(0, 12);
  const ciphertext = combined.slice(12);
  const plaintext = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ciphertext);
  return decoder.decode(plaintext);
}

function redactSecret(text, secret) {
  return secret ? String(text || "").split(secret).join("[redacted]") : String(text || "");
}

function bytesToBase64Url(bytes) {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function base64UrlToBytes(value) {
  const normalized = String(value || "").replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}
