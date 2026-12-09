const GH = "https://api.github.com";
const encoder = new TextEncoder();

export async function appJwt(env) {
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(encoder.encode(JSON.stringify({ alg: "RS256", typ: "JWT" })));
  const payload = b64url(
    encoder.encode(JSON.stringify({ iat: now - 60, exp: now + 540, iss: String(env.GITHUB_APP_ID) }))
  );
  const key = await importPrivateKey(env.GITHUB_PRIVATE_KEY);
  const signature = await crypto.subtle.sign(
    { name: "RSASSA-PKCS1-v1_5" },
    key,
    encoder.encode(`${header}.${payload}`)
  );
  return `${header}.${payload}.${b64url(signature)}`;
}

export async function resolveInstallation(env, repoFullName) {
  const jwt = await appJwt(env);
  const res = await fetch(`${GH}/repos/${repoFullName}/installation`, {
    headers: appHeaders(jwt),
  });
  if (!res.ok) return 0;
  const data = await res.json();
  return data.id || 0;
}

export async function installationToken(env, installationId) {
  const jwt = await appJwt(env);
  const res = await fetch(`${GH}/app/installations/${installationId}/access_tokens`, {
    method: "POST",
    headers: appHeaders(jwt),
  });
  if (!res.ok) {
    throw new Error(`installation token failed: ${res.status} ${await res.text()}`);
  }
  const data = await res.json();
  return data.token;
}

export async function ghFetch(token, path, init = {}) {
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

export async function listInstallationRepositories(env) {
  const jwt = await appJwt(env);
  const installations = [];

  for (let page = 1; page <= 10; page++) {
    const res = await fetch(`${GH}/app/installations?per_page=100&page=${page}`, {
      headers: appHeaders(jwt),
    });
    if (!res.ok) {
      throw new Error(`installation list failed: ${res.status} ${await res.text()}`);
    }
    const batch = await res.json();
    installations.push(...batch);
    if (batch.length < 100) break;
  }

  const repositories = [];
  for (const installation of installations) {
    const token = await installationToken(env, installation.id);
    for (let page = 1; page <= 10; page++) {
      const data = await ghFetch(
        token,
        `/installation/repositories?per_page=100&page=${page}`
      );
      const batch = data?.repositories || [];
      for (const repo of batch) {
        repositories.push({
          fullName: repo.full_name,
          private: Boolean(repo.private),
          archived: Boolean(repo.archived),
          defaultBranch: repo.default_branch || "",
          updatedAt: repo.updated_at || "",
          htmlUrl: repo.html_url || "",
          installationId: installation.id,
        });
      }
      if (batch.length < 100) break;
    }
  }

  const unique = new Map(repositories.map((repo) => [repo.fullName, repo]));
  return [...unique.values()].sort((a, b) =>
    String(b.updatedAt).localeCompare(String(a.updatedAt))
  );
}

async function importPrivateKey(pem) {
  const body = String(pem)
    .replace(/-----BEGIN PRIVATE KEY-----/, "")
    .replace(/-----END PRIVATE KEY-----/, "")
    .replace(/\\n/g, "\n")
    .replace(/\s+/g, "");
  const der = Uint8Array.from(atob(body), (char) => char.charCodeAt(0));
  return crypto.subtle.importKey(
    "pkcs8",
    der,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"]
  );
}

function appHeaders(jwt) {
  return {
    Authorization: `Bearer ${jwt}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "ai-pr-bot",
  };
}

function b64url(bytes) {
  return btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}
