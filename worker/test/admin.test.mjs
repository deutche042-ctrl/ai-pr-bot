import assert from "node:assert/strict";
import test from "node:test";

import { isSameOrigin } from "../src/auth.js";
import { validateRepoName } from "../src/config.js";

const url = new URL("https://ai-pr-bot.deutche042.workers.dev/login");

test("browser form posts with a null Origin are accepted", async () => {
  const request = new Request(url, { method: "POST", headers: { Origin: "null" } });
  assert.equal(await isSameOrigin(request, url), true);
});

test("cross-site origins are rejected", async () => {
  const request = new Request(url, {
    method: "POST",
    headers: { Origin: "https://example.com" },
  });
  assert.equal(await isSameOrigin(request, url), false);
});

test("repository policy names are normalized and validated", () => {
  assert.equal(validateRepoName("Deutche042-Ctrl/AI-PR-Bot"), "deutche042-ctrl/ai-pr-bot");
  assert.throws(() => validateRepoName("not-a-repo"), /Invalid repository/);
});
