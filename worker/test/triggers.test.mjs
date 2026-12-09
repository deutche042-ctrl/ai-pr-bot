import assert from "node:assert/strict";
import test from "node:test";

import {
  isManualReviewCommand,
  isReviewerRequest,
  isWritePermission,
  parseAutoReviewRepos,
  shouldAutoReview,
} from "../src/triggers.js";

const LOGIN = "ai-pr-reviewer-deutche042[bot]";

test("recognizes slash command", () => {
  assert.equal(isManualReviewCommand("/ai-review", LOGIN), true);
  assert.equal(isManualReviewCommand("please run /ai-review now", LOGIN), true);
});

test("recognizes bot mention with or without review suffix", () => {
  assert.equal(isManualReviewCommand("@ai-pr-reviewer-deutche042 review", LOGIN), true);
  assert.equal(isManualReviewCommand("@ai-pr-reviewer-deutche042", LOGIN), true);
});

test("does not treat arbitrary comments as review requests", () => {
  assert.equal(isManualReviewCommand("looks good to me", LOGIN), false);
  assert.equal(isManualReviewCommand("@some-other-bot review", LOGIN), false);
});

test("recognizes review requests for the configured app", () => {
  assert.equal(isReviewerRequest({ login: LOGIN }, LOGIN), true);
  assert.equal(isReviewerRequest({ login: "ai-pr-reviewer-deutche042" }, LOGIN), true);
  assert.equal(isReviewerRequest({ login: "coderabbitai[bot]" }, LOGIN), false);
});

test("auto-review stays disabled unless the repo is listed", () => {
  const allowlist = "deutche042-ctrl/one, deutche042-ctrl/two";
  assert.equal(parseAutoReviewRepos(allowlist).size, 2);
  assert.equal(shouldAutoReview(allowlist, "deutche042-ctrl/one"), true);
  assert.equal(shouldAutoReview(allowlist, "DEUTCHE042-CTRL/TWO"), true);
  assert.equal(shouldAutoReview(allowlist, "deutche042-ctrl/three"), false);
  assert.equal(shouldAutoReview("", "deutche042-ctrl/one"), false);
});

test("only write-capable users can trigger a paid review", () => {
  assert.equal(isWritePermission("admin"), true);
  assert.equal(isWritePermission("maintain"), true);
  assert.equal(isWritePermission("write"), true);
  assert.equal(isWritePermission("read"), false);
  assert.equal(isWritePermission("triage"), false);
});

