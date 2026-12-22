import fs from "node:fs";
import path from "node:path";
import { parseEnvFileContent } from "../config.ts";
import { configuredGcpProject } from "./cloud-ops.ts";
import { estimateAgentInfraCost } from "./cost.ts";
import {
  parseVmToolpacks,
  resolveVmToolpackSpecs,
  VM_HARNESS_CATALOG,
  type VmToolpackId,
} from "./vm-capabilities.ts";
import { execCrossPlatformSync } from "./windows-compat.ts";

export interface VmHandoffSummary {
  generatedAt: string;
  agentSlug: string;
  agentName: string;
  cloud: string;
  tierSummary: string;
  estimatedMonthlyUsd: number;
  projectId?: string;
  projectNumber?: string;
  region: string;
  zone?: string;
  vmName: string;
  osUser: string;
  harness: string;
  harnessBinary: string;
  model?: string;
  openModel?: string;
  authMechanism: string;
  authSecretIdentifier?: string;
  toolpacks: VmToolpackId[];
  installedBinaries: string[];
  zeroPortAccessCommand: string;
  mcpEndpointHint: string;
  targetRepoHint: string;
  copyPasteAgentPrompt: string;
  formattedCard: string;
}

export interface BuildVmHandoffOptions {
  repoDir: string;
  cloudOverride?: string;
  tierSummaryOverride?: string;
  estimatedMonthlyUsdOverride?: number;
  harnessOverride?: string;
  modelOverride?: string;
  openModelOverride?: string;
  toolpacksOverride?: readonly string[] | string;
  targetRepoOverride?: string;
  projectIdOverride?: string;
  projectNumberOverride?: string;
  skipLiveCloudLookup?: boolean;
}

function tryLookupGcpProjectNumber(projectId: string): string | undefined {
  if (!projectId) {
    return undefined;
  }
  try {
    const out = execCrossPlatformSync(
      "gcloud",
      ["projects", "describe", projectId, "--format=value(projectNumber)"],
      {
        stdio: ["ignore", "pipe", "ignore"],
        timeout: 5_000,
      },
    ).trim();
    return /^\d+$/.test(out) ? out : undefined;
  } catch {
    return undefined;
  }
}

function resolveHarnessBinary(harnessId: string): string {
  const clean = harnessId.trim().toLowerCase();
  const match = VM_HARNESS_CATALOG.find((h) => h.id === clean);
  return match?.binary ?? (clean || "claude");
}

function resolveAuthDetails(opts: {
  cloud: string;
  slug: string;
  harness: string;
  openModel?: string;
}): { mechanism: string; secretId?: string } {
  const { cloud, slug, harness, openModel } = opts;
  if (openModel) {
    return {
      mechanism: `self-hosted open-weight ${openModel} on loopback Ollama (127.0.0.1:11434, $0 token billing)`,
    };
  }
  if (harness === "ollama") {
    return {
      mechanism: "loopback Ollama daemon on 127.0.0.1:11434 ($0 token billing)",
    };
  }
  const secretSuffix =
    harness === "codex"
      ? "codex-auth-json"
      : harness === "gemini"
        ? "gemini-oauth-creds"
        : `${harness}-oauth-token`;

  if (cloud === "gcp") {
    const secName = `${slug}-${secretSuffix}`;
    return {
      mechanism: `${harness} subscription via GCP Secret Manager (${secName} -> RAM tmpfs)`,
      secretId: secName,
    };
  }
  if (cloud === "aws") {
    const paramPath = `/liftoff/${slug}/${harness.toUpperCase()}_OAUTH_TOKEN`;
    return {
      mechanism: `${harness} subscription via AWS SSM Parameter Store SecureString (${paramPath} -> RAM tmpfs)`,
      secretId: paramPath,
    };
  }
  if (cloud === "azure") {
    const kvName = `${slug}-${secretSuffix}`;
    return {
      mechanism: `${harness} subscription via Azure Key Vault Managed Identity (${kvName} -> RAM tmpfs)`,
      secretId: kvName,
    };
  }
  if (cloud === "cloudflare") {
    return {
      mechanism: `Cloudflare Worker encrypted secret store (wrangler secret put)`,
    };
  }
  return {
    mechanism: `${harness} subscription via LiftOff encrypted vault & systemd-creds RAM store (/run/${slug})`,
    secretId: `liftoff-vault:${slug}`,
  };
}

export function buildVmHandoffSummary(opts: BuildVmHandoffOptions): VmHandoffSummary {
  const cfgPath = path.join(opts.repoDir, "agent.config.env");
  const exPath = path.join(opts.repoDir, "agent.config.env.example");
  const cfg = fs.existsSync(cfgPath)
    ? parseEnvFileContent(fs.readFileSync(cfgPath, "utf8"))
    : fs.existsSync(exPath)
      ? parseEnvFileContent(fs.readFileSync(exPath, "utf8"))
      : {};

  const slug = (cfg.AGENT_SLUG ?? "my-agent").trim() || "my-agent";
  const agentName = (cfg.AGENT_NAME ?? "Autonomous Cloud Agent").trim() || "Autonomous Cloud Agent";
  const cloud = (
    opts.cloudOverride ??
    cfg.DEPLOY_TARGET ??
    cfg.HOST_PROVIDER ??
    cfg.VPS_PROVIDER ??
    "gcp"
  )
    .trim()
    .toLowerCase();

  const harness = (opts.harnessOverride ?? cfg.AGENT_CLI ?? "claude").trim().toLowerCase() || "claude";
  const harnessBinary = resolveHarnessBinary(harness);
  const rawModel = (opts.modelOverride ?? cfg.AGENT_MODEL ?? "").trim();
  const openModel =
    (opts.openModelOverride ?? cfg.AGENT_OPEN_MODEL ?? "").trim() ||
    (harness === "ollama" ? rawModel || "qwen3:0.6b" : "");

  const toolpacks =
    opts.toolpacksOverride !== undefined
      ? parseVmToolpacks(opts.toolpacksOverride)
      : parseVmToolpacks(cfg.AGENT_VM_TOOLPACKS);
  const toolpackSpecs = resolveVmToolpackSpecs(toolpacks);

  const binarySet = new Set<string>([harnessBinary, "git", "jq", "curl", "node"]);
  if (openModel && harness !== "ollama") {
    binarySet.add("ollama");
  }
  for (const tp of toolpackSpecs) {
    for (const bin of tp.binaries) {
      binarySet.add(bin);
    }
  }
  const installedBinaries = [...binarySet];

  const targetRepoHint =
    (opts.targetRepoOverride ?? cfg.GITHUB_REPO ?? "").trim() &&
    (opts.targetRepoOverride ?? cfg.GITHUB_REPO ?? "").trim() !== "your-org/your-agent-repo"
      ? (opts.targetRepoOverride ?? cfg.GITHUB_REPO)!.trim()
      : "<OWNER>/<REPO>";

  const osUser = "agent";
  let projectId: string | undefined;
  let projectNumber: string | undefined;
  let region = "us-east1";
  let zone: string | undefined;
  let vmName = `${slug}-runner`;
  let zeroPortAccessCommand = "";
  let defaultTierSummary = "";

  if (cloud === "gcp") {
    projectId = configuredGcpProject(opts.projectIdOverride ?? cfg.GCP_PROJECT_ID);
    region = (cfg.GCP_REGION ?? "us-east1").trim() || "us-east1";
    zone = (cfg.GCP_ZONE ?? `${region}-b`).trim() || `${region}-b`;
    const machine = (cfg.GCE_MACHINE_TYPE ?? "e2-micro").trim() || "e2-micro";
    defaultTierSummary = `Google Cloud ${machine} in ${zone}`;
    if (!projectId) {
      const message = opts.cloudOverride || cfg.DEPLOY_TARGET === "gcp"
        ? "Choose a Google Cloud project before creating a VM handoff."
        : "Choose a host and deploy this agent before creating a VM handoff.";
      return {
        generatedAt: new Date().toISOString(), agentSlug: slug, agentName,
        cloud: opts.cloudOverride || cfg.DEPLOY_TARGET ? cloud : "local",
        tierSummary: opts.tierSummaryOverride ?? message,
        estimatedMonthlyUsd: opts.estimatedMonthlyUsdOverride ?? 0,
        region: "", vmName: "", osUser: "", harness, harnessBinary,
        authMechanism: "", toolpacks: [], installedBinaries: [],
        zeroPortAccessCommand: "", mcpEndpointHint: "", targetRepoHint,
        copyPasteAgentPrompt: message, formattedCard: message,
      };
    }
    const savedNumber = projectId === cfg.GCP_PROJECT_ID?.trim() ? cfg.GCP_PROJECT_NUMBER?.trim() : undefined;
    projectNumber = opts.projectNumberOverride?.trim() || savedNumber ||
      (opts.skipLiveCloudLookup ? undefined : tryLookupGcpProjectNumber(projectId));
    zeroPortAccessCommand = `gcloud compute ssh ${vmName} --project=${projectId} --zone=${zone} --tunnel-through-iap`;
  } else if (cloud === "aws") {
    region = (cfg.AWS_REGION ?? cfg.LIGHTSAIL_REGION ?? "us-east-1").trim() || "us-east-1";
    const bundle = (cfg.LIGHTSAIL_BUNDLE ?? "micro_3_0").trim() || "micro_3_0";
    defaultTierSummary = `AWS Lightsail (${bundle}) in ${region}`;
    zeroPortAccessCommand = `aws lightsail get-instance --instance-name ${vmName} --region ${region}`;
  } else if (cloud === "azure") {
    region = (cfg.AZURE_LOCATION ?? "eastus").trim() || "eastus";
    const size = (cfg.AZURE_VM_SIZE ?? "Standard_B1s").trim() || "Standard_B1s";
    const rg = (cfg.AZURE_RESOURCE_GROUP ?? `${slug}-rg`).trim();
    defaultTierSummary = `Microsoft Azure (${size}) in ${region}`;
    zeroPortAccessCommand = `az ssh vm --resource-group ${rg} --name ${vmName}`;
  } else if (cloud === "cloudflare") {
    region = "global-edge";
    vmName = `${slug}-worker`;
    defaultTierSummary = "Cloudflare Containers, Workers Paid and R2";
    zeroPortAccessCommand = `npx wrangler tail ${vmName}`;
  } else if (cloud === "docker") {
    region = "local-docker";
    vmName = `${slug}-container`;
    defaultTierSummary = "Docker Compose container";
    zeroPortAccessCommand = `docker compose exec agent bash`;
  } else {
    region = (cfg.VPS_REGION ?? "default").trim() || "default";
    const sshHost = (cfg.DEPLOY_SSH_HOST ?? "<user@server-ip>").trim() || "<user@server-ip>";
    defaultTierSummary = `${cloud} Linux VM (${region})`;
    zeroPortAccessCommand = `ssh ${sshHost}`;
  }

  const tierSummary = opts.tierSummaryOverride ?? defaultTierSummary;
  const estimatedMonthlyUsd = opts.estimatedMonthlyUsdOverride ?? estimateAgentInfraCost(opts.repoDir, {
    envOverrides: { HOST_PROVIDER: cloud },
  }).standaloneMonthlyUsd;
  const authInfo = resolveAuthDetails({ cloud, slug, harness, openModel: openModel || undefined });
  const mcpEndpointHint = `https://<your-${slug}-host>/mcp`;

  const highlightedTools = installedBinaries.filter(
    (b) => !["git", "jq", "curl", "node"].includes(b),
  );
  const toolsNaturalList =
    highlightedTools.length > 1
      ? `${highlightedTools.slice(0, -1).join(", ")}, and ${highlightedTools[highlightedTools.length - 1]}`
      : highlightedTools[0] ?? harnessBinary;

  let copyPasteAgentPrompt: string;
  if (cloud === "gcp") {
    const numberText = projectNumber ? `, project number ${projectNumber}` : "";
    const authClause = openModel
      ? `paired with self-hosted ${openModel} on loopback Ollama (127.0.0.1:11434, $0 API tokens)`
      : authInfo.secretId
        ? `signed into my ${harness} subscription via GCP Secret Manager ${authInfo.secretId}`
        : `configured for ${harness}`;
    copyPasteAgentPrompt = [
      `I have a standalone GCE VM (${vmName} in GCP project ${projectId}${numberText}, zone ${zone}) provisioned by LiftOff. It already has ${toolsNaturalList} installed under Linux user ${osUser} (${authClause}, with GITHUB_TOKEN automatically bridged to GH_TOKEN in RAM).`,
      `Connect this repository (${targetRepoHint}) to that VM using keyless GCP Workload Identity Federation (google-github-actions/auth@v2 -> ${zeroPortAccessCommand}) with a dedicated least-privilege OIDC binding for pull_request runs (LiftOff's default deployer OIDC rule is locked to refs/heads/main), gating fork PRs safely, and using ${harnessBinary} + gh to run the workflow.`,
    ].join(" ");
  } else {
    copyPasteAgentPrompt = [
      `I have a standalone ${cloud.toUpperCase()} runner (${vmName} in ${region}, ${tierSummary}) provisioned by LiftOff. It already has ${toolsNaturalList} installed under Linux user ${osUser} (${authInfo.mechanism}, with GITHUB_TOKEN automatically bridged to GH_TOKEN in RAM).`,
      `Wire this repository (${targetRepoHint}) to trigger or invoke ${vmName} (${zeroPortAccessCommand}) using ${harnessBinary} without storing plaintext .env secrets in the repository.`,
    ].join(" ");
  }

  const cardLines: string[] = [
    "================================================================================",
    `LIFTOFF VM HANDOFF SUMMARY (${slug})`,
    "================================================================================",
    `Cloud & Tier      : ${tierSummary} ($${estimatedMonthlyUsd.toFixed(2)}/mo)`,
  ];
  if (cloud === "gcp") {
    cardLines.push(`GCP Project       : ${projectId}${projectNumber ? " (project number " + projectNumber + ")" : ""}`);
    cardLines.push(`Zone / VM Name    : ${zone} / ${vmName} (OS user: ${osUser})`);
  } else {
    cardLines.push(`Region / Host     : ${region} / ${vmName} (OS user: ${osUser})`);
  }
  cardLines.push(`Harness & Auth    : ${authInfo.mechanism}`);
  if (toolpacks.length > 0) {
    cardLines.push(`VM Toolpacks      : ${toolpacks.join(", ")}`);
  }
  cardLines.push(`Installed CLIs    : ${installedBinaries.join(", ")}`);
  cardLines.push(`Zero-Port Access  : ${zeroPortAccessCommand}`);
  cardLines.push(`Team Brain /mcp   : ${mcpEndpointHint}`);
  cardLines.push("");
  cardLines.push("--- COPY-PASTE PROMPT FOR YOUR OTHER AGENT (CLAUDE / CODEX / CURSOR) ---");
  cardLines.push(copyPasteAgentPrompt);
  cardLines.push("================================================================================");

  return {
    generatedAt: new Date().toISOString(),
    agentSlug: slug,
    agentName,
    cloud,
    tierSummary,
    estimatedMonthlyUsd,
    ...(projectId ? { projectId } : {}),
    ...(projectNumber ? { projectNumber } : {}),
    region,
    ...(zone ? { zone } : {}),
    vmName,
    osUser,
    harness,
    harnessBinary,
    ...(rawModel ? { model: rawModel } : {}),
    ...(openModel ? { openModel } : {}),
    authMechanism: authInfo.mechanism,
    ...(authInfo.secretId ? { authSecretIdentifier: authInfo.secretId } : {}),
    toolpacks,
    installedBinaries,
    zeroPortAccessCommand,
    mcpEndpointHint,
    targetRepoHint,
    copyPasteAgentPrompt,
    formattedCard: cardLines.join("\n"),
  };
}

/**
 * Persists zero-secret VM handoff metadata into `.agent-data/vm-handoff.json` and
 * `.agent-data/VM-HANDOFF.md` so Codex Desktop App, Claude Code Desktop App, and
 * follow-up CLI sessions can read the exact VM specs anytime without re-deploying.
 */
export function persistVmHandoffArtifacts(
  repoDir: string,
  summary: VmHandoffSummary,
): { jsonPath: string; markdownPath: string } {
  const dataDir = path.join(repoDir, ".agent-data");
  fs.mkdirSync(dataDir, { recursive: true });
  const jsonPath = path.join(dataDir, "vm-handoff.json");
  const markdownPath = path.join(dataDir, "VM-HANDOFF.md");

  fs.writeFileSync(jsonPath, `${JSON.stringify(summary, null, 2)}\n`, "utf8");
  const md = [
    `# LiftOff VM Handoff Card (${summary.agentSlug})`,
    "",
    `- **Cloud & Tier:** ${summary.tierSummary} (\`$${summary.estimatedMonthlyUsd.toFixed(2)}/mo\`)`,
    ...(summary.projectId
      ? [`- **GCP Project:** \`${summary.projectId}\` (project number: \`${summary.projectNumber}\`)`]
      : []),
    `- **Location & VM:** \`${summary.zone ?? summary.region}\` / \`${summary.vmName}\` (Linux user: \`${summary.osUser}\`)`,
    `- **Harness & Auth:** ${summary.authMechanism}`,
    `- **Installed CLI Binaries:** \`${summary.installedBinaries.join("`, `")}\``,
    `- **Zero-Port Access:** \`${summary.zeroPortAccessCommand}\``,
    "",
    "## Copy-Paste Prompt for Another Agent (Claude Code, Codex, Antigravity, Cursor)",
    "",
    "```text",
    summary.copyPasteAgentPrompt,
    "```",
    "",
  ].join("\n");
  fs.writeFileSync(markdownPath, md, "utf8");
  return { jsonPath, markdownPath };
}
