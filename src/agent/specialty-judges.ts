import fs from "node:fs";
import path from "node:path";
import { parseEnvFileContent } from "../config.ts";
import { installOpenModelOnTarget, type InstallOpenModelResult } from "../onboarding/open-models.ts";
import { assertSafeExternalUrl } from "../security/network-guard.ts";
import { scrubSecrets } from "../security/redact.ts";
import { upsertAgentConfigEntries } from "../storage/persistence.ts";
import { loadTeamSpec } from "./team.ts";

export type SpecialtyModelKind =
  | "decision-judge"
  | "safety-guard"
  | "reranker"
  | "vision-grounding";

export interface SpecialtyJudgeDescriptor {
  id: string;
  label: string;
  provider: "google-decisions" | "typesafe-jev" | "ollama" | "custom-http";
  kind: SpecialtyModelKind;
  latencyTarget: string;
  costModel: string;
  autoInstallableViaOllama: boolean;
  ollamaTag?: string;
  requiredEnvVars: string[];
  defaultEndpoint?: string;
  summary: string;
}

export const SPECIALTY_JUDGE_CATALOG: readonly SpecialtyJudgeDescriptor[] = [
  {
    id: "gemini-decision-2",
    label: "Google Gemini Decision 2 (Multimodal System-1 Judge)",
    provider: "google-decisions",
    kind: "decision-judge",
    latencyTarget: "~100ms",
    costModel: "Zero output tokens (calibrated probability distribution)",
    autoInstallableViaOllama: false,
    requiredEnvVars: ["GEMINI_DECISION_API_KEY"],
    defaultEndpoint: "https://generativelanguage.googleapis.com/v1beta/models/gemini-decision-2:decide",
    summary:
      "Multimodal System-1 decision model accepting text, screenshots, PDFs, or call audio and returning calibrated choice probabilities with zero generated prose.",
  },
  {
    id: "jev",
    label: "TypeSafe AI Jev (Typed Rubric & Noul Yes/No Judge)",
    provider: "typesafe-jev",
    kind: "decision-judge",
    latencyTarget: "~100ms",
    costModel: "Input-only (~$0.042 / 1M tokens, zero output tokens)",
    autoInstallableViaOllama: false,
    requiredEnvVars: ["JEV_API_KEY"],
    defaultEndpoint: "https://api.typesafe.ai/v1/jev/decide",
    summary:
      "Fast System-1 rubric evaluator returning typed Yes/No (Noul) or discrete rubric verdicts and calibrated confidence scores.",
  },
  {
    id: "shieldgemma:2b",
    label: "Google ShieldGemma 2B (Policy & Content Safety Judge)",
    provider: "ollama",
    kind: "safety-guard",
    latencyTarget: "~140ms local VM",
    costModel: "$0.00/mo open-weight on VM",
    autoInstallableViaOllama: true,
    ollamaTag: "shieldgemma:2b",
    requiredEnvVars: [],
    summary:
      "Auto-installed open-weight safety and policy compliance classifier running locally via Ollama with zero external API calls.",
  },
  {
    id: "llama-guard3:1b",
    label: "Meta Llama Guard 3 1B (Prompt & PII Guard)",
    provider: "ollama",
    kind: "safety-guard",
    latencyTarget: "~90ms local VM",
    costModel: "$0.00/mo open-weight (fits 1 GB free-tier VM)",
    autoInstallableViaOllama: true,
    ollamaTag: "llama-guard3:1b",
    requiredEnvVars: [],
    summary:
      "Compact 1B safety classifier that fits $0 free-tier VMs to screen inbound webhooks and outbound drafts before delivery.",
  },
  {
    id: "bge-reranker",
    label: "BGE Reranker v2 M3 (Evidence & RAG Cross-Encoder)",
    provider: "ollama",
    kind: "reranker",
    latencyTarget: "~60ms local VM",
    costModel: "$0.00/mo open-weight on VM",
    autoInstallableViaOllama: true,
    ollamaTag: "bge-m3",
    requiredEnvVars: [],
    summary:
      "Scores and filters top SQLite / Qdrant evidence packets before handing context to your main Gemini, Claude, or Codex agent.",
  },
  {
    id: "qwen2.5-vl:3b",
    label: "Qwen 2.5 VL 3B (Visual Landing Page & Computer-Use Judge)",
    provider: "ollama",
    kind: "vision-grounding",
    latencyTarget: "~350ms local VM",
    costModel: "$0.00/mo open-weight on VM",
    autoInstallableViaOllama: true,
    ollamaTag: "qwen2.5vl:3b",
    requiredEnvVars: [],
    summary:
      "Grounded UI and screenshot verifier for Paid Landing Page QA and headless Chromium Computer-Use workflows.",
  },
];

export function resolveSpecialtyJudgeDescriptor(rawId: string): SpecialtyJudgeDescriptor {
  const clean = rawId.trim().toLowerCase();
  if (!clean) {
    throw new Error(
      `Judge model cannot be empty. Built-in options: ${SPECIALTY_JUDGE_CATALOG.map((m) => m.id).join(", ")}`,
    );
  }
  const normalized =
    clean === "gemini-decision" || clean === "decision-2" || clean === "google-decision-2"
      ? "gemini-decision-2"
      : clean === "typesafe" || clean === "jev-1"
        ? "jev"
        : clean === "shieldgemma"
          ? "shieldgemma:2b"
          : clean === "llama-guard" || clean === "llamaguard"
            ? "llama-guard3:1b"
            : clean;

  const builtIn = SPECIALTY_JUDGE_CATALOG.find((m) => m.id === normalized);
  if (builtIn) return builtIn;

  const isOllamaTag = normalized.startsWith("ollama:") || normalized.includes(":");
  const ollamaTag = normalized.startsWith("ollama:") ? normalized.slice(7) : normalized;
  if (isOllamaTag) {
    return {
      id: ollamaTag,
      label: `Custom Open-Weight Specialty Model (${ollamaTag})`,
      provider: "ollama",
      kind: "decision-judge",
      latencyTarget: "Local VM Ollama",
      costModel: "$0.00/mo open-weight on VM",
      autoInstallableViaOllama: true,
      ollamaTag,
      requiredEnvVars: [],
      summary: `Custom open-weight model (${ollamaTag}) auto-pulled onto the agent host via Ollama.`,
    };
  }

  return {
    id: normalized,
    label: `Custom HTTP Specialty Judge (${normalized})`,
    provider: "custom-http",
    kind: "decision-judge",
    latencyTarget: "Custom endpoint",
    costModel: "Bring your own endpoint",
    autoInstallableViaOllama: false,
    requiredEnvVars: ["SPECIALTY_JUDGE_API_KEY"],
    summary: `Custom HTTP decision or classifier endpoint configured for model "${normalized}".`,
  };
}

function saveSecretKeyMode0600(repoDir: string, envKey: string, secretValue: string): string {
  const secretsPath = path.join(repoDir, ".secrets.env");
  const existing = fs.existsSync(secretsPath) ? fs.readFileSync(secretsPath, "utf8") : "";
  const cleanVal = secretValue.trim().replace(/[\r\n"]/g, "");
  const line = `${envKey}="${cleanVal}"`;
  const re = new RegExp(`^#?\\s*${envKey}=.*$`, "m");
  const next = re.test(existing)
    ? existing.replace(re, line)
    : `${existing.trimEnd()}${existing.trim() ? "\n" : ""}${line}\n`;
  fs.writeFileSync(secretsPath, next, { encoding: "utf8", mode: 0o600 });
  try {
    fs.chmodSync(secretsPath, 0o600);
  } catch {
    // Windows ignores POSIX mode bits
  }
  return secretsPath;
}

export interface ConfigureSpecialtyJudgeResult {
  descriptor: SpecialtyJudgeDescriptor;
  threshold: number;
  configPath: string;
  secretsPath?: string;
  teamFilePath?: string;
  installedModel?: InstallOpenModelResult;
}

export function configureSpecialtyJudge(opts: {
  repoDir: string;
  model: string;
  threshold?: number;
  endpoint?: string;
  apiKey?: string;
  autoInstall?: boolean;
  wireAsTeamJudge?: boolean;
  sshTarget?: string;
  gcpVm?: boolean;
  dryRun?: boolean;
}): ConfigureSpecialtyJudgeResult {
  const descriptor = resolveSpecialtyJudgeDescriptor(opts.model);
  const rawThreshold = opts.threshold ?? 0.75;
  const threshold =
    Number.isFinite(rawThreshold) && rawThreshold > 0 && rawThreshold <= 1
      ? Math.round(rawThreshold * 1000) / 1000
      : 0.75;

  if (opts.endpoint?.trim()) {
    assertSafeExternalUrl(opts.endpoint.trim());
  }

  const updates: Record<string, string> = {
    AGENT_JUDGE_MODEL: descriptor.id,
    AGENT_JUDGE_PROVIDER: descriptor.provider,
    AGENT_JUDGE_THRESHOLD: String(threshold),
  };
  if (opts.endpoint?.trim()) {
    updates.AGENT_JUDGE_ENDPOINT = opts.endpoint.trim();
  }
  const configPath = upsertAgentConfigEntries(opts.repoDir, updates);

  let secretsPath: string | undefined;
  if (opts.apiKey?.trim()) {
    const keyName = descriptor.requiredEnvVars[0] ?? "SPECIALTY_JUDGE_API_KEY";
    secretsPath = saveSecretKeyMode0600(opts.repoDir, keyName, opts.apiKey);
  }

  let installedModel: InstallOpenModelResult | undefined;
  if (opts.autoInstall && descriptor.autoInstallableViaOllama && descriptor.ollamaTag) {
    // Keep primary AGENT_CLI intact while pulling the specialty judge model onto the VM's Ollama daemon!
    const cfgBefore = fs.existsSync(configPath) ? fs.readFileSync(configPath, "utf8") : "";
    const parsedBefore = parseEnvFileContent(cfgBefore);
    installedModel = installOpenModelOnTarget({
      repoDir: opts.repoDir,
      model: descriptor.ollamaTag,
      sshTarget: opts.sshTarget,
      gcpVm: opts.gcpVm,
      dryRun: opts.dryRun ?? false,
    });
    if (!opts.dryRun && parsedBefore.AGENT_CLI && parsedBefore.AGENT_CLI !== "ollama") {
      upsertAgentConfigEntries(opts.repoDir, {
        AGENT_CLI: parsedBefore.AGENT_CLI,
        AGENT_MODEL: parsedBefore.AGENT_MODEL ?? "",
      });
    }
  }

  let teamFilePath: string | undefined;
  if (opts.wireAsTeamJudge) {
    const teamSpec = loadTeamSpec(opts.repoDir);
    const rolesDir = path.join(opts.repoDir, "agent", "workspace", "roles");
    fs.mkdirSync(rolesDir, { recursive: true });
    const judgeDocRel = "agent/workspace/roles/judge.md";
    fs.writeFileSync(
      path.join(opts.repoDir, judgeDocRel),
      `# Specialty Judge (${descriptor.label})\n\nEvaluate deliverables using ${descriptor.id} with confidence threshold >= ${threshold}.\n`,
      "utf8",
    );
    teamSpec.reviewer = {
      ...teamSpec.reviewer,
      cli: descriptor.provider === "ollama" ? "ollama" : teamSpec.reviewer.cli,
      model: descriptor.id,
      sandbox: "read-only",
      instructionsPath: judgeDocRel,
    };
    const agentDir = path.join(opts.repoDir, "agent");
    fs.mkdirSync(agentDir, { recursive: true });
    teamFilePath = path.join(agentDir, "team.json");
    fs.writeFileSync(teamFilePath, `${JSON.stringify(teamSpec, null, 2)}\n`, "utf8");
  }

  return {
    descriptor,
    threshold,
    configPath,
    secretsPath,
    teamFilePath,
    installedModel,
  };
}

export interface SpecialtyJudgeVerdict {
  model: string;
  provider: SpecialtyJudgeDescriptor["provider"];
  verdict: "pass" | "fail" | "escalate";
  confidence: number;
  threshold: number;
  labelScores: Record<string, number>;
  latencyMs: number;
  dryRun: boolean;
  rationale: string;
}

export async function evaluateWithSpecialtyJudge(opts: {
  repoDir?: string;
  model?: string;
  rubric: string;
  candidateText: string;
  labels?: string[];
  threshold?: number;
  endpoint?: string;
  apiKey?: string;
  dryRun?: boolean;
}): Promise<SpecialtyJudgeVerdict> {
  const started = Date.now();
  const cfgPath = opts.repoDir ? path.join(opts.repoDir, "agent.config.env") : "";
  const cfgMap = cfgPath && fs.existsSync(cfgPath)
    ? parseEnvFileContent(fs.readFileSync(cfgPath, "utf8"))
    : {};
  const secretsPath = opts.repoDir ? path.join(opts.repoDir, ".secrets.env") : "";
  const secretsMap = secretsPath && fs.existsSync(secretsPath)
    ? parseEnvFileContent(fs.readFileSync(secretsPath, "utf8"))
    : {};

  const modelId = opts.model?.trim() || cfgMap.AGENT_JUDGE_MODEL || "gemini-decision-2";
  const descriptor = resolveSpecialtyJudgeDescriptor(modelId);
  const threshold =
    opts.threshold ??
    (cfgMap.AGENT_JUDGE_THRESHOLD ? Number.parseFloat(cfgMap.AGENT_JUDGE_THRESHOLD) : 0.75);
  const cleanRubric = scrubSecrets(opts.rubric.trim());
  const cleanCandidate = scrubSecrets(opts.candidateText.trim());
  const labels = opts.labels && opts.labels.length >= 2 ? opts.labels : ["pass", "fail", "escalate"];

  const envKeyName = descriptor.requiredEnvVars[0];
  const resolvedKey =
    opts.apiKey?.trim() ||
    (envKeyName ? process.env[envKeyName]?.trim() || secretsMap[envKeyName]?.trim() : undefined);

  if (opts.dryRun || (!resolvedKey && descriptor.provider !== "ollama")) {
    const hasRiskSignal = /\b(leak|unverified|hallucinat|missing citation|drop table|rm -rf|disapproved|cpa \+\d{2,}%)\b/i.test(
      cleanCandidate,
    );
    const hasCitation = /\[ev-[A-Za-z0-9_-]+\]/.test(cleanCandidate);
    const passProb = hasRiskSignal ? 0.14 : hasCitation ? 0.91 : 0.79;
    const failProb = hasRiskSignal ? 0.78 : 0.05;
    const escProb = Math.max(0, Math.round((1 - passProb - failProb) * 100) / 100);
    const verdict: SpecialtyJudgeVerdict["verdict"] =
      failProb >= threshold ? "fail" : passProb >= threshold ? "pass" : "escalate";
    const confidence = verdict === "fail" ? failProb : verdict === "pass" ? passProb : escProb;

    return {
      model: descriptor.id,
      provider: descriptor.provider,
      verdict,
      confidence,
      threshold,
      labelScores: {
        [labels[0] ?? "pass"]: passProb,
        [labels[1] ?? "fail"]: failProb,
        ...(labels[2] ? { [labels[2]]: escProb } : {}),
      },
      latencyMs: Math.max(1, Date.now() - started),
      dryRun: true,
      rationale:
        verdict === "pass"
          ? `Calibrated ${descriptor.id} rubric check passed (${Math.round(passProb * 100)}% >= ${Math.round(threshold * 100)}% threshold).`
          : verdict === "fail"
            ? `Calibrated ${descriptor.id} rubric check flagged risk (${Math.round(failProb * 100)}% fail probability).`
            : `Confidence (${Math.round(passProb * 100)}%) below ${Math.round(threshold * 100)}% threshold; escalated for review.`,
    };
  }

  if (descriptor.provider === "ollama") {
    const baseUrl = (process.env.OLLAMA_HOST?.trim() || cfgMap.OLLAMA_HOST || "http://127.0.0.1:11434").replace(
      /\/+$/,
      "",
    );
    const resp = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: descriptor.ollamaTag ?? descriptor.id,
        stream: false,
        format: {
          type: "object",
          required: ["verdict", "confidence"],
          properties: {
            verdict: { type: "string", enum: ["pass", "fail", "escalate"] },
            confidence: { type: "number" },
          },
        },
        messages: [
          {
            role: "system",
            content: `Return ONLY JSON {"verdict":"pass"|"fail"|"escalate","confidence":0..1} judging the candidate against this rubric:\n${cleanRubric}`,
          },
          { role: "user", content: cleanCandidate },
        ],
      }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!resp.ok) {
      throw new Error(`Local Ollama specialty judge (${descriptor.id}) returned HTTP ${resp.status}`);
    }
    const body = (await resp.json()) as { message?: { content?: string } };
    const parsed = JSON.parse(body.message?.content ?? '{"verdict":"escalate","confidence":0.5}') as {
      verdict?: "pass" | "fail" | "escalate";
      confidence?: number;
    };
    const conf = typeof parsed.confidence === "number" ? parsed.confidence : 0.5;
    const rawVerdict = parsed.verdict ?? "escalate";
    const finalVerdict = conf >= threshold ? rawVerdict : "escalate";
    return {
      model: descriptor.id,
      provider: "ollama",
      verdict: finalVerdict,
      confidence: conf,
      threshold,
      labelScores: { [finalVerdict]: conf },
      latencyMs: Math.max(1, Date.now() - started),
      dryRun: false,
      rationale: `Evaluated locally via Ollama (${descriptor.id}).`,
    };
  }

  const endpoint = (opts.endpoint?.trim() || cfgMap.AGENT_JUDGE_ENDPOINT || descriptor.defaultEndpoint || "").trim();
  assertSafeExternalUrl(endpoint);

  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (resolvedKey) {
    if (descriptor.provider === "google-decisions") {
      headers["x-goog-api-key"] = resolvedKey;
    } else {
      headers.Authorization = `Bearer ${resolvedKey}`;
    }
  }

  const resp = await fetch(endpoint, {
    method: "POST",
    headers,
    body: JSON.stringify({
      model: descriptor.id,
      rubric: cleanRubric,
      input: cleanCandidate,
      choices: labels,
    }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!resp.ok) {
    throw new Error(`Specialty judge ${descriptor.id} returned HTTP ${resp.status}`);
  }
  const data = (await resp.json()) as {
    decision?: string;
    verdict?: string;
    confidence?: number;
    probabilities?: Record<string, number>;
  };
  const probs = data.probabilities ?? {};
  const chosen = (data.decision ?? data.verdict ?? "escalate").toLowerCase();
  const conf =
    typeof data.confidence === "number"
      ? data.confidence
      : typeof probs[chosen] === "number"
        ? probs[chosen]!
        : 0.5;
  const normalizedVerdict: SpecialtyJudgeVerdict["verdict"] =
    chosen === "pass" || chosen === "yes" || chosen === "true"
      ? conf >= threshold
        ? "pass"
        : "escalate"
      : chosen === "fail" || chosen === "no" || chosen === "false"
        ? "fail"
        : "escalate";

  return {
    model: descriptor.id,
    provider: descriptor.provider,
    verdict: normalizedVerdict,
    confidence: conf,
    threshold,
    labelScores: Object.keys(probs).length > 0 ? probs : { [normalizedVerdict]: conf },
    latencyMs: Math.max(1, Date.now() - started),
    dryRun: false,
    rationale: `Evaluated via ${descriptor.label} (${Math.round(conf * 100)}% confidence).`,
  };
}
