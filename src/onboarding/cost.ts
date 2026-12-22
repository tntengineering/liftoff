import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { parseEnvFileContent } from "../config.ts";
import { AgentDatabase } from "../storage/db.ts";
import { assessHostCapacityAndUpgrade, type HostCapacityAssessment } from "./capacity.ts";
import {
  CLOUDFLARE_WORKERS_MONTHLY_USD,
  GCP_FREE_TIER_REGIONS,
  GCP_IPV4_MONTHLY_USD,
  LIGHTSAIL_BUNDLES,
} from "./hosting-estimates.ts";

export type InfraPlatform =
  | "gcp"
  | "azure"
  | "digitalocean"
  | "hetzner"
  | "lightsail"
  | "linode"
  | "vultr"
  | "vps"
  | "cloudflare"
  | "fly"
  | "render"
  | "railway"
  | "docker"
  | "local";

export interface CostLineItem {
  category: "ai" | "compute" | "network" | "storage" | "ui" | "secrets";
  label: string;
  monthlyUsd: number;
  listMonthlyUsd?: number;
  sharedResourceKey?: string;
  note: string;
}

export interface AgentInfraCostReport {
  slug: string;
  name: string;
  repoDir: string;
  paused: boolean;
  platform: InfraPlatform;
  platformLabel: string;
  hostSummary: string;
  sharedHostKey: string;
  subscriptionCli: string;
  apiKeyBillingAllowed: boolean;
  liveProbed: boolean;
  vmState?: string;
  lineItems: CostLineItem[];
  standaloneMonthlyUsd: number;
  listPriceMonthlyUsd: number;
  monthToDateUsd: number;
  usageThisMonth: {
    runsCount: number;
    itemsEvaluated: number;
    estimatedApiSavingsUsd: number;
  };
  savingTips: string[];
  capacity: HostCapacityAssessment;
}

export interface FleetInfraCostReport {
  generatedAt: string;
  daysElapsedInMonth: number;
  daysInMonth: number;
  agents: Array<
    AgentInfraCostReport & {
      effectiveMonthlyUsd: number;
      coHostedAgentsCount: number;
    }
  >;
  sharedHosts: Array<{
    hostKey: string;
    label: string;
    monthlyUsd: number;
    agentSlugs: string[];
  }>;
  hostCapacityAssessments: HostCapacityAssessment[];
  totalMonthlyUsd: number;
  totalListPriceMonthlyUsd: number;
  totalMonthToDateUsd: number;
  totalEstimatedApiSavingsUsd: number;
}

const GCP_MACHINE_MONTHLY_USD: Record<string, number> = {
  "e2-micro": 6.11,
  "f1-micro": 4.28,
  "g1-small": 13.8,
  "e2-small": 12.23,
  "e2-medium": 24.46,
  "e2-standard-2": 48.92,
  "e2-standard-4": 97.83,
  "n1-standard-1": 24.27,
};

function roundUsd(n: number): number {
  return Math.round(n * 100) / 100;
}

function tryProbeCommand(cmd: string, args: string[], timeoutMs = 5_000): string | null {
  try {
    return execFileSync(cmd, args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: timeoutMs,
    }).trim();
  } catch {
    return null;
  }
}

function classifyVpsVendor(rawHint: string): InfraPlatform {
  const s = rawHint.toLowerCase();
  if (s.includes("digitalocean") || s.includes("droplet")) return "digitalocean";
  if (s.includes("hetzner")) return "hetzner";
  if (s.includes("lightsail") || s.includes("amazon") || s.includes("aws") || s.includes("ec2")) {
    return "lightsail";
  }
  if (s.includes("azure") || s.includes("microsoft")) return "azure";
  if (s.includes("linode") || s.includes("akamai")) return "linode";
  if (s.includes("vultr") || s.includes("choopa")) return "vultr";
  return "vps";
}

function vpsMonthlyUsdFor(platform: InfraPlatform, ramMb: number): {
  usd: number;
  tierLabel: string;
} {
  const effectiveRam = ramMb > 0 ? ramMb : 1024;
  switch (platform) {
    case "digitalocean":
      if (effectiveRam <= 600) return { usd: 4.0, tierLabel: "512 MB Droplet" };
      if (effectiveRam <= 1300) return { usd: 6.0, tierLabel: "1 GB Basic Droplet" };
      if (effectiveRam <= 2500) return { usd: 12.0, tierLabel: "2 GB Basic Droplet" };
      if (effectiveRam <= 4600) return { usd: 24.0, tierLabel: "4 GB Droplet" };
      return { usd: 48.0, tierLabel: `${Math.round(effectiveRam / 1024)} GB Droplet` };
    case "hetzner":
      if (effectiveRam <= 4600) return { usd: 4.5, tierLabel: "CX22 / CPX11 (~€3.79)" };
      if (effectiveRam <= 8600) return { usd: 8.5, tierLabel: "CX32 (8 GB)" };
      return { usd: 18.5, tierLabel: "CX42 (16 GB)" };
    case "lightsail": {
      const bundle = Object.values(LIGHTSAIL_BUNDLES).find((b) => b.ramMb >= effectiveRam)
        ?? LIGHTSAIL_BUNDLES["2xlarge_3_0"]!;
      return { usd: bundle.usd, tierLabel: `${bundle.ramMb} MB Lightsail with public IPv4` };
    }
    case "azure":
      if (effectiveRam <= 1300) return { usd: 7.59, tierLabel: "Standard_B1s (1 GB)" };
      if (effectiveRam <= 2500) return { usd: 15.18, tierLabel: "Standard_B1ms (2 GB)" };
      if (effectiveRam <= 4600) return { usd: 30.37, tierLabel: "Standard_B2s (4 GB)" };
      return { usd: 60.74, tierLabel: "Standard_B2ms (8 GB)" };
    case "linode":
      if (effectiveRam <= 1300) return { usd: 5.0, tierLabel: "Nanode 1 GB" };
      if (effectiveRam <= 2500) return { usd: 12.0, tierLabel: "Linode 2 GB" };
      if (effectiveRam <= 4600) return { usd: 24.0, tierLabel: "Linode 4 GB" };
      return { usd: 48.0, tierLabel: "Linode 8 GB" };
    case "vultr":
      if (effectiveRam <= 1300) return { usd: 6.0, tierLabel: "1 GB Cloud Compute" };
      if (effectiveRam <= 2500) return { usd: 12.0, tierLabel: "2 GB Cloud Compute" };
      if (effectiveRam <= 4600) return { usd: 24.0, tierLabel: "4 GB Cloud Compute" };
      return { usd: 48.0, tierLabel: "8 GB Cloud Compute" };
    default:
      if (effectiveRam <= 1300) return { usd: 5.0, tierLabel: "1 GB Linux VPS" };
      if (effectiveRam <= 2500) return { usd: 10.0, tierLabel: "2 GB Linux VPS" };
      if (effectiveRam <= 4600) return { usd: 20.0, tierLabel: "4 GB Linux VPS" };
      return { usd: 40.0, tierLabel: `${Math.round(effectiveRam / 1024)} GB Linux VPS` };
  }
}

const PLATFORM_LABELS: Record<InfraPlatform, string> = {
  gcp: "Google Cloud Platform (GCP)",
  azure: "Microsoft Azure VM",
  digitalocean: "DigitalOcean Droplet",
  hetzner: "Hetzner Cloud",
  lightsail: "AWS Lightsail / EC2",
  linode: "Linode (Akamai Cloud)",
  vultr: "Vultr Cloud Compute",
  vps: "SSH Linux VPS",
  cloudflare: "Cloudflare (Workers / R2 / Access)",
  fly: "Fly.io Machines",
  render: "Render",
  railway: "Railway",
  docker: "Self-Hosted Docker",
  local: "Local Machine (Not Deployed to Cloud Yet)",
};

function readMonthlySqliteUsage(repoDir: string, now: Date): {
  runsCount: number;
  itemsEvaluated: number;
  estimatedApiSavingsUsd: number;
} {
  const dbPath = path.join(repoDir, ".agent-data", "agent.db");
  if (!fs.existsSync(dbPath)) {
    return { runsCount: 0, itemsEvaluated: 0, estimatedApiSavingsUsd: 0 };
  }
  const monthPrefix = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
  try {
    const db = new AgentDatabase(dbPath, { readOnly: true });
    try {
      const runs = db.listRuns(200);
      let runsCount = 0;
      let itemsEvaluated = 0;
      for (const r of runs) {
        if (r.startedAt.startsWith(monthPrefix)) {
          runsCount += 1;
          itemsEvaluated += r.itemsTotal;
        }
      }
      // Conservative equivalent per-token API spend for agentic tool + schema + workspace runs
      const estimatedApiSavingsUsd = roundUsd(runsCount * 0.09 + itemsEvaluated * 0.02);
      return { runsCount, itemsEvaluated, estimatedApiSavingsUsd };
    } finally {
      db.close();
    }
  } catch {
    return { runsCount: 0, itemsEvaluated: 0, estimatedApiSavingsUsd: 0 };
  }
}

export interface EstimateCostOptions {
  probeLive?: boolean;
  now?: Date;
  envOverrides?: Record<string, string>;
}

/**
 * Estimates current monthly & month-to-date infrastructure cost for an agent regardless of where
 * it runs (GCP, DigitalOcean, Hetzner, AWS Lightsail, Linode, Vultr, Cloudflare, Fly.io, Render,
 * Railway, Docker, or Local), optionally probing live cloud/SSH hardware when `probeLive` is true.
 */
export function estimateAgentInfraCost(
  repoDir: string,
  options?: EstimateCostOptions,
): AgentInfraCostReport {
  const now = options?.now ?? new Date();
  const daysInMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0)).getUTCDate();
  const daysElapsed = Math.max(1, now.getUTCDate());
  const monthFraction = daysElapsed / daysInMonth;

  const configPath = path.join(repoDir, "agent.config.env");
  const fallbackPath = path.join(repoDir, "agent.config.env.example");
  const fileMap = fs.existsSync(configPath)
    ? parseEnvFileContent(fs.readFileSync(configPath, "utf8"))
    : fs.existsSync(fallbackPath)
      ? parseEnvFileContent(fs.readFileSync(fallbackPath, "utf8"))
      : {};
  const cfg: Record<string, string> = { ...fileMap, ...(options?.envOverrides ?? {}) };

  const slug = (cfg.AGENT_SLUG || "my-agent").trim();
  const name = (cfg.AGENT_NAME || slug).trim();
  const paused = ["true", "1", "yes"].includes((cfg.AGENT_PAUSED || "false").toLowerCase());
  const cli = (cfg.AGENT_CLI || "claude").trim();
  const apiKeyBillingAllowed = ["true", "1", "yes"].includes(
    (cfg.ALLOW_API_KEY_BILLING || "false").toLowerCase(),
  );
  const storageBackend = (cfg.STORAGE_BACKEND || "local").toLowerCase();
  const s3Endpoint = (cfg.S3_ENDPOINT || "").toLowerCase();
  const uiEnabled = (cfg.UI_ENABLED || "true").toLowerCase() !== "false";

  const rawTarget = (cfg.HOST_PROVIDER || cfg.DEPLOY_TARGET || "").trim().toLowerCase();
  const sshHost = (cfg.DEPLOY_SSH_HOST || "").trim();
  const gcpProject = (cfg.GCP_PROJECT_ID || "").trim();
  const hasRealGcpProject = Boolean(gcpProject && gcpProject !== "your-gcp-project-id");

  let platform: InfraPlatform = "local";
  if (rawTarget === "ssh" || Boolean(sshHost)) {
    platform = classifyVpsVendor(`${cfg.VPS_PROVIDER || cfg.HOST_PROVIDER || ""} ${sshHost}`);
  } else if (rawTarget === "cloudflare") {
    platform = "cloudflare";
  } else if (rawTarget === "fly" || Boolean(cfg.FLY_APP_NAME)) {
    platform = "fly";
  } else if (rawTarget === "render") {
    platform = "render";
  } else if (rawTarget === "railway") {
    platform = "railway";
  } else if (rawTarget === "docker" || (!rawTarget && fs.existsSync("/.dockerenv"))) {
    platform = "docker";
  } else if (rawTarget === "aws") {
    platform = "lightsail";
  } else if (
    ["azure", "digitalocean", "hetzner", "lightsail", "linode", "vultr", "vps"].includes(rawTarget)
  ) {
    platform = rawTarget as InfraPlatform;
  } else if ((rawTarget === "gcp" || !rawTarget) && hasRealGcpProject) {
    platform = "gcp";
  } else if (storageBackend === "s3" && s3Endpoint.includes("r2.cloudflarestorage.com")) {
    platform = "cloudflare";
  } else if (!fs.existsSync(configPath) || !hasRealGcpProject) {
    platform = "local";
  }

  const explicitMonthlyOverride = cfg.INFRA_MONTHLY_COST_USD
    ? Number.parseFloat(cfg.INFRA_MONTHLY_COST_USD)
    : Number.NaN;

  const lineItems: CostLineItem[] = [];
  const savingTips: string[] = [];
  let liveProbed = false;
  let vmState: string | undefined;
  let hostSummary = "127.0.0.1 (local)";
  let sharedHostKey = `local:${path.resolve(repoDir)}`;

  lineItems.push({
    category: "ai",
    label: `AI execution (${cli.toUpperCase()}, excluded from hosting total)`,
    monthlyUsd: 0,
    note: apiKeyBillingAllowed
      ? "WARNING: ALLOW_API_KEY_BILLING=true: pay-per-token keys permitted"
      : "Subscription fees, plan limits and model usage costs depend on your provider.",
  });
  if (apiKeyBillingAllowed) {
    savingTips.push(
      'Set ALLOW_API_KEY_BILLING="false" so runs strictly use your flat-rate subscription with $0 token charges.',
    );
  }

  // 2. Platform-Specific Compute, Disk, UI & Secrets
  if (platform === "gcp") {
    const region = (cfg.GCP_REGION || "us-east1").trim();
    const zone = (cfg.GCP_ZONE || `${region}-b`).trim();
    let machineType = (cfg.GCE_MACHINE_TYPE || "e2-micro").trim();
    const diskGb = Math.max(10, Number.parseInt(cfg.GCE_DISK_SIZE_GB || "20", 10) || 20);
    const vmName = (cfg.GCE_INSTANCE_NAME || `${slug}-runner`).trim();
    hostSummary = `${gcpProject} / ${zone} (${vmName}, ${machineType})`;
    sharedHostKey = `gcp:${gcpProject}:${zone}:${vmName}`;

    if (options?.probeLive) {
      const probeJson = tryProbeCommand("gcloud", [
        "compute",
        "instances",
        "describe",
        vmName,
        `--project=${gcpProject}`,
        `--zone=${zone}`,
        "--format=json(status,machineType)",
      ]);
      if (probeJson) {
        try {
          const parsed = JSON.parse(probeJson) as { status?: string; machineType?: string };
          liveProbed = true;
          vmState = parsed.status;
          if (parsed.machineType) {
            const mtParts = parsed.machineType.split("/");
            machineType = mtParts[mtParts.length - 1] || machineType;
          }
        } catch {
          // Fallback to config estimates
        }
      }
    }

    const vmStopped = vmState === "TERMINATED" || vmState === "STOPPED";
    const baseVmListUsd = Number.isFinite(explicitMonthlyOverride)
      ? explicitMonthlyOverride
      : (GCP_MACHINE_MONTHLY_USD[machineType] ?? 24.46);
    const isFreeTierEligible =
      machineType === "e2-micro" && GCP_FREE_TIER_REGIONS.has(region);

    const computeMonthly = vmStopped ? 0 : isFreeTierEligible && !Number.isFinite(explicitMonthlyOverride) ? 0 : baseVmListUsd;
    const computeList = vmStopped ? 0 : baseVmListUsd;

    lineItems.push({
      category: "compute",
      label: `GCE Runner VM (${machineType}${vmStopped ? ": PAUSED/STOPPED" : ""})`,
      monthlyUsd: roundUsd(computeMonthly),
      listMonthlyUsd: roundUsd(computeList),
      sharedResourceKey: sharedHostKey,
      note: vmStopped
        ? "The VM is stopped. Storage charges can continue."
        : isFreeTierEligible
          ? `GCP Always-Free Tier eligible in ${region} ($0.00/mo for 1st e2-micro; $${baseVmListUsd.toFixed(2)}/mo standard)`
          : `24/7 ${machineType} in ${region}`,
    });

    if (!vmStopped && !Number.isFinite(explicitMonthlyOverride)) {
      lineItems.push({
        category: "network",
        label: "Default external IPv4 address",
        monthlyUsd: GCP_IPV4_MONTHLY_USD,
        sharedResourceKey: `${sharedHostKey}:ipv4`,
        note: "730 hours before credits. Use --live to check whether the VM stopped.",
      });
    }
    const diskListUsd = roundUsd(diskGb * 0.04);
    const diskEffectiveUsd = isFreeTierEligible && diskGb <= 30 ? 0 : diskListUsd;
    lineItems.push({
      category: "storage",
      label: `Boot Disk (${diskGb} GB pd-standard) & GCS SQLite Sync`,
      monthlyUsd: diskEffectiveUsd,
      listMonthlyUsd: roundUsd(diskListUsd + 0.02),
      sharedResourceKey: `${sharedHostKey}:disk`,
      note:
        diskEffectiveUsd === 0
          ? "Covered by GCP Always-Free Tier (<=30 GB pd-standard + <5 GB US GCS)"
          : `$0.04/GB-mo standard disk + ~$0.02/mo GCS snapshots`,
    });

    const secretCount =
      (cfg.GCP_RUNTIME_SECRETS || "").split(/\s+/).filter(Boolean).length + 1; // +1 for OAuth tarball
    const secretsUsd = secretCount <= 6 ? 0 : roundUsd((secretCount - 6) * 0.06);
    lineItems.push({
      category: "secrets",
      label: `Secret Manager (${secretCount} secret version${secretCount === 1 ? "" : "s"})`,
      monthlyUsd: secretsUsd,
      listMonthlyUsd: roundUsd(secretCount * 0.06),
      note:
        secretsUsd === 0
          ? "Covered by GCP Always-Free Tier (first 6 active secret versions free)"
          : "$0.06 per active secret version/month",
    });

    if (uiEnabled) {
      lineItems.push({
        category: "ui",
        label: "Cloud Run Dashboard + Google IAP (scale-to-zero)",
        monthlyUsd: 0,
        note: "min-instances=0 scales to zero when idle (first 2M requests/mo free; IAP is free)",
      });
    }

    if (!isFreeTierEligible && machineType === "e2-micro") {
      savingTips.push(
        `Move GCP_REGION="${region}" -> "us-east1" or "us-central1" to qualify for GCP's $0/mo Always-Free e2-micro tier.`,
      );
    }
    if (machineType !== "e2-micro" && (cfg.AGENT_MODE || "hybrid") !== "team") {
      savingTips.push(
        `Switch GCE_MACHINE_TYPE="${machineType}" -> "e2-micro" (with 4 GB swap) to save ~$${roundUsd(baseVmListUsd - 6.11)}/mo.`,
      );
    }
  } else if (
    ["azure", "digitalocean", "hetzner", "lightsail", "linode", "vultr", "vps"].includes(platform)
  ) {
    let ramMb = Number.parseInt(cfg.VPS_RAM_MB || "0", 10) || 0;
    if (options?.probeLive && sshHost) {
      const probeOut = tryProbeCommand("ssh", [
        "-o",
        "BatchMode=yes",
        "-o",
        "ConnectTimeout=4",
        sshHost,
        "cat /sys/class/dmi/id/sys_vendor 2>/dev/null || echo unknown; awk '/MemTotal/{printf \"%d\\n\", $2/1024}' /proc/meminfo 2>/dev/null || echo 0",
      ]);
      if (probeOut) {
        const [vendorLine, memLine] = probeOut.split(/\r?\n/);
        liveProbed = true;
        if (platform === "vps" && vendorLine) {
          platform = classifyVpsVendor(vendorLine);
        }
        const parsedMem = Number.parseInt(memLine || "0", 10);
        if (parsedMem > 0) ramMb = parsedMem;
      }
    }

    const tier = vpsMonthlyUsdFor(platform, ramMb);
    const serverUsd = Number.isFinite(explicitMonthlyOverride)
      ? explicitMonthlyOverride
      : tier.usd;
    const normalizedHost = sshHost || `${platform}-server`;
    hostSummary = `${PLATFORM_LABELS[platform]} (${normalizedHost}, ${tier.tierLabel})`;
    sharedHostKey = `ssh:${normalizedHost}`;

    lineItems.push({
      category: "compute",
      label: `${PLATFORM_LABELS[platform]} (${tier.tierLabel})`,
      monthlyUsd: roundUsd(serverUsd),
      listMonthlyUsd: roundUsd(serverUsd),
      sharedResourceKey: sharedHostKey,
      note: paused
        ? "Agent timer is PAUSED (0 AI runs), but fixed-rate VPS still bills until destroyed or co-hosted with active agents"
        : "Runs scheduled systemd timer + trigger watcher + self-hosted UI on one box (pack multiple agents here for $0 extra!)",
    });

    savingTips.push(
      `You can deploy additional LiftOff agents onto ${normalizedHost} at $0.00/mo extra infra cost (\`liftoff agents add <name> --share-host\`).`,
    );
  } else if (platform === "fly") {
    const ramMb = Number.parseInt(cfg.FLY_VM_MEMORY_MB || "1024", 10) || 1024;
    const baseFly = Number.isFinite(explicitMonthlyOverride)
      ? explicitMonthlyOverride
      : ramMb <= 256
        ? 1.94
        : ramMb <= 512
          ? 3.19
          : ramMb <= 1024
            ? 5.7
            : 11.4;
    const effectiveFly = paused ? 0 : baseFly;
    const appName = cfg.FLY_APP_NAME || slug;
    hostSummary = `Fly.io (${appName}, ${ramMb} MB)`;
    sharedHostKey = `fly:${appName}`;
    lineItems.push({
      category: "compute",
      label: `Fly.io Machine (shared-cpu-1x, ${ramMb} MB)`,
      monthlyUsd: roundUsd(effectiveFly),
      listMonthlyUsd: roundUsd(baseFly),
      sharedResourceKey: sharedHostKey,
      note: paused ? "Stopped Fly Machine ($0.00/mo compute)" : "24/7 Fly Machine + local/Tigris state",
    });
  } else if (platform === "cloudflare") {
    const containers = rawTarget === "cloudflare";
    const cfUsd = Number.isFinite(explicitMonthlyOverride)
      ? explicitMonthlyOverride
      : containers
        ? CLOUDFLARE_WORKERS_MONTHLY_USD
        : 0.0;
    hostSummary = containers ? "Cloudflare Containers + R2" : "Cloudflare R2 storage only";
    sharedHostKey = `cloudflare:${cfg.CLOUDFLARE_ACCOUNT_ID || path.resolve(repoDir)}`;
    lineItems.push({
      category: containers ? "compute" : "storage",
      label: containers ? "Cloudflare Workers Paid plan" : "R2 base fee",
      monthlyUsd: roundUsd(cfUsd),
      listMonthlyUsd: roundUsd(cfUsd),
      sharedResourceKey: sharedHostKey,
      note: "Excludes metered usage beyond the account allowance.",
    });
  } else if (platform === "render" || platform === "railway") {
    const basePaaS = Number.isFinite(explicitMonthlyOverride)
      ? explicitMonthlyOverride
      : platform === "render"
        ? 7.0
        : 5.0;
    const eff = paused ? 0 : basePaaS;
    hostSummary = PLATFORM_LABELS[platform];
    sharedHostKey = `${platform}:${slug}`;
    lineItems.push({
      category: "compute",
      label: `${PLATFORM_LABELS[platform]} Service`,
      monthlyUsd: roundUsd(eff),
      listMonthlyUsd: roundUsd(basePaaS),
      sharedResourceKey: sharedHostKey,
      note: paused ? "Service suspended ($0.00/mo)" : `Standard ${PLATFORM_LABELS[platform]} starter tier`,
    });
  } else {
    // docker or local
    const customUsd = Number.isFinite(explicitMonthlyOverride) ? explicitMonthlyOverride : 0;
    hostSummary =
      platform === "docker" ? "Self-Hosted Docker Host" : "Local Computer (Pre-Cloud)";
    sharedHostKey = `${platform}:localhost`;
    lineItems.push({
      category: "compute",
      label: platform === "docker" ? "Self-Hosted Docker Container" : "Local Laptop / Workstation",
      monthlyUsd: roundUsd(customUsd),
      listMonthlyUsd: roundUsd(customUsd),
      sharedResourceKey: sharedHostKey,
      note:
        platform === "local"
          ? "Keep this computer awake for scheduled runs. Cloud hosting costs extra."
          : "Runs on your existing Docker hardware ($0.00/mo cloud compute)",
    });
  }

  // 3. External S3-compatible bucket cost (if configured across VPS/Docker/Fly/etc.)
  if (storageBackend === "s3" && platform !== "cloudflare") {
    if (s3Endpoint.includes("r2.cloudflarestorage.com")) {
      lineItems.push({
        category: "storage",
        label: "Cloudflare R2 SQLite Sync (<10 GB Free Tier)",
        monthlyUsd: 0,
        note: "Zero egress fees + 10 GB/mo free storage",
      });
    } else if (s3Endpoint.includes("digitaloceanspaces.com")) {
      const spacesKey = `s3:do-spaces:${s3Endpoint}`;
      lineItems.push({
        category: "storage",
        label: "DigitalOcean Spaces Object Storage (250 GB base)",
        monthlyUsd: 5.0,
        listMonthlyUsd: 5.0,
        sharedResourceKey: spacesKey,
        note: "$5/mo subscription shared across all Spaces buckets in your DO account (or switch to STORAGE_BACKEND=local / Cloudflare R2 for $0!)",
      });
      savingTips.push(
        "Switch S3 sync from DigitalOcean Spaces ($5/mo) to STORAGE_BACKEND=local or Cloudflare R2 ($0/mo Free Tier) to save $5/mo.",
      );
    } else {
      lineItems.push({
        category: "storage",
        label: "S3-Compatible SQLite Snapshot Storage (<1 GB)",
        monthlyUsd: 0.02,
        listMonthlyUsd: 0.02,
        note: "Embedded SQLite + 90d compressed backups typically use <100 MB (~$0.02/mo)",
      });
    }
  }

  const standaloneMonthlyUsd = roundUsd(
    lineItems.reduce((sum, item) => sum + item.monthlyUsd, 0),
  );
  const listPriceMonthlyUsd = roundUsd(
    lineItems.reduce((sum, item) => sum + (item.listMonthlyUsd ?? item.monthlyUsd), 0),
  );
  const monthToDateUsd = roundUsd(standaloneMonthlyUsd * monthFraction);
  const usageThisMonth = readMonthlySqliteUsage(repoDir, now);
  const computeCurrentUsd = roundUsd(
    lineItems.filter((i) => i.category === "compute").reduce((s, i) => s + i.monthlyUsd, 0),
  );
  const capacity = assessHostCapacityAndUpgrade({
    hostKey: sharedHostKey,
    platform,
    hostLabel: hostSummary,
    currentMonthlyUsd: computeCurrentUsd,
    agentRepoDirs: [path.resolve(repoDir)],
    envOverrides: options?.envOverrides,
  });

  return {
    slug,
    name,
    repoDir: path.resolve(repoDir),
    paused,
    platform,
    platformLabel: PLATFORM_LABELS[platform],
    hostSummary,
    sharedHostKey,
    subscriptionCli: cli,
    apiKeyBillingAllowed,
    liveProbed,
    vmState,
    lineItems,
    standaloneMonthlyUsd,
    listPriceMonthlyUsd,
    monthToDateUsd,
    usageThisMonth,
    savingTips,
    capacity,
  };
}

/**
 * Computes deduplicated infrastructure cost across an entire fleet of agents, properly sharing
 * fixed VPS / VM / Spaces subscriptions when multiple agents run on the same server!
 */
export function estimateFleetInfraCost(
  repoDirs: string[],
  options?: EstimateCostOptions,
): FleetInfraCostReport {
  const now = options?.now ?? new Date();
  const daysInMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0)).getUTCDate();
  const daysElapsed = Math.max(1, now.getUTCDate());
  const monthFraction = daysElapsed / daysInMonth;

  const uniqueDirs = [...new Set(repoDirs.map((d) => path.resolve(d)))];
  const rawReports = uniqueDirs.map((dir) => estimateAgentInfraCost(dir, options));

  // Track shared resource keys (e.g. two agents deployed on the same $6/mo DigitalOcean Droplet)
  const resourceCost = new Map<string, { usd: number; listUsd: number; label: string; slugs: string[] }>();
  let unsharedMonthlyUsd = 0;
  let unsharedListUsd = 0;

  for (const rep of rawReports) {
    for (const item of rep.lineItems) {
      if (item.sharedResourceKey) {
        const prev = resourceCost.get(item.sharedResourceKey);
        if (!prev) {
          resourceCost.set(item.sharedResourceKey, {
            usd: item.monthlyUsd,
            listUsd: item.listMonthlyUsd ?? item.monthlyUsd,
            label: rep.hostSummary,
            slugs: [rep.slug],
          });
        } else {
          prev.usd = Math.max(prev.usd, item.monthlyUsd);
          prev.listUsd = Math.max(prev.listUsd, item.listMonthlyUsd ?? item.monthlyUsd);
          if (!prev.slugs.includes(rep.slug)) prev.slugs.push(rep.slug);
        }
      } else {
        unsharedMonthlyUsd += item.monthlyUsd;
        unsharedListUsd += item.listMonthlyUsd ?? item.monthlyUsd;
      }
    }
  }

  let sharedMonthlyTotal = 0;
  let sharedListTotal = 0;
  const hostGroups = new Map<string, { hostKey: string; label: string; monthlyUsd: number; agentSlugs: string[] }>();

  for (const [resKey, info] of resourceCost.entries()) {
    sharedMonthlyTotal += info.usd;
    sharedListTotal += info.listUsd;
    if (!resKey.endsWith(":disk") && !resKey.endsWith(":ipv4")) {
      hostGroups.set(resKey, {
        hostKey: resKey,
        label: info.label,
        monthlyUsd: roundUsd(info.usd + (resourceCost.get(`${resKey}:ipv4`)?.usd ?? 0)),
        agentSlugs: info.slugs,
      });
    }
  }

  const agentsWithShare = rawReports.map((rep) => {
    let effective = 0;
    let maxCoHosted = 1;
    for (const item of rep.lineItems) {
      if (item.sharedResourceKey) {
        const shared = resourceCost.get(item.sharedResourceKey)!;
        const count = Math.max(1, shared.slugs.length);
        maxCoHosted = Math.max(maxCoHosted, count);
        effective += shared.usd / count;
      } else {
        effective += item.monthlyUsd;
      }
    }
    return {
      ...rep,
      effectiveMonthlyUsd: roundUsd(effective),
      coHostedAgentsCount: maxCoHosted,
    };
  });

  const totalMonthlyUsd = roundUsd(sharedMonthlyTotal + unsharedMonthlyUsd);
  const totalListPriceMonthlyUsd = roundUsd(sharedListTotal + unsharedListUsd);
  const totalMonthToDateUsd = roundUsd(totalMonthlyUsd * monthFraction);
  const totalEstimatedApiSavingsUsd = roundUsd(
    rawReports.reduce((s, r) => s + r.usageThisMonth.estimatedApiSavingsUsd, 0),
  );

  const byHostKey = new Map<
    string,
    { platform: InfraPlatform; label: string; computeUsd: number; dirs: string[] }
  >();
  for (const rep of rawReports) {
    const computeUsd = roundUsd(
      rep.lineItems.filter((i) => i.category === "compute").reduce((s, i) => s + i.monthlyUsd, 0),
    );
    const prev = byHostKey.get(rep.sharedHostKey);
    if (!prev) {
      byHostKey.set(rep.sharedHostKey, {
        platform: rep.platform,
        label: rep.hostSummary,
        computeUsd,
        dirs: [rep.repoDir],
      });
    } else {
      prev.computeUsd = Math.max(prev.computeUsd, computeUsd);
      if (!prev.dirs.includes(rep.repoDir)) prev.dirs.push(rep.repoDir);
    }
  }
  const hostCapacityAssessments = [...byHostKey.entries()].map(([hKey, hInfo]) =>
    assessHostCapacityAndUpgrade({
      hostKey: hKey,
      platform: hInfo.platform,
      hostLabel: hInfo.label,
      currentMonthlyUsd: hInfo.computeUsd,
      agentRepoDirs: hInfo.dirs,
      envOverrides: options?.envOverrides,
    }),
  );

  return {
    generatedAt: now.toISOString(),
    daysElapsedInMonth: daysElapsed,
    daysInMonth,
    agents: agentsWithShare,
    sharedHosts: [...hostGroups.values()],
    hostCapacityAssessments,
    totalMonthlyUsd,
    totalListPriceMonthlyUsd,
    totalMonthToDateUsd,
    totalEstimatedApiSavingsUsd,
  };
}

export function formatFleetCostText(report: FleetInfraCostReport): string {
  const lines: string[] = [
    "=== LiftOff Infrastructure & AI Subscription Cost Report ===",
    "",
    "Hosting estimates exclude AI subscriptions, API charges and variable usage. Check your provider bill.",
    `Monthly hosting estimate:  $${report.totalMonthlyUsd.toFixed(2)} / mo${
      report.totalListPriceMonthlyUsd > report.totalMonthlyUsd
        ? `  (standard list without free-tier credits: $${report.totalListPriceMonthlyUsd.toFixed(2)}/mo)`
        : ""
    }`,
    `Month-to-date estimate:    $${report.totalMonthToDateUsd.toFixed(2)}  (day ${report.daysElapsedInMonth}/${report.daysInMonth} of month)`,
  ];

  if (report.totalEstimatedApiSavingsUsd > 0) {
    lines.push(
      `Est. API Token Savings:    ~$${report.totalEstimatedApiSavingsUsd.toFixed(2)} saved this month via subscription CLI`,
    );
  }
  lines.push("");

  for (const ag of report.agents) {
    const stateTag = ag.paused ? " [PAUSED]" : "";
    const coTag =
      ag.coHostedAgentsCount > 1
        ? `, shared across ${ag.coHostedAgentsCount} agents ($${ag.effectiveMonthlyUsd.toFixed(2)}/mo effective share)`
        : "";
    lines.push(`• ${ag.name} (${ag.slug})${stateTag}`);
    lines.push(`  Platform: ${ag.hostSummary}${coTag}`);
    for (const li of ag.lineItems) {
      lines.push(`    - ${li.label}: $${li.monthlyUsd.toFixed(2)}/mo (${li.note})`);
    }
    for (const tip of ag.savingTips) {
      lines.push(`    * Tip: ${tip}`);
    }
    lines.push("");
  }

  if (report.hostCapacityAssessments.length > 0) {
    lines.push("=== VM / Server Capacity & Upgrade Safety ===");
    for (const cap of report.hostCapacityAssessments) {
      const tag =
        cap.status === "upgrade_recommended"
          ? "[UPGRADE RECOMMENDED]"
          : cap.status === "warning"
            ? "[HEADROOM WARNING]"
            : "[HEALTHY]";
      lines.push(`• ${tag} ${cap.hostLabel}: ${cap.summary}`);
      if (cap.recommendedUpgrade) {
        const up = cap.recommendedUpgrade;
        lines.push(
          `    -> Upgrade: ${up.currentTierLabel} ($${up.currentMonthlyUsd.toFixed(2)}/mo) -> ${up.nextTierLabel} ($${up.nextMonthlyUsd.toFixed(2)}/mo, +$${up.monthlyDeltaUsd.toFixed(2)}/mo delta)`,
        );
        lines.push(`    -> Action:  ${up.configHint}`);
        lines.push(`    -> Mesh:    ${up.scaleOutHint}`);
      }
    }
  }

  return lines.join("\n").trim();
}
