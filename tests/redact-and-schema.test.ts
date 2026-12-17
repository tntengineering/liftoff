import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ITEM_EVALUATION_SCHEMA } from "../src/agent/pipeline.ts";
import { buildSubscriptionSafeEnv } from "../src/cli-runner/executor.ts";
import { validateJsonSchema } from "../src/cli-runner/schema-validator.ts";
import {
  clearRegisteredSecretsForTests,
  registerRuntimeSecrets,
  scanForLeakedSecrets,
  scrubSecrets,
} from "../src/security/redact.ts";

describe("Secret scrubbing and publication gate scanner", () => {
  it("scrubs URL query tokens, API keys, and registered runtime secrets", () => {
    clearRegisteredSecretsForTests();
    registerRuntimeSecrets(["my-super-secret-connector-val"]);

    const dirty = [
      "Webhook URL: https://example.com/hook?token=abcdef1234567890&ok=1",
      "GitHub PAT: ghp_1234567890abcdefghijklmnopqrstuvwx",
      "Connector: my-super-secret-connector-val",
    ].join("\n");

    const cleaned = scrubSecrets(dirty);
    assert.ok(!cleaned.includes("abcdef1234567890"));
    assert.ok(!cleaned.includes("ghp_1234567890"));
    assert.ok(!cleaned.includes("my-super-secret-connector-val"));
    assert.equal(scanForLeakedSecrets(cleaned).length, 0);
    assert.ok(scanForLeakedSecrets(dirty).length >= 3);

    clearRegisteredSecretsForTests();
  });
});

describe("Subscription-safe child environment", () => {
  it("strips ANTHROPIC_API_KEY and OPENAI_API_KEY by default unless ALLOW_API_KEY_BILLING=true", () => {
    const base = {
      PATH: "/usr/bin",
      ANTHROPIC_API_KEY: "sk-ant-api03-test",
      OPENAI_API_KEY: "sk-proj-test",
    };
    const safe = buildSubscriptionSafeEnv(base);
    assert.equal(safe.ANTHROPIC_API_KEY, undefined);
    assert.equal(safe.OPENAI_API_KEY, undefined);

    const optedIn = buildSubscriptionSafeEnv({
      ...base,
      ALLOW_API_KEY_BILLING: "true",
    });
    assert.equal(optedIn.ANTHROPIC_API_KEY, "sk-ant-api03-test");
    assert.equal(optedIn.OPENAI_API_KEY, "sk-proj-test");
  });
});

describe("JSON Schema validator", () => {
  it("accepts valid structured output and reports exact field errors on invalid payloads", () => {
    const valid = {
      id: "sig-1",
      priority: "critical",
      action_required: true,
      owner: "oncall",
      next_step: "Roll back release",
      summary: "5xx spike confirmed.",
      citations: ["ev-1"],
    };
    assert.deepEqual(validateJsonSchema(valid, ITEM_EVALUATION_SCHEMA), []);

    const invalid = {
      ...valid,
      priority: "urgent",
      extra: 123,
    };
    const errors = validateJsonSchema(invalid, ITEM_EVALUATION_SCHEMA);
    assert.ok(errors.some((e) => e.includes("priority")));
    assert.ok(errors.some((e) => e.includes('additional property "extra"')));
  });
});
