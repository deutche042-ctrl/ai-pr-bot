export function appMention(login) {
  return String(login || "").replace(/\[bot\]$/i, "");
}

export function parseAutoReviewRepos(value) {
  return new Set(
    String(value || "")
      .split(",")
      .map((repo) => repo.trim().toLowerCase())
      .filter(Boolean)
  );
}

export function shouldAutoReview(value, repoFullName) {
  return parseAutoReviewRepos(value).has(String(repoFullName || "").toLowerCase());
}

export function isReviewerRequest(reviewer, appLogin) {
  const requested = String(reviewer?.login || "").toLowerCase();
  if (!requested) return false;

  const login = String(appLogin || "").toLowerCase();
  const mention = appMention(login).toLowerCase();
  return requested === login || requested === mention || requested === `${mention}[bot]`;
}

export function isManualReviewCommand(body, appLogin) {
  const text = String(body || "");
  if (!text) return false;

  if (/(^|\s)\/ai-review(?:\s|$)/i.test(text)) return true;

  const mention = appMention(appLogin).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (!mention) return false;

  return new RegExp(`(^|\\s)@${mention}(?:\\s+review)?(?:\\s|$)`, "i").test(text);
}

export function isWritePermission(permission) {
  return ["admin", "maintain", "write"].includes(String(permission || "").toLowerCase());
}

