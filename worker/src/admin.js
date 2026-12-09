import {
  clearSessionCookie,
  createLoginResponse,
  isAuthenticated,
  isSameOrigin,
} from "./auth.js";
import {
  getAdminSnapshot,
  saveRepoPolicy,
  saveRuntimeConfig,
  testModelConnection,
} from "./config.js";

const CSP = [
  "default-src 'none'",
  "style-src 'unsafe-inline'",
  "script-src 'unsafe-inline'",
  "img-src data:",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
].join("; ");

export async function handleAdminRequest(request, env, url) {
  const path = url.pathname;

  if (path === "/favicon.ico") return new Response(null, { status: 204 });

  if (path === "/" && request.method === "GET") {
    if (!(await isAuthenticated(request, env))) {
      return htmlResponse(renderLoginPage());
    }
    const snapshot = await getAdminSnapshot(env);
    const saved = url.searchParams.get("saved");
    const notice = saved
      ? {
          kind: "success",
          text:
            saved === "repos"
              ? "Repository review policy saved."
              : "Runtime settings saved. New reviews will use them.",
        }
      : url.searchParams.get("error")
        ? { kind: "error", text: url.searchParams.get("error").slice(0, 300) }
        : null;
    return htmlResponse(renderDashboard(snapshot, url.origin, notice));
  }

  if (path === "/login" && request.method === "GET") {
    if (await isAuthenticated(request, env)) return redirect("/");
    return htmlResponse(renderLoginPage(url.searchParams.get("error") || ""));
  }

  if (path === "/login" && request.method === "POST") {
    if (!(await isSameOrigin(request, url))) return new Response("Forbidden\n", { status: 403 });
    if (!env.DASHBOARD_PASSWORD || !env.SESSION_SECRET) {
      return htmlResponse(
        renderLoginPage("The dashboard password is not configured yet."),
        503
      );
    }

    const form = await readForm(request);
    if (!form) return new Response("Bad request\n", { status: 400 });

    const result = await createLoginResponse(request, env, form.get("password") || "");
    if (!result.ok) {
      return htmlResponse(renderLoginPage(result.message), result.status);
    }

    return redirect("/", { "Set-Cookie": result.cookie });
  }

  if (path === "/logout" && request.method === "POST") {
    if (!(await isSameOrigin(request, url))) return new Response("Forbidden\n", { status: 403 });
    return redirect("/login", { "Set-Cookie": clearSessionCookie() });
  }

  if (path === "/settings" && request.method === "POST") {
    if (!(await isAuthenticated(request, env))) return redirect("/login");
    if (!(await isSameOrigin(request, url))) return new Response("Forbidden\n", { status: 403 });

    const form = await readForm(request);
    if (!form) return new Response("Bad request\n", { status: 400 });

    try {
      await saveRuntimeConfig(env, {
        baseUrl: form.get("baseUrl") || "",
        model: form.get("model") || "",
        reasoning: form.get("reasoning") || "",
        autoReviewRepos: form.get("autoReviewRepos") || "",
        apiKey: form.get("apiKey") || "",
      });
      return redirect("/?saved=1");
    } catch (error) {
      return redirect(`/?error=${encodeURIComponent(error.message || "Could not save settings.")}`);
    }
  }

  if (path === "/repos/policy" && request.method === "POST") {
    if (!(await isAuthenticated(request, env))) return redirect("/login");
    if (!(await isSameOrigin(request, url))) return new Response("Forbidden\n", { status: 403 });

    const form = await readForm(request);
    if (!form) return new Response("Bad request\n", { status: 400 });

    try {
      await saveRepoPolicy(env, {
        repo: form.get("repo") || "",
        reviewEnabled: form.get("reviewEnabled") === "1",
        autoReview: form.get("autoReview") === "1",
      });
      return redirect("/?saved=repos");
    } catch (error) {
      return redirect(`/?error=${encodeURIComponent(error.message || "Could not save repository policy.")}`);
    }
  }

  if (path === "/admin/test" && request.method === "POST") {
    if (!(await isAuthenticated(request, env))) return jsonResponse({ error: "Unauthorized" }, 401);
    if (!(await isSameOrigin(request, url))) return jsonResponse({ error: "Forbidden" }, 403);

    try {
      const body = await readJson(request);
      const result = await testModelConnection(env, body);
      return jsonResponse(result);
    } catch (error) {
      return jsonResponse({ error: error.message || "Connection test failed." }, 400);
    }
  }

  if (path === "/" || path === "/login" || path === "/settings" || path === "/repos/policy") {
    return new Response("Method not allowed\n", { status: 405 });
  }

  return null;
}

function renderLoginPage(error = "") {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex, nofollow">
  <title>Sign in | AI PR Reviewer</title>
  <style>${baseStyles()}</style>
</head>
<body class="login-body">
  <main class="login-shell">
    <section class="login-aside" aria-label="Product summary">
      <a class="brand brand-light" href="/">
        <span class="brand-mark">AR</span>
        <span>AI PR Reviewer</span>
      </a>
      <div class="login-message">
        <p class="lede">A quiet reviewer for pull requests that need a closer look.</p>
        <div class="login-status">
          <span class="status-dot status-dot-good" aria-hidden="true"></span>
          <span>Cloudflare Worker online</span>
        </div>
      </div>
      <p class="aside-footnote">Manual reviews by default. Explicit triggers only.</p>
    </section>

    <section class="login-panel" aria-labelledby="login-title">
      <div class="login-form-wrap">
        <div class="section-heading">
          <h1 id="login-title">Open the control desk</h1>
          <p>Enter the dashboard password to inspect and change the live reviewer settings.</p>
        </div>
        ${error ? `<div class="notice notice-error" role="alert">${escapeHtml(error)}</div>` : ""}
        <form method="post" action="/login" class="stack-form">
          <label class="field">
            <span class="field-label">Dashboard password</span>
            <input class="input" type="password" name="password" autocomplete="current-password" required autofocus>
          </label>
          <button class="button button-primary button-wide" type="submit">Sign in</button>
        </form>
        <p class="form-note">Sessions expire after one hour. Repeated failed attempts are rate-limited.</p>
      </div>
    </section>
  </main>
</body>
</html>`;
}

function renderDashboard(snapshot, origin, notice) {
  const failed = Number(snapshot.statusCounts.failed || 0);
  const running = Number(snapshot.statusCounts.running || 0);
  const pending = Number(snapshot.statusCounts.pending || 0);
  const done = Number(snapshot.statusCounts.done || 0);
  const latestJob = snapshot.jobs[0];
  const billingIssue = latestJob && /insufficient_funds|402/i.test(String(latestJob.last_error || ""));
  const healthClass = billingIssue ? "status-dot-warn" : failed > 0 ? "status-dot-warn" : "status-dot-good";
  const healthText = billingIssue
    ? "Provider billing needs attention"
    : pending + running > 0
      ? "Review queue active"
      : "Worker ready";

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex, nofollow">
  <title>Reviewer settings | AI PR Reviewer</title>
  <style>${baseStyles()}</style>
</head>
<body>
  <header class="topbar">
    <a class="brand" href="/">
      <span class="brand-mark">AR</span>
      <span>AI PR Reviewer</span>
    </a>
    <div class="topbar-actions">
      <span class="status-chip"><span class="status-dot ${healthClass}" aria-hidden="true"></span>${healthText}</span>
      <a class="text-link" href="https://github.com/deutche042-ctrl/ai-pr-bot" target="_blank" rel="noreferrer">Repository</a>
      <form method="post" action="/logout">
        <button class="button button-quiet" type="submit">Sign out</button>
      </form>
    </div>
  </header>

  <main class="shell">
    ${notice ? `<div class="notice notice-${notice.kind}" role="${notice.kind === "error" ? "alert" : "status"}">${escapeHtml(notice.text)}</div>` : ""}

    <div class="dashboard-heading">
      <div>
        <h1>Reviewer runtime</h1>
        <p>These values are read from the live Worker configuration and apply to subsequent reviews.</p>
      </div>
      <div class="runtime-stamp">
        <span class="label">Worker</span>
        <code>${escapeHtml(origin.replace(/^https?:\/\//, ""))}</code>
      </div>
    </div>

    <div class="dashboard-grid">
      <section class="settings-sheet" aria-labelledby="settings-title">
        <div class="sheet-heading">
          <div>
            <h2 id="settings-title">Model configuration</h2>
            <p>Update the provider endpoint, model, thinking effort, and review policy in one place.</p>
          </div>
          <span class="mini-badge ${snapshot.apiKeyConfigured ? "mini-badge-good" : "mini-badge-warn"}">
            ${snapshot.apiKeyConfigured ? "API key set" : "API key missing"}
          </span>
        </div>

        <form method="post" action="/settings" class="settings-form" id="settings-form">
          <div class="form-section">
            <div class="form-section-heading">
              <h3>Provider</h3>
              <p>OpenAI-compatible endpoint used by the review pipeline.</p>
            </div>
            <div class="field-grid">
              <label class="field field-wide">
                <span class="field-label">Base URL</span>
                <input class="input mono" type="url" name="baseUrl" value="${escapeHtml(snapshot.baseUrl)}" required>
                <span class="field-help">Must use HTTPS. Trailing slashes are removed.</span>
              </label>
              <label class="field field-wide">
                <span class="field-label">Model ID</span>
                <input class="input mono" type="text" name="model" value="${escapeHtml(snapshot.model)}" required>
              </label>
              <label class="field">
                <span class="field-label">Thinking effort</span>
                <select class="input" name="reasoning">
                  ${reasoningOptions(snapshot.reasoning)}
                </select>
              </label>
              <label class="field">
                <span class="field-label">API key</span>
                <input class="input mono" type="password" name="apiKey" value="" autocomplete="new-password" spellcheck="false" placeholder="${snapshot.apiKeyConfigured ? "Leave blank to keep current key" : "Paste a provider key"}">
                <span class="field-help">Write-only. The current key is never sent back to this page.</span>
              </label>
            </div>
            <div class="key-meta">
              <span>${snapshot.apiKeyConfigured ? "A provider key is configured." : "No provider key is configured."}</span>
              ${snapshot.apiKeyUpdatedAt ? `<span>Last updated ${escapeHtml(snapshot.apiKeyUpdatedAt)} UTC</span>` : ""}
            </div>
          </div>

          <input type="hidden" name="autoReviewRepos" value="${escapeHtml(snapshot.autoReviewRepos)}">

          <div class="form-actions">
            <button class="button button-primary" type="submit">Save settings</button>
            <button class="button button-secondary" type="button" id="test-connection">Test connection</button>
            <span class="test-result" id="test-result" role="status" aria-live="polite"></span>
          </div>
        </form>
      </section>

      <aside class="status-rail" aria-label="Reviewer status">
        <section class="rail-section">
          <h2>Repository policy</h2>
          <div class="policy-line">
            <span class="policy-state">${snapshot.repoSummary.autoReview} auto-reviewing</span>
            <span class="muted">${snapshot.repoSummary.reviewsEnabled} of ${snapshot.repoSummary.total} connected repositories enabled</span>
          </div>
        </section>

        <section class="rail-section">
          <h2>Queue health</h2>
          <dl class="stat-list">
            <div><dt>Done</dt><dd>${done}</dd></div>
            <div><dt>Failed</dt><dd>${failed}</dd></div>
            <div><dt>Pending</dt><dd>${pending}</dd></div>
            <div><dt>Running</dt><dd>${running}</dd></div>
          </dl>
        </section>

        <section class="rail-section">
          <div class="rail-heading">
            <h2>Recent jobs</h2>
            <a class="text-link" href="/health" target="_blank" rel="noreferrer">Health</a>
          </div>
          ${renderJobs(snapshot.jobs)}
        </section>
      </aside>
    </div>

    <section class="repo-sheet" aria-labelledby="repos-title">
      <div class="repo-sheet-heading">
        <div>
          <h2 id="repos-title">Connected repositories</h2>
          <p>Turn reviews off completely, or let a new pull request start a review automatically.</p>
        </div>
        <span class="repo-count">${snapshot.repoSummary.total} repositories</span>
      </div>
      ${
        snapshot.repositoryError
          ? `<div class="notice notice-error repo-notice" role="alert">${escapeHtml(snapshot.repositoryError)}</div>`
          : renderRepositories(snapshot.repositories)
      }
    </section>
  </main>

  <script>
    (() => {
      const button = document.getElementById("test-connection");
      const form = document.getElementById("settings-form");
      const result = document.getElementById("test-result");
      if (!button || !form || !result) return;

      button.addEventListener("click", async () => {
        const data = new FormData(form);
        button.disabled = true;
        button.textContent = "Testing...";
        result.className = "test-result";
        result.textContent = "Calling the provider...";

        try {
          const response = await fetch("/admin/test", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              baseUrl: data.get("baseUrl"),
              model: data.get("model"),
              reasoning: data.get("reasoning"),
              apiKey: data.get("apiKey")
            })
          });
          if (response.status === 401) {
            window.location.href = "/login";
            return;
          }
          const payload = await response.json();
          if (!response.ok) throw new Error(payload.error || "Connection test failed.");
          result.classList.add("test-result-good");
          result.textContent = "Connected in " + payload.latencyMs + " ms. Reply: " + (payload.reply || "OK");
        } catch (error) {
          result.classList.add("test-result-bad");
          result.textContent = error.message || "Connection test failed.";
        } finally {
          button.disabled = false;
          button.textContent = "Test connection";
        }
      });

      document.querySelectorAll(".repo-policy-form").forEach((repoForm) => {
        const reviews = repoForm.querySelector('input[name="reviewEnabled"]');
        const auto = repoForm.querySelector('input[name="autoReview"]');
        if (!reviews || !auto) return;

        const sync = () => {
          auto.disabled = !reviews.checked;
          if (!reviews.checked) auto.checked = false;
        };
        reviews.addEventListener("change", sync);
        sync();
      });
    })();
  </script>
</body>
</html>`;
}

function renderJobs(jobs) {
  if (!jobs.length) {
    return `<div class="empty-state"><strong>No review jobs yet.</strong><span>Request the reviewer on a pull request to start the queue.</span></div>`;
  }

  return `<div class="jobs">
    ${jobs
      .map((job) => {
        const status = String(job.status || "unknown").toLowerCase();
        const error = String(job.last_error || "").trim();
        return `<article class="job-row">
          <div class="job-main">
            <span class="job-repo">${escapeHtml(job.repo)}</span>
            <span class="job-pr">#${escapeHtml(job.pr)}</span>
          </div>
          <div class="job-meta">
            <span class="job-status job-status-${escapeAttribute(status)}">${escapeHtml(status)}</span>
            <time>${escapeHtml(job.updated_at || "")}</time>
          </div>
          ${error ? `<details class="job-error"><summary>Last error</summary><code>${escapeHtml(error.slice(0, 300))}</code></details>` : ""}
        </article>`;
      })
      .join("")}
  </div>`;
}

function renderRepositories(repositories) {
  if (!repositories.length) {
    return `<div class="empty-state"><strong>No connected repositories found.</strong><span>Install the GitHub App on repositories, or set its repository access to all repositories.</span></div>`;
  }

  return `<div class="repo-list">
    ${repositories
      .map((repo) => {
        const meta = [
          repo.private ? "Private" : "Public",
          repo.archived ? "Archived" : "",
          repo.updatedAt ? `Updated ${repo.updatedAt.slice(0, 10)}` : "",
        ]
          .filter(Boolean)
          .join(" · ");
        const href = String(repo.htmlUrl || "").startsWith("https://github.com/")
          ? repo.htmlUrl
          : "#";
        return `<form method="post" action="/repos/policy" class="repo-row repo-policy-form">
          <input type="hidden" name="repo" value="${escapeHtml(repo.fullName)}">
          <div class="repo-identity">
            <a class="repo-name" href="${escapeHtml(href)}" target="_blank" rel="noreferrer">${escapeHtml(repo.fullName)}</a>
            <span class="repo-meta">${escapeHtml(meta)}</span>
          </div>
          <div class="repo-controls">
            <label class="switch">
              <input type="checkbox" name="reviewEnabled" value="1" ${repo.reviewEnabled ? "checked" : ""}>
              <span class="switch-track" aria-hidden="true"></span>
              <span>Reviews enabled</span>
            </label>
            <label class="switch">
              <input type="checkbox" name="autoReview" value="1" ${repo.autoReview ? "checked" : ""} ${repo.reviewEnabled ? "" : "disabled"}>
              <span class="switch-track" aria-hidden="true"></span>
              <span>Auto review</span>
            </label>
            <button class="button button-secondary button-small" type="submit">Save</button>
          </div>
        </form>`;
      })
      .join("")}
  </div>`;
}

function reasoningOptions(current) {
  const options = [
    ["high", "High"],
    ["medium", "Medium"],
    ["low", "Low"],
    ["", "Off"],
  ];
  return options
    .map(
      ([value, label]) =>
        `<option value="${value}" ${String(current || "") === value ? "selected" : ""}>${label}</option>`
    )
    .join("");
}

async function readForm(request) {
  const text = await request.text();
  if (text.length > 20_000) return null;
  return new URLSearchParams(text);
}

async function readJson(request) {
  const text = await request.text();
  if (text.length > 20_000) throw new Error("Request body is too large.");
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    throw new Error("Request body must be valid JSON.");
  }
}

function htmlResponse(body, status = 200) {
  return new Response(body, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Security-Policy": CSP,
      "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
      "Referrer-Policy": "no-referrer",
      "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
    },
  });
}

function jsonResponse(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

function redirect(location, headers = {}) {
  return new Response(null, {
    status: 303,
    headers: {
      Location: location,
      "Cache-Control": "no-store",
      ...headers,
    },
  });
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function escapeAttribute(value) {
  return String(value || "").replace(/[^a-z0-9_-]/gi, "");
}

function baseStyles() {
  return `
    :root {
      color-scheme: light;
      --paper: #f4f1e8;
      --paper-raised: #fbfaf5;
      --ink: #20241f;
      --ink-soft: #5a6059;
      --line: #d7d1c3;
      --line-strong: #b9b1a0;
      --forest: #1f4b3b;
      --forest-strong: #16372c;
      --forest-wash: #e3ebe4;
      --copper: #a35d32;
      --copper-wash: #f3e4d8;
      --danger: #8f2f2b;
      --danger-wash: #f5dfdc;
      --success: #2f6a4f;
      --shadow: 0 18px 50px rgba(40, 34, 22, .10);
      --radius: 12px;
      --font-ui: "Aptos", "Segoe UI Variable Text", "Segoe UI", sans-serif;
      --font-mono: "Cascadia Code", "SFMono-Regular", Consolas, monospace;
    }
    * { box-sizing: border-box; }
    html { min-width: 320px; background: var(--paper); }
    body {
      margin: 0;
      min-height: 100vh;
      color: var(--ink);
      background: var(--paper);
      font: 15px/1.5 var(--font-ui);
      -webkit-font-smoothing: antialiased;
    }
    ::selection { color: var(--paper-raised); background: var(--forest); }
    a { color: inherit; }
    button, input, select, textarea { font: inherit; }
    code, .mono { font-family: var(--font-mono); }
    .brand {
      display: inline-flex;
      align-items: center;
      gap: 10px;
      color: var(--ink);
      text-decoration: none;
      font-weight: 650;
      letter-spacing: -.01em;
    }
    .brand-light { color: #f7f4ea; }
    .brand-mark {
      display: grid;
      place-items: center;
      width: 34px;
      height: 34px;
      border: 1px solid currentColor;
      border-radius: 9px;
      font-size: 11px;
      font-weight: 760;
      letter-spacing: .08em;
    }
    .topbar {
      min-height: 68px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 24px;
      padding: 0 clamp(20px, 4vw, 54px);
      border-bottom: 1px solid var(--line);
      background: rgba(244, 241, 232, .94);
    }
    .topbar-actions { display: flex; align-items: center; gap: 18px; }
    .status-chip {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      color: var(--ink-soft);
      font-size: 13px;
    }
    .status-dot {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      background: var(--line-strong);
      box-shadow: 0 0 0 4px rgba(185, 177, 160, .15);
    }
    .status-dot-good { background: var(--success); box-shadow: 0 0 0 4px rgba(47, 106, 79, .13); }
    .status-dot-warn { background: var(--copper); box-shadow: 0 0 0 4px rgba(163, 93, 50, .13); }
    .text-link {
      color: var(--forest);
      text-decoration: underline;
      text-decoration-thickness: 1px;
      text-underline-offset: 3px;
    }
    .shell { width: min(1180px, calc(100% - 40px)); margin: 0 auto; padding: 54px 0 80px; }
    .dashboard-heading {
      display: flex;
      align-items: flex-end;
      justify-content: space-between;
      gap: 32px;
      margin-bottom: 30px;
    }
    h1, h2, h3, p { margin-top: 0; }
    h1 {
      margin-bottom: 10px;
      font-size: 3.4rem;
      line-height: 1;
      letter-spacing: -.035em;
      font-weight: 670;
    }
    h2 { margin-bottom: 6px; font-size: 1.08rem; letter-spacing: -.015em; }
    h3 { margin-bottom: 4px; font-size: .95rem; }
    .dashboard-heading p, .sheet-heading p, .form-section-heading p { max-width: 64ch; color: var(--ink-soft); }
    .runtime-stamp { min-width: 260px; padding-bottom: 4px; text-align: right; }
    .runtime-stamp .label { display: block; color: var(--ink-soft); font-size: 12px; margin-bottom: 2px; }
    .runtime-stamp code { font-size: 12px; }
    .dashboard-grid { display: grid; grid-template-columns: minmax(0, 1.65fr) minmax(280px, .85fr); gap: 48px; align-items: start; }
    .settings-sheet { background: var(--paper-raised); border: 1px solid var(--line); border-radius: var(--radius); box-shadow: var(--shadow); overflow: hidden; }
    .sheet-heading {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 20px;
      padding: 26px 28px 24px;
      border-bottom: 1px solid var(--line);
    }
    .settings-form { padding: 0 28px; }
    .form-section { padding: 26px 0; border-bottom: 1px solid var(--line); }
    .form-section:last-of-type { border-bottom: 0; }
    .form-section-heading { margin-bottom: 20px; }
    .field-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 18px; }
    .field { display: grid; gap: 7px; align-content: start; }
    .field-wide { grid-column: 1 / -1; }
    .field-label { font-size: 12px; font-weight: 700; letter-spacing: .045em; text-transform: uppercase; }
    .field-help { color: var(--ink-soft); font-size: 12px; line-height: 1.45; }
    .input {
      width: 100%;
      min-height: 44px;
      border: 1px solid var(--line-strong);
      border-radius: 9px;
      padding: 10px 12px;
      color: var(--ink);
      background: #fffefb;
      outline: none;
      transition: border-color 160ms ease, box-shadow 160ms ease, background 160ms ease;
    }
    .input:hover { border-color: #928b7c; }
    .input:focus { border-color: var(--forest); box-shadow: 0 0 0 3px rgba(31, 75, 59, .14); background: white; }
    .input:disabled { cursor: not-allowed; opacity: .55; background: var(--paper); }
    .textarea { min-height: 98px; resize: vertical; line-height: 1.55; }
    .form-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 10px; padding: 22px 0 26px; }
    .button {
      min-height: 40px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 8px;
      border: 1px solid transparent;
      border-radius: 9px;
      padding: 9px 15px;
      cursor: pointer;
      font-weight: 650;
      transition: background 160ms ease, border-color 160ms ease, color 160ms ease, transform 160ms ease;
    }
    .button:active { transform: translateY(1px); }
    .button:focus-visible, .text-link:focus-visible, summary:focus-visible { outline: 3px solid rgba(31, 75, 59, .45); outline-offset: 3px; }
    .button:disabled { cursor: wait; opacity: .58; }
    .button-primary { color: white; background: var(--forest); }
    .button-primary:hover { background: var(--forest-strong); }
    .button-secondary { color: var(--forest); border-color: var(--forest); background: transparent; }
    .button-secondary:hover { background: var(--forest-wash); }
    .button-quiet { min-height: 34px; color: var(--ink-soft); background: transparent; }
    .button-quiet:hover { color: var(--ink); background: var(--paper); }
    .button-wide { width: 100%; }
    .test-result { min-height: 20px; color: var(--ink-soft); font-size: 13px; }
    .test-result-good { color: var(--success); }
    .test-result-bad { color: var(--danger); }
    .key-meta { display: flex; justify-content: space-between; gap: 16px; margin-top: 12px; color: var(--ink-soft); font-size: 12px; }
    .mini-badge, .job-status {
      display: inline-flex;
      align-items: center;
      border-radius: 999px;
      padding: 4px 9px;
      font-size: 11px;
      font-weight: 700;
      letter-spacing: .03em;
      text-transform: uppercase;
      white-space: nowrap;
    }
    .mini-badge-good { color: var(--success); background: var(--forest-wash); }
    .mini-badge-warn { color: var(--copper); background: var(--copper-wash); }
    .status-rail { display: grid; gap: 26px; }
    .rail-section { border-top: 1px solid var(--line-strong); padding-top: 18px; }
    .rail-section h2 { font-size: 13px; letter-spacing: .06em; text-transform: uppercase; }
    .rail-heading { display: flex; justify-content: space-between; align-items: baseline; gap: 16px; }
    .policy-line { display: grid; gap: 2px; }
    .policy-state { color: var(--forest); font-weight: 700; }
    .muted { color: var(--ink-soft); font-size: 13px; }
    .stat-list { display: grid; grid-template-columns: 1fr 1fr; gap: 0; margin: 12px 0 0; }
    .stat-list div { padding: 10px 0; border-top: 1px solid var(--line); }
    .stat-list div:nth-child(-n+2) { border-top: 0; }
    .stat-list dt { color: var(--ink-soft); font-size: 12px; }
    .stat-list dd { margin: 2px 0 0; font-family: var(--font-mono); font-size: 20px; }
    .jobs { display: grid; gap: 0; margin-top: 8px; }
    .job-row { padding: 12px 0; border-top: 1px solid var(--line); }
    .job-main, .job-meta { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
    .job-repo { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; font-weight: 650; }
    .job-pr { color: var(--ink-soft); font-family: var(--font-mono); font-size: 12px; }
    .job-meta { margin-top: 5px; color: var(--ink-soft); font-size: 11px; }
    .job-status-done { color: var(--success); background: var(--forest-wash); }
    .job-status-failed { color: var(--danger); background: var(--danger-wash); }
    .job-status-cancelled { color: var(--ink-soft); background: var(--paper); }
    .job-status-pending, .job-status-running { color: var(--copper); background: var(--copper-wash); }
    .job-error { margin-top: 8px; color: var(--ink-soft); font-size: 12px; }
    .job-error summary { cursor: pointer; }
    .job-error code { display: block; margin-top: 6px; white-space: pre-wrap; word-break: break-word; }
    .empty-state { display: grid; gap: 4px; padding: 16px 0; color: var(--ink-soft); font-size: 13px; }
    .empty-state strong { color: var(--ink); }
    .repo-sheet { margin-top: 48px; border-top: 1px solid var(--line-strong); padding-top: 26px; }
    .repo-sheet-heading { display: flex; align-items: flex-end; justify-content: space-between; gap: 24px; margin-bottom: 18px; }
    .repo-sheet-heading p { max-width: 64ch; margin: 0; color: var(--ink-soft); }
    .repo-count { color: var(--ink-soft); font-family: var(--font-mono); font-size: 12px; white-space: nowrap; }
    .repo-list { border-top: 1px solid var(--line); }
    .repo-row {
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto;
      align-items: center;
      gap: 24px;
      padding: 15px 0;
      border-bottom: 1px solid var(--line);
    }
    .repo-identity { min-width: 0; display: grid; gap: 3px; }
    .repo-name { overflow: hidden; color: var(--forest); text-overflow: ellipsis; white-space: nowrap; font-size: 13px; font-weight: 700; text-underline-offset: 3px; }
    .repo-meta { color: var(--ink-soft); font-size: 11px; }
    .repo-controls { display: flex; align-items: center; justify-content: flex-end; flex-wrap: wrap; gap: 16px; }
    .switch { position: relative; display: inline-flex; align-items: center; gap: 8px; cursor: pointer; color: var(--ink-soft); font-size: 12px; white-space: nowrap; }
    .switch input { position: absolute; width: 1px; height: 1px; opacity: 0; }
    .switch-track {
      position: relative;
      width: 34px;
      height: 20px;
      flex: 0 0 auto;
      border: 1px solid var(--line-strong);
      border-radius: 999px;
      background: #fffefb;
      transition: background 160ms ease, border-color 160ms ease;
    }
    .switch-track::after {
      content: "";
      position: absolute;
      top: 3px;
      left: 3px;
      width: 12px;
      height: 12px;
      border-radius: 50%;
      background: var(--line-strong);
      transition: transform 160ms ease, background 160ms ease;
    }
    .switch input:checked + .switch-track { border-color: var(--forest); background: var(--forest); }
    .switch input:checked + .switch-track::after { transform: translateX(14px); background: white; }
    .switch input:focus-visible + .switch-track { outline: 3px solid rgba(31, 75, 59, .35); outline-offset: 3px; }
    .switch input:disabled + .switch-track { opacity: .4; }
    .switch input:disabled ~ span:last-child { opacity: .5; }
    .button-small { min-height: 32px; padding: 5px 11px; font-size: 12px; }
    .repo-notice { margin-top: 18px; }
    .notice { margin-bottom: 22px; border: 1px solid var(--line-strong); border-radius: 9px; padding: 12px 14px; font-size: 13px; }
    .notice-success { color: var(--success); background: var(--forest-wash); border-color: #b9d0c0; }
    .notice-error { color: var(--danger); background: var(--danger-wash); border-color: #dfbbb6; }
    .login-body { background: var(--forest-strong); }
    .login-shell { min-height: 100vh; display: grid; grid-template-columns: minmax(340px, .9fr) minmax(420px, 1.1fr); }
    .login-aside { display: flex; flex-direction: column; justify-content: space-between; padding: clamp(28px, 5vw, 60px); color: #f7f4ea; background: var(--forest-strong); }
    .login-message { max-width: 34rem; }
    .lede { font-size: 4rem; line-height: .98; letter-spacing: -.045em; font-weight: 630; }
    .login-status { display: flex; align-items: center; gap: 10px; margin-top: 30px; color: #cbd9cf; font-size: 13px; }
    .aside-footnote { margin: 0; color: #adc2b5; font-size: 12px; }
    .login-panel { display: grid; place-items: center; padding: 40px; background: var(--paper); }
    .login-form-wrap { width: min(430px, 100%); }
    .section-heading { margin-bottom: 26px; }
    .section-heading h1 { font-size: 2.8rem; }
    .section-heading p { color: var(--ink-soft); max-width: 42ch; }
    .stack-form { display: grid; gap: 18px; }
    .form-note { margin: 18px 0 0; color: var(--ink-soft); font-size: 12px; }
    @media (max-width: 900px) {
      .dashboard-grid { grid-template-columns: 1fr; gap: 36px; }
      .status-rail { grid-template-columns: 1fr 1fr; }
      .status-rail .rail-section:last-child { grid-column: 1 / -1; }
      .repo-row { grid-template-columns: 1fr; gap: 12px; }
      .repo-controls { justify-content: flex-start; }
      .repo-sheet-heading { align-items: flex-start; flex-direction: column; gap: 8px; }
    }
    @media (max-width: 720px) {
      .topbar { align-items: flex-start; padding-top: 16px; padding-bottom: 16px; }
      .topbar, .topbar-actions, .dashboard-heading { flex-direction: column; }
      .topbar-actions { gap: 10px; align-items: flex-start; }
      .shell { width: min(100% - 28px, 680px); padding-top: 34px; }
      h1 { font-size: 2.55rem; }
      .dashboard-heading { align-items: flex-start; }
      .runtime-stamp { text-align: left; }
      .field-grid, .status-rail { grid-template-columns: 1fr; }
      .status-rail .rail-section:last-child { grid-column: auto; }
      .settings-form, .sheet-heading { padding-left: 20px; padding-right: 20px; }
      .login-shell { grid-template-columns: 1fr; }
      .login-aside { min-height: 280px; }
      .login-panel { padding: 34px 22px 54px; }
      .lede { font-size: 2.55rem; }
      .section-heading h1 { font-size: 2.3rem; }
      .key-meta { flex-direction: column; gap: 4px; }
    }
    @media (max-width: 480px) {
      .mono { font-size: 12px; }
    }
    @media (prefers-reduced-motion: reduce) {
      *, *::before, *::after { scroll-behavior: auto !important; transition-duration: .01ms !important; }
    }
  `;
}
