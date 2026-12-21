import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseEnvFileContent } from "../config.ts";
import { loadDeploymentTarget } from "./cloud-ops.ts";
import {
  resolveCrossPlatformSpawnSpec,
  runPosixScriptCrossPlatform,
} from "./windows-compat.ts";

export interface OpenModelSpec {
  id: string;
  label: string;
  parameterBillions: number;
  weightsRamMb: number;
  recommendedHostRamMb: number;
  fitsFreeOneGbVmWithSwap: boolean;
  summary: string;
}

export const OPEN_MODEL_CATALOG: readonly OpenModelSpec[] = [
  {
    id: "qwen3:0.6b",
    label: "Qwen 3 (0.6B Q4_K_M)",
    parameterBillions: 0.6,
    weightsRamMb: 520,
    recommendedHostRamMb: 1024,
    fitsFreeOneGbVmWithSwap: true,
    summary: "Compact triage and classification model that fits 1 GB free-tier cloud VMs (with swap).",
  },
  {
    id: "bge-m3",
    label: "BGE Reranker v2 M3 (0.57B)",
    parameterBillions: 0.57,
    weightsRamMb: 560,
    recommendedHostRamMb: 1024,
    fitsFreeOneGbVmWithSwap: true,
    summary: "Compact cross-encoder and RAG evidence reranker that fits 1 GB free-tier cloud VMs with swap.",
  },
  {
    id: "llama-guard3:1b",
    label: "Meta Llama Guard 3 (1B Q4_K_M)",
    parameterBillions: 1.0,
    weightsRamMb: 590,
    recommendedHostRamMb: 1024,
    fitsFreeOneGbVmWithSwap: true,
    summary: "Compact 1B prompt and PII safety classifier that fits 1 GB free-tier cloud VMs with swap.",
  },
  {
    id: "qwen3:1.7b",
    label: "Qwen 3 (1.7B Q4_K_M)",
    parameterBillions: 1.7,
    weightsRamMb: 1350,
    recommendedHostRamMb: 2048,
    fitsFreeOneGbVmWithSwap: false,
    summary: "Balanced structured JSON extraction and summarization for 2 GB+ VMs.",
  },
  {
    id: "shieldgemma:2b",
    label: "Google ShieldGemma (2B Q4_K_M)",
    parameterBillions: 2.0,
    weightsRamMb: 1650,
    recommendedHostRamMb: 2048,
    fitsFreeOneGbVmWithSwap: false,
    summary: "Policy and content safety classifier requiring a 2 GB+ VM.",
  },
  {
    id: "llama3.2:3b",
    label: "Llama 3.2 (3B Q4_K_M)",
    parameterBillions: 3.0,
    weightsRamMb: 2300,
    recommendedHostRamMb: 4096,
    fitsFreeOneGbVmWithSwap: false,
    summary: "General-purpose tool-use and summarization model for 4 GB+ VMs.",
  },
  {
    id: "qwen2.5vl:3b",
    label: "Qwen 2.5 VL (3B Q4_K_M)",
    parameterBillions: 3.0,
    weightsRamMb: 2450,
    recommendedHostRamMb: 4096,
    fitsFreeOneGbVmWithSwap: false,
    summary: "Grounded visual UI and headless Chromium computer-use model requiring a 4 GB+ VM.",
  },
  {
    id: "gemma3:4b",
    label: "Gemma 3 (4B Q4_K_M)",
    parameterBillions: 4.0,
    weightsRamMb: 3100,
    recommendedHostRamMb: 4096,
    fitsFreeOneGbVmWithSwap: false,
    summary: "Strong reasoning and long-context triage for 4 GB+ VMs (such as Hetzner CX22).",
  },
  {
    id: "deepseek-r1:7b",
    label: "DeepSeek R1 Distill (7B Q4_K_M)",
    parameterBillions: 7.0,
    weightsRamMb: 4500,
    recommendedHostRamMb: 8192,
    fitsFreeOneGbVmWithSwap: false,
    summary: "Chain-of-thought reasoning model requiring an 8 GB+ VM.",
  },
  {
    id: "qwen2.5-coder:7b",
    label: "Qwen 2.5 Coder (7B Q4_K_M)",
    parameterBillions: 7.0,
    weightsRamMb: 4500,
    recommendedHostRamMb: 8192,
    fitsFreeOneGbVmWithSwap: false,
    summary: "Code and SQL analysis model requiring an 8 GB+ VM.",
  },
  {
    id: "qwen3:8b",
    label: "Qwen 3 (8B Q4_K_M)",
    parameterBillions: 8.0,
    weightsRamMb: 4500,
    recommendedHostRamMb: 8192,
    fitsFreeOneGbVmWithSwap: false,
    summary: "Flagship single-node open-weight agent model requiring an 8 GB+ VM.",
  },
  {
    id: "hermes3:8b",
    label: "Nous Hermes 3 (8B Q4_K_M)",
    parameterBillions: 8.0,
    weightsRamMb: 4700,
    recommendedHostRamMb: 8192,
    fitsFreeOneGbVmWithSwap: false,
    summary: "Low-refusal structured JSON and tool-calling model from Nous Research requiring an 8 GB+ VM.",
  },
  {
    id: "glm4:9b",
    label: "Z.ai GLM-4 (9B Q4_K_M)",
    parameterBillions: 9.0,
    weightsRamMb: 5500,
    recommendedHostRamMb: 8192,
    fitsFreeOneGbVmWithSwap: false,
    summary: "Open-weight GLM-4 9B coding, reasoning, and PR review model requiring an 8 GB+ VM.",
  },
  {
    id: "mistral:7b",
    label: "Mistral (7B Q4_K_M)",
    parameterBillions: 7.0,
    weightsRamMb: 4400,
    recommendedHostRamMb: 8192,
    fitsFreeOneGbVmWithSwap: false,
    summary: "General-purpose instruction and tool-calling open-weight model requiring an 8 GB+ VM.",
  },
  {
    id: "gemma3:12b",
    label: "Gemma 3 (12B Q4_K_M)",
    parameterBillions: 12.0,
    weightsRamMb: 8100,
    recommendedHostRamMb: 16384,
    fitsFreeOneGbVmWithSwap: false,
    summary: "Multimodal and long-context 12B open-weight model requiring a 16 GB+ VM.",
  },
  {
    id: "phi4:14b",
    label: "Microsoft Phi-4 (14B Q4_K_M)",
    parameterBillions: 14.0,
    weightsRamMb: 9100,
    recommendedHostRamMb: 16384,
    fitsFreeOneGbVmWithSwap: false,
    summary: "High-density STEM, code review, and reasoning open-weight model requiring a 16 GB+ VM.",
  },
  {
    id: "codestral:22b",
    label: "Mistral Codestral (22B Q4_K_M)",
    parameterBillions: 22.0,
    weightsRamMb: 13200,
    recommendedHostRamMb: 16384,
    fitsFreeOneGbVmWithSwap: false,
    summary: "Multi-language code generation and PR review open-weight model requiring a 16 GB+ VM.",
  },
  {
    id: "devstral:24b",
    label: "Mistral Devstral (24B Q4_K_M)",
    parameterBillions: 24.0,
    weightsRamMb: 14400,
    recommendedHostRamMb: 32768,
    fitsFreeOneGbVmWithSwap: false,
    summary: "Software engineering agent open-weight model requiring a 24-32 GB+ VM.",
  },
];

const OPEN_MODEL_ALIASES: Readonly<Record<string, string>> = {
  "bge-reranker": "bge-m3",
  "qwen2.5-vl:3b": "qwen2.5vl:3b",
  shieldgemma: "shieldgemma:2b",
  "llama-guard": "llama-guard3:1b",
  llamaguard: "llama-guard3:1b",
  hermes: "hermes3:8b",
  "hermes-3": "hermes3:8b",
  glm4: "glm4:9b",
  "glm-4": "glm4:9b",
  "glm-4-9b": "glm4:9b",
  "glm4-9b": "glm4:9b",
  "deepseek-r1": "deepseek-r1:7b",
  "qwen-coder": "qwen2.5-coder:7b",
  "qwen2.5-coder": "qwen2.5-coder:7b",
  gemma3: "gemma3:4b",
  "llama3.2": "llama3.2:3b",
  mistral: "mistral:7b",
  phi4: "phi4:14b",
  "phi-4": "phi4:14b",
  codestral: "codestral:22b",
  devstral: "devstral:24b",
};

const CLOUD_ONLY_FRONTIER_OPEN_WEIGHTS: Readonly<Record<string, { label: string; parameterBillions: number; hint: string }>> = {
  "ergo": {
    label: "Amazon Ergo-1.0 (1.1T MoE / 55B active)",
    parameterBillions: 1100,
    hint: "Use AGENT_CLI=ergo (AWS Kiro subscription or Bedrock / enterprise VPC vLLM) instead of local CPU Ollama.",
  },
  "ergo-1.0": {
    label: "Amazon Ergo-1.0 (1.1T MoE / 55B active)",
    parameterBillions: 1100,
    hint: "Use AGENT_CLI=ergo (AWS Kiro subscription or Bedrock / enterprise VPC vLLM) instead of local CPU Ollama.",
  },
  "kimi-k2": {
    label: "Moonshot Kimi K2 (1T MoE)",
    parameterBillions: 1000,
    hint: "Use AGENT_CLI=kimi (flat-rate Kimi Code subscription endpoint) instead of local CPU Ollama.",
  },
  "glm-5": {
    label: "Z.ai GLM-5 Frontier MoE",
    parameterBillions: 355,
    hint: "Use AGENT_CLI=glm (flat-rate GLM Coding Plan endpoint) instead of local CPU Ollama.",
  },
  "hermes-4": {
    label: "Nous Hermes 4 (70B/405B Hybrid Reasoning)",
    parameterBillions: 70,
    hint: "Use hermes3:8b for local 8 GB VMs, or AGENT_CLI=openai-compat with Nous Portal for Hermes 4 70B/405B.",
  },
};

const GCE_MACHINE_RAM_MB: Readonly<Record<string, number>> = {
  "f1-micro": 614,
  "e2-micro": 1024,
  "g1-small": 1740,
  "e2-small": 2048,
  "n1-standard-1": 3840,
  "e2-medium": 4096,
  "e2-standard-2": 8192,
  "e2-standard-4": 16384,
  "e2-standard-8": 32768,
};

export function resolveOpenModelSpec(rawModel?: string): OpenModelSpec {
  const rawClean = (rawModel ?? "").trim().toLowerCase();
  const stripped = rawClean.startsWith("ollama:") ? rawClean.slice(7).trim() : rawClean;
  const clean = OPEN_MODEL_ALIASES[stripped] ?? (stripped || "qwen3:8b");
  const exact = OPEN_MODEL_CATALOG.find((m) => m.id === clean);
  if (exact) return exact;

  const cloudFrontier = CLOUD_ONLY_FRONTIER_OPEN_WEIGHTS[clean];
  if (cloudFrontier) {
    return {
      id: clean,
      label: cloudFrontier.label,
      parameterBillions: cloudFrontier.parameterBillions,
      weightsRamMb: Math.round(cloudFrontier.parameterBillions * 520),
      recommendedHostRamMb: 524288,
      fitsFreeOneGbVmWithSwap: false,
      summary: `Frontier MoE model exceeds single-VM CPU RAM. ${cloudFrontier.hint}`,
    };
  }

  // Estimate RAM from `<family>:<size>b` or HuggingFace GGUF `<org>/<model>-<size>B-GGUF` tags.
  const sizeMatch =
    clean.match(/:(\d+(?:\.\d+)?)b\b/) ??
    clean.match(/(?:^|[-_/.])(\d+(?:\.\d+)?)b(?=[-_.:/]|$)/);
  const paramsB = sizeMatch ? Number.parseFloat(sizeMatch[1]!) : 7.0;
  const safeParams = Number.isFinite(paramsB) && paramsB > 0 ? paramsB : 7.0;
  const weightsRamMb = Math.max(480, Math.round(safeParams * 640 + 150));
  const fitsFree = weightsRamMb <= 600;
  const recommendedHostRamMb = fitsFree
    ? 1024
    : weightsRamMb <= 1450
      ? 2048
      : weightsRamMb <= 3300
        ? 4096
        : weightsRamMb <= 6200
          ? 8192
          : weightsRamMb <= 13500
            ? 16384
            : 32768;

  return {
    id: clean,
    label: `${clean} (~${safeParams}B quantized)`,
    parameterBillions: safeParams,
    weightsRamMb,
    recommendedHostRamMb,
    fitsFreeOneGbVmWithSwap: fitsFree,
    summary: fitsFree
      ? "Compact open-weight model eligible for 1 GB free-tier VMs with swap."
      : `Requires ~${Math.round((weightsRamMb / 1024) * 10) / 10} GB model RAM (${recommendedHostRamMb / 1024} GB+ VM recommended).`,
  };
}

export interface OpenModelRamFailsafeCheck {
  allowed: boolean;
  model: OpenModelSpec;
  target: "local" | "ssh" | "gcp";
  effectiveRamMb: number;
  ramSource: "override" | "gce_machine_type" | "vps_ram_mb" | "host_totalmem" | "default";
  estimatedTotalRssMb: number;
  requiresPaidResize: boolean;
  allowPaid: boolean;
  reason: string;
  remediation: string[];
}

export class OpenModelRamFailsafeError extends Error {
  public readonly check: OpenModelRamFailsafeCheck;

  constructor(check: OpenModelRamFailsafeCheck) {
    const lines = [
      `[VM RAM Failsafe] Blocked open-weight model "${check.model.id}" (~${check.model.weightsRamMb} MB weights, ~${check.estimatedTotalRssMb} MB total RSS) on ${check.target} host with ${check.effectiveRamMb} MB RAM.`,
      check.reason,
      ...check.remediation.map((item) => `  - ${item}`),
    ];
    super(lines.join("\n"));
    this.name = "OpenModelRamFailsafeError";
    this.check = check;
  }
}

export function evaluateOpenModelRamFailsafe(opts: {
  repoDir: string;
  model: string;
  target?: "local" | "ssh" | "gcp";
  hostRamMbOverride?: number;
  allowPaid?: boolean;
}): OpenModelRamFailsafeCheck {
  const spec = resolveOpenModelSpec(opts.model);
  const cfgFile = path.join(opts.repoDir, "agent.config.env");
  const cfgMap = fs.existsSync(cfgFile) ? parseEnvFileContent(fs.readFileSync(cfgFile, "utf8")) : {};
  const target: "local" | "ssh" | "gcp" =
    opts.target ?? (cfgMap.DEPLOY_SSH_HOST?.trim() ? "ssh" : "local");

  const vpsRamRaw = (cfgMap.VPS_RAM_MB ?? process.env.VPS_RAM_MB ?? "").trim();
  const vpsRamParsed = vpsRamRaw ? Number.parseInt(vpsRamRaw, 10) : Number.NaN;

  let effectiveRamMb = spec.recommendedHostRamMb;
  let ramSource: OpenModelRamFailsafeCheck["ramSource"] = "default";
  let ramKnown = false;

  if (
    typeof opts.hostRamMbOverride === "number" &&
    Number.isFinite(opts.hostRamMbOverride) &&
    opts.hostRamMbOverride > 0
  ) {
    effectiveRamMb = Math.round(opts.hostRamMbOverride);
    ramSource = "override";
    ramKnown = true;
  } else if (target === "gcp") {
    const machine = (cfgMap.GCE_MACHINE_TYPE ?? process.env.GCE_MACHINE_TYPE ?? "e2-micro")
      .trim()
      .toLowerCase();
    effectiveRamMb =
      GCE_MACHINE_RAM_MB[machine] ??
      (Number.isFinite(vpsRamParsed) && vpsRamParsed > 0 ? vpsRamParsed : 1024);
    ramSource = "gce_machine_type";
    ramKnown = true;
  } else if (Number.isFinite(vpsRamParsed) && vpsRamParsed > 0) {
    effectiveRamMb = vpsRamParsed;
    ramSource = "vps_ram_mb";
    ramKnown = true;
  } else if (target === "local") {
    effectiveRamMb = Math.max(256, Math.round(os.totalmem() / (1024 * 1024)));
    ramSource = "host_totalmem";
    ramKnown = true;
  }

  const estimatedTotalRssMb = spec.weightsRamMb + 320;
  const exceedsOneGbFreeEnvelope = effectiveRamMb <= 1024 && !spec.fitsFreeOneGbVmWithSwap;
  const exceedsAvailableRam = estimatedTotalRssMb > effectiveRamMb;
  const requiresPaidResize = ramKnown && (exceedsOneGbFreeEnvelope || exceedsAvailableRam);

  const billingPolicy = (
    process.env.AGENT_BILLING_FAILSAFE?.trim() ||
    cfgMap.AGENT_BILLING_FAILSAFE?.trim() ||
    ""
  ).toLowerCase();
  const isStrictFree = billingPolicy === "strict-free" || billingPolicy === "strict";
  const allowPaid = isStrictFree
    ? false
    : Boolean(opts.allowPaid) || billingPolicy === "allow-paid" || billingPolicy === "paid";
  const allowed = !requiresPaidResize || allowPaid;

  const reason = requiresPaidResize
    ? `Model "${spec.id}" requires ~${spec.weightsRamMb} MB weights (~${estimatedTotalRssMb} MB total RSS; ${spec.recommendedHostRamMb} MB+ VM recommended), which exceeds ${effectiveRamMb} MB available RAM.`
    : `Model "${spec.id}" (~${spec.weightsRamMb} MB weights) fits within ${effectiveRamMb} MB target RAM.`;

  const remediation = requiresPaidResize
    ? [
        `Pass --allow-paid to confirm pulling "${spec.id}" or resizing to a >= ${spec.recommendedHostRamMb} MB VM.`,
        `Resize the VM to >= ${spec.recommendedHostRamMb} MB RAM (for example GCE_MACHINE_TYPE="e2-medium" or Hetzner CX22).`,
        `Use a 1 GB free-tier compatible open model such as llama-guard3:1b, bge-m3, or qwen3:0.6b.`,
      ]
    : [];

  return {
    allowed,
    model: spec,
    target,
    effectiveRamMb,
    ramSource,
    estimatedTotalRssMb,
    requiresPaidResize,
    allowPaid,
    reason,
    remediation,
  };
}

export function upsertAgentOpenModelConfig(
  repoDir: string,
  modelId: string,
  opts?: { preservePrimaryCli?: boolean },
): string {
  const configPath = path.join(repoDir, "agent.config.env");
  const templatePath = path.join(repoDir, "agent.config.env.example");
  let text = fs.existsSync(configPath)
    ? fs.readFileSync(configPath, "utf8")
    : fs.existsSync(templatePath)
      ? fs.readFileSync(templatePath, "utf8")
      : "";

  const setKey = (k: string, v: string): void => {
    const line = `${k}="${v}"`;
    const re = new RegExp(`^#?\\s*${k}=.*$`, "m");
    text = re.test(text) ? text.replace(re, line) : `${text.trimEnd()}\n${line}\n`;
  };

  if (!opts?.preservePrimaryCli) {
    setKey("AGENT_CLI", "ollama");
    setKey("AGENT_MODEL", modelId);
  }
  setKey("OLLAMA_HOST", "http://127.0.0.1:11434");
  fs.writeFileSync(configPath, text, "utf8");
  return configPath;
}

export interface InstallOpenModelOptions {
  repoDir: string;
  model: string;
  sshTarget?: string;
  gcpVm?: boolean;
  dryRun?: boolean;
  preservePrimaryCli?: boolean;
  allowPaid?: boolean;
  hostRamMbOverride?: number;
  enforceRamFailsafe?: boolean;
}

export interface InstallOpenModelResult {
  model: OpenModelSpec;
  target: "local" | "ssh" | "gcp";
  targetHost: string;
  loopbackEndpoint: string;
  configPath: string;
  executedCommand: string;
  dryRun: boolean;
  ramFailsafe: OpenModelRamFailsafeCheck;
}

export function installOpenModelOnTarget(opts: InstallOpenModelOptions): InstallOpenModelResult {
  const spec = resolveOpenModelSpec(opts.model);
  if (!/^[a-z0-9._/-]+(?::[a-z0-9._-]+)?$/i.test(spec.id)) {
    throw new Error(`Invalid open-weight model identifier "${opts.model}".`);
  }

  const cfgFile = path.join(opts.repoDir, "agent.config.env");
  const cfgMap = fs.existsSync(cfgFile) ? parseEnvFileContent(fs.readFileSync(cfgFile, "utf8")) : {};
  const resolvedSsh = (opts.sshTarget ?? cfgMap.DEPLOY_SSH_HOST ?? "").trim();
  const target: "local" | "ssh" | "gcp" = opts.gcpVm
    ? "gcp"
    : resolvedSsh
      ? "ssh"
      : "local";

  const ramFailsafe = evaluateOpenModelRamFailsafe({
    repoDir: opts.repoDir,
    model: spec.id,
    target,
    hostRamMbOverride: opts.hostRamMbOverride,
    allowPaid: opts.allowPaid,
  });

  const explicitVpsRam = Boolean((cfgMap.VPS_RAM_MB ?? process.env.VPS_RAM_MB ?? "").trim());
  if (
    !ramFailsafe.allowed &&
    (Boolean(opts.gcpVm) ||
      Boolean(opts.enforceRamFailsafe) ||
      opts.hostRamMbOverride !== undefined ||
      explicitVpsRam)
  ) {
    throw new OpenModelRamFailsafeError(ramFailsafe);
  }

  const scriptLocal = path.join(opts.repoDir, "deploy", "install-open-model.sh");
  const preserveFlag = opts.preservePrimaryCli ? " --preserve-cli" : "";

  if (opts.gcpVm) {
    const { slug, projectId, zone } = loadDeploymentTarget(opts.repoDir);
    const vmName = `${slug}-runner`;
    const remoteCmd = `sudo bash /opt/${slug}/deploy/install-open-model.sh '${spec.id}' --config /etc/default/${slug}${preserveFlag}`;
    const gcloudCmd = `gcloud compute ssh ${vmName} --project=${projectId} --zone=${zone} --command="${remoteCmd}"`;
    const savedConfig = opts.dryRun
      ? cfgFile
      : upsertAgentOpenModelConfig(opts.repoDir, spec.id, {
          preservePrimaryCli: opts.preservePrimaryCli,
        });
    if (!opts.dryRun) {
      const gcloudSpec = resolveCrossPlatformSpawnSpec("gcloud", [
        "compute",
        "ssh",
        vmName,
        `--project=${projectId}`,
        `--zone=${zone}`,
        `--command=${remoteCmd}`,
      ]);
      execFileSync(gcloudSpec.command, gcloudSpec.args, {
        cwd: opts.repoDir,
        stdio: "inherit",
        windowsVerbatimArguments: gcloudSpec.windowsVerbatimArguments,
      });
    }
    return {
      model: spec,
      target: "gcp",
      targetHost: `${projectId}/${zone}/${vmName}`,
      loopbackEndpoint: "http://127.0.0.1:11434",
      configPath: savedConfig,
      executedCommand: gcloudCmd,
      dryRun: Boolean(opts.dryRun),
      ramFailsafe,
    };
  }

  if (resolvedSsh) {
    const slug = (cfgMap.AGENT_SLUG ?? "my-agent").trim() || "my-agent";
    const sshCmd = `ssh ${resolvedSsh} "sudo bash /opt/${slug}/deploy/install-open-model.sh '${spec.id}' --config /etc/default/${slug}${preserveFlag}"`;
    const savedConfig = opts.dryRun
      ? cfgFile
      : upsertAgentOpenModelConfig(opts.repoDir, spec.id, {
          preservePrimaryCli: opts.preservePrimaryCli,
        });
    if (!opts.dryRun) {
      execFileSync("scp", ["-q", scriptLocal, `${resolvedSsh}:/tmp/install-open-model.sh`], {
        cwd: opts.repoDir,
        stdio: "inherit",
      });
      execFileSync(
        "ssh",
        [
          resolvedSsh,
          `sudo bash /tmp/install-open-model.sh '${spec.id}' --config /etc/default/${slug}${preserveFlag} && rm -f /tmp/install-open-model.sh`,
        ],
        { cwd: opts.repoDir, stdio: "inherit" },
      );
    }
    return {
      model: spec,
      target: "ssh",
      targetHost: resolvedSsh,
      loopbackEndpoint: "http://127.0.0.1:11434",
      configPath: savedConfig,
      executedCommand: sshCmd,
      dryRun: Boolean(opts.dryRun),
      ramFailsafe,
    };
  }

  const localCmd = `bash ./deploy/install-open-model.sh ${spec.id} --config agent.config.env${preserveFlag}`;
  const savedConfig = opts.dryRun
    ? cfgFile
    : upsertAgentOpenModelConfig(opts.repoDir, spec.id, {
        preservePrimaryCli: opts.preservePrimaryCli,
      });
  if (!opts.dryRun) {
    const scriptArgs = [spec.id, "--config", savedConfig];
    if (opts.preservePrimaryCli) {
      scriptArgs.push("--preserve-cli");
    }
    runPosixScriptCrossPlatform(scriptLocal, scriptArgs, {
      cwd: opts.repoDir,
    });
  }
  return {
    model: spec,
    target: "local",
    targetHost: "127.0.0.1",
    loopbackEndpoint: "http://127.0.0.1:11434",
    configPath: savedConfig,
    executedCommand: localCmd,
    dryRun: Boolean(opts.dryRun),
    ramFailsafe,
  };
}
