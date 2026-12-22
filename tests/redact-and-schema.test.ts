import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { ITEM_EVALUATION_SCHEMA } from "../src/agent/pipeline.ts";
import { buildSubscriptionSafeEnv, extractJsonFromCliOutput } from "../src/cli-runner/executor.ts";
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
  it("keeps read-only source credentials out of model subprocesses, including when API billing is enabled", () => {
    const keys = ["LIFTOFF_META_READ_TOKEN", "LIFTOFF_HUBSPOT_READ_TOKEN", "LIFTOFF_FEED_TOKEN"];
    const credentials = Object.fromEntries(keys.map(key => [key, key]));
    for (const billing of ["false", "true"]) {
      const child = buildSubscriptionSafeEnv({ ...credentials, ALLOW_API_KEY_BILLING: billing });
      for (const key of keys) assert.equal(Object.hasOwn(child, key), false);
    }
    for (const [file, block] of [
      ["python/liftoff_runtime/cli.py", /if not allow_cp:\s+for k in \(([\s\S]*?)\):/],
      ["cmd/liftoff/main.go", /var strippedControlKeysGo = \[\]string\{([\s\S]*?)\}/],
      ["runtimes/rust/src/main.rs", /const STRIPPED_CONTROL_KEYS:.*?= &\[([\s\S]*?)\];/],
    ] as const) {
      const controlKeys = readFileSync(file, "utf8").match(block)?.[1];
      for (const key of keys) assert.ok(controlKeys?.includes(JSON.stringify(key)), `${file} missing ${key}`);
    }
  });

  it("strips Claude, OpenAI, and Gemini/Vertex API keys by default unless ALLOW_API_KEY_BILLING=true", () => {
    const base = {
      PATH: "/usr/bin",
      ANTHROPIC_API_KEY: "sk-ant-api03-test",
      OPENAI_API_KEY: "sk-proj-test",
      GEMINI_API_KEY: "AIzaSyTestKey1234567890123456789012345",
      GOOGLE_API_KEY: "AIzaSyGoogleKey12345678901234567890123",
      GOOGLE_GENAI_USE_VERTEXAI: "true",
    };
    const safe = buildSubscriptionSafeEnv(base);
    assert.equal(safe.ANTHROPIC_API_KEY, undefined);
    assert.equal(safe.OPENAI_API_KEY, undefined);
    assert.equal(safe.GEMINI_API_KEY, undefined);
    assert.equal(safe.GOOGLE_API_KEY, undefined);
    assert.equal(safe.GOOGLE_GENAI_USE_VERTEXAI, undefined);

    const optedIn = buildSubscriptionSafeEnv({
      ...base,
      ALLOW_API_KEY_BILLING: "true",
    });
    assert.equal(optedIn.ANTHROPIC_API_KEY, "sk-ant-api03-test");
    assert.equal(optedIn.OPENAI_API_KEY, "sk-proj-test");
    assert.equal(optedIn.GEMINI_API_KEY, "AIzaSyTestKey1234567890123456789012345");
  });

  it("extracts structured JSON cleanly even when wrapped in markdown code fences", () => {
    const fenced = '```json\n{"evaluations":[{"id":"sig-1"}]}\n```';
    assert.deepEqual(extractJsonFromCliOutput(fenced), { evaluations: [{ id: "sig-1" }] });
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
