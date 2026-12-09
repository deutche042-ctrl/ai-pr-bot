import assert from "node:assert/strict";
import test from "node:test";

import {
  validateBaseUrl,
  validateModel,
  validateReasoning,
  validateRepoList,
} from "../src/config.js";

test("base URL validation requires HTTPS and strips trailing slashes", () => {
  assert.equal(validateBaseUrl("https://api.river.ai/v1///"), "https://api.river.ai/v1");
  assert.throws(() => validateBaseUrl("http://api.river.ai/v1"), /HTTPS/);
  assert.throws(() => validateBaseUrl("not a URL"), /not valid/);
});

test("model validation rejects empty or multiline IDs", () => {
  assert.equal(validateModel("deepseek-ai/DeepSeek-V4.1-Flash-1017"), "deepseek-ai/DeepSeek-V4.1-Flash-1017");
  assert.throws(() => validateModel(""), /valid model/);
  assert.throws(() => validateModel("model\nother"), /valid model/);
});

test("reasoning effort normalizes off and rejects unknown values", () => {
  assert.equal(validateReasoning("HIGH"), "high");
  assert.equal(validateReasoning(""), "");
  assert.throws(() => validateReasoning("maximum"), /low, medium, high, or off/);
});

test("repository allowlist normalizes, deduplicates, and validates", () => {
  assert.equal(
    validateRepoList("deutche042-ctrl/one, DEUTCHE042-CTRL/TWO\ndeutche042-ctrl/one"),
    "deutche042-ctrl/one, deutche042-ctrl/two"
  );
  assert.throws(() => validateRepoList("not-a-repo"), /Invalid repository/);
});
