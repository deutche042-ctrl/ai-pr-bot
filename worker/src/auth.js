const COOKIE_NAME = "__Host-ai_pr_admin";
const SESSION_SECONDS = 60 * 60;
const encoder = new TextEncoder();

export async function isAuthenticated(request, env) {
  const token = parseCookies(request.headers.get("Cookie") || "").get(COOKIE_NAME);
  if (!token) return false;

  try {
    return await verifySession(env, token);
  } catch {
    return false;
  }
}

export async function createLoginResponse(request, env, password) {
  const clientKey = await loginAttemptKey(request);
  const limit = await getLoginLimit(env, clientKey);
  if (limit.blocked) {
    return { ok: false, status: 429, message: "Too many attempts. Try again later." };
  }

  const valid = await timingSafeStringEqual(password, env.DASHBOARD_PASSWORD || "");
  if (!valid) {
    await recordLoginFailure(env, clientKey);
    return { ok: false, status: 401, message: "That password is not correct." };
  }

  await clearLoginFailures(env, clientKey);
  const token = await createSession(env);
  return { ok: true, cookie: sessionCookie(token) };
}

export function clearSessionCookie() {
  return `${COOKIE_NAME}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`;
}

export async function loginAttemptKey(request) {
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  const agent = request.headers.get("User-Agent") || "unknown";
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(`${ip}|${agent}`));
  return bytesToHex(new Uint8Array(digest));
}

export async function isSameOrigin(request, url) {
  const origin = request.headers.get("Origin");
  if (origin) {
    if (origin === "null") return true;
    return origin === url.origin;
  }

  const referer = request.headers.get("Referer");
  if (!referer) return true;
  try {
    return new URL(referer).origin === url.origin;
  } catch {
    return false;
  }
}

export async function timingSafeStringEqual(provided, expected) {
  const [left, right] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(String(provided || ""))),
    crypto.subtle.digest("SHA-256", encoder.encode(String(expected || ""))),
  ]);
  return crypto.subtle.timingSafeEqual(left, right);
}

async function createSession(env) {
  if (!env.SESSION_SECRET) throw new Error("Dashboard session secret is not configured.");
  const now = Math.floor(Date.now() / 1000);
  const payload = {
    iat: now,
    exp: now + SESSION_SECONDS,
    jti: crypto.randomUUID(),
  };
  const encoded = bytesToBase64Url(encoder.encode(JSON.stringify(payload)));
  const signature = await hmac(env.SESSION_SECRET, encoded);
  return `${encoded}.${bytesToBase64Url(signature)}`;
}

async function verifySession(env, token) {
  if (!env.SESSION_SECRET) return false;
  const separator = token.indexOf(".");
  if (separator <= 0) return false;

  const encoded = token.slice(0, separator);
  const suppliedSignature = base64UrlToBytes(token.slice(separator + 1));
  const key = await hmacKey(env.SESSION_SECRET);
  const valid = await crypto.subtle.verify(
    "HMAC",
    key,
    suppliedSignature,
    encoder.encode(encoded)
  );
  if (!valid) return false;

  const payload = JSON.parse(new TextDecoder().decode(base64UrlToBytes(encoded)));
  return Number(payload.exp || 0) > Math.floor(Date.now() / 1000);
}

async function hmac(secret, text) {
  const key = await hmacKey(secret);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(text)));
}

async function hmacKey(secret) {
  return crypto.subtle.importKey(
    "raw",
    encoder.encode(String(secret)),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"]
  );
}

async function getLoginLimit(env, key) {
  try {
    const row = await env.DB.prepare(
      `SELECT failures, blocked_until FROM login_attempts WHERE key = ?`
    )
      .bind(key)
      .first();
    if (!row || !row.blocked_until) return { blocked: false };
    return { blocked: sqliteTime(row.blocked_until) > Date.now() };
  } catch {
    return { blocked: false };
  }
}

async function recordLoginFailure(env, key) {
  const now = new Date();
  const row = await env.DB.prepare(
    `SELECT failures FROM login_attempts WHERE key = ?`
  )
    .bind(key)
    .first()
    .catch(() => null);
  const failures = Number(row?.failures || 0) + 1;
  const blockedUntil = failures >= 5
    ? new Date(now.getTime() + 15 * 60 * 1000).toISOString().slice(0, 19).replace("T", " ")
    : null;

  await env.DB.prepare(
    `INSERT INTO login_attempts (key, failures, blocked_until, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT (key) DO UPDATE SET
       failures = excluded.failures,
       blocked_until = excluded.blocked_until,
       updated_at = excluded.updated_at`
  )
    .bind(key, failures, blockedUntil, now.toISOString().slice(0, 19).replace("T", " "))
    .run();
}

async function clearLoginFailures(env, key) {
  await env.DB.prepare("DELETE FROM login_attempts WHERE key = ?").bind(key).run().catch(() => {});
}

function sessionCookie(token) {
  return `${COOKIE_NAME}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${SESSION_SECONDS}`;
}

function parseCookies(header) {
  return new Map(
    String(header || "")
      .split(";")
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => {
        const index = part.indexOf("=");
        return index === -1 ? [part, ""] : [part.slice(0, index), part.slice(index + 1)];
      })
  );
}

function sqliteTime(value) {
  return Date.parse(`${String(value).replace(" ", "T")}Z`);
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

function bytesToHex(bytes) {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
