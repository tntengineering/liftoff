import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { parseEnvFileContent } from "../config.ts";
import { loadDeploymentTarget } from "./cloud-ops.ts";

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
    id: "qwen3:1.7b",
    label: "Qwen 3 (1.7B Q4_K_M)",
    parameterBillions: 1.7,
    weightsRamMb: 1350,
    recommendedHostRamMb: 2048,
    fitsFreeOneGbVmWithSwap: false,
    summary: "Balanced structured JSON extraction and summarization for 2 GB+ VMs.",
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
];

export function resolveOpenModelSpec(rawModel?: string): OpenModelSpec {
  const clean = (rawModel ?? "").trim().toLowerCase() || "qwen3:8b";
  const exact = OPEN_MODEL_CATALOG.find((m) => m.id === clean);
  if (exact) return exact;

  // Estimate RAM from `<family>:<size>b` tag when user passes a custom Ollama tag (e.g. mistral:7b, phi4:14b).
  const sizeMatch = clean.match(/:(\d+(?:\.\d+)?)b\b/);
  const paramsB = sizeMatch ? Number.parseFloat(sizeMatch[1]!) : 7.0;
  const safeParams = Number.isFinite(paramsB) && paramsB > 0 ? paramsB : 7.0;
  const weightsRamMb = Math.max(480, Math.round(safeParams * 680 + 150));
  const fitsFree = weightsRamMb <= 600;
  const recommendedHostRamMb = fitsFree
    ? 1024
    : weightsRamMb <= 1450
      ? 2048
      : weightsRamMb <= 3300
        ? 4096
        : weightsRamMb <= 6200
          ? 8192
          : 16384;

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

export function upsertAgentOpenModelConfig(repoDir: string, modelId: string): string {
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

  setKey("AGENT_CLI", "ollama");
  setKey("AGENT_MODEL", modelId);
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
}

export interface InstallOpenModelResult {
  model: OpenModelSpec;
  target: "local" | "ssh" | "gcp";
  targetHost: string;
  loopbackEndpoint: string;
  configPath: string;
  executedCommand: string;
  dryRun: boolean;
}

export function installOpenModelOnTarget(opts: InstallOpenModelOptions): InstallOpenModelResult {
  const spec = resolveOpenModelSpec(opts.model);
  if (!/^[a-z0-9._/-]+(?::[a-z0-9._-]+)?$/i.test(spec.id)) {
    throw new Error(`Invalid open-weight model identifier "${opts.model}".`);
  }

  const cfgFile = path.join(opts.repoDir, "agent.config.env");
  const cfgMap = fs.existsSync(cfgFile) ? parseEnvFileContent(fs.readFileSync(cfgFile, "utf8")) : {};
  const resolvedSsh = (opts.sshTarget ?? cfgMap.DEPLOY_SSH_HOST ?? "").trim();
  const scriptLocal = path.join(opts.repoDir, "deploy", "install-open-model.sh");

  if (opts.gcpVm) {
    const { slug, projectId, zone } = loadDeploymentTarget(opts.repoDir);
    const vmName = `${slug}-runner`;
    const remoteCmd = `sudo bash /opt/${slug}/deploy/install-open-model.sh '${spec.id}' --config /etc/default/${slug}`;
    const gcloudCmd = `gcloud compute ssh ${vmName} --project=${projectId} --zone=${zone} --command="${remoteCmd}"`;
    const savedConfig = opts.dryRun ? cfgFile : upsertAgentOpenModelConfig(opts.repoDir, spec.id);
    if (!opts.dryRun) {
      execFileSync(
        "gcloud",
        [
          "compute",
          "ssh",
          vmName,
          `--project=${projectId}`,
          `--zone=${zone}`,
          `--command=${remoteCmd}`,
        ],
        { cwd: opts.repoDir, stdio: "inherit" },
      );
    }
    return {
      model: spec,
      target: "gcp",
      targetHost: `${projectId}/${zone}/${vmName}`,
      loopbackEndpoint: "http://127.0.0.1:11434",
      configPath: savedConfig,
      executedCommand: gcloudCmd,
      dryRun: Boolean(opts.dryRun),
    };
  }

  if (resolvedSsh) {
    const slug = (cfgMap.AGENT_SLUG ?? "my-agent").trim() || "my-agent";
    const sshCmd = `ssh ${resolvedSsh} "sudo bash /opt/${slug}/deploy/install-open-model.sh '${spec.id}' --config /etc/default/${slug}"`;
    const savedConfig = opts.dryRun ? cfgFile : upsertAgentOpenModelConfig(opts.repoDir, spec.id);
    if (!opts.dryRun) {
      execFileSync("scp", ["-q", scriptLocal, `${resolvedSsh}:/tmp/install-open-model.sh`], {
        cwd: opts.repoDir,
        stdio: "inherit",
      });
      execFileSync(
        "ssh",
        [
          resolvedSsh,
          `sudo bash /tmp/install-open-model.sh '${spec.id}' --config /etc/default/${slug} && rm -f /tmp/install-open-model.sh`,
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
    };
  }

  const localCmd = `bash ./deploy/install-open-model.sh ${spec.id} --config agent.config.env`;
  const savedConfig = opts.dryRun ? cfgFile : upsertAgentOpenModelConfig(opts.repoDir, spec.id);
  if (!opts.dryRun) {
    execFileSync("bash", [scriptLocal, spec.id, "--config", savedConfig], {
      cwd: opts.repoDir,
      stdio: "inherit",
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
  };
}
