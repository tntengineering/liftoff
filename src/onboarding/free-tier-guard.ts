import fs from "node:fs";
import path from "node:path";
import { parseEnvFileContent } from "../config.ts";
import { resolveOpenModelSpec } from "./open-models.ts";

export type CloudDeployTarget =
  | "gcp"
  | "cloudflare"
  | "aws"
  | "azure"
  | "digitalocean"
  | "linode"
  | "fly"
  | "hetzner"
  | "ssh"
  | "docker";

export type BillingFailsafePolicy = "confirm" | "strict-free" | "allow-paid";

export interface FreeTierFailsafeEvaluation {
  cloud: CloudDeployTarget;
  policy: BillingFailsafePolicy;
  startsOnFreeInfra: boolean;
  allowedToProceed: boolean;
  requiresPaidApproval: boolean;
  currentFreeBaselineUsd: 0;
  estimatedMonthlyUsd: number;
  monthlyDeltaFromFreeUsd: number;
  tierSummary: string;
  freeTierWindowNote: string;
  estimatedPeakRamMb: number;
  configuredRamMb: number;
  reasons: string[];
  freeAlternatives: string[];
  approvalCommandHint: string;
}

const GCP_ALWAYS_FREE_REGIONS = new Set(["us-east1", "us-central1", "us-west1"]);

export function parseBillingFailsafePolicy(raw?: string): BillingFailsafePolicy {
  const clean = (raw ?? "").trim().toLowerCase();
  if (clean === "strict-free" || clean === "strict") return "strict-free";
  if (clean === "allow-paid" || clean === "paid") return "allow-paid";
  return "confirm";
}

function roundUsd(n: number): number {
  return Math.round(n * 100) / 100;
}

export function evaluateFreeTierFailsafe(opts: {
  repoDir: string;
  cloud: CloudDeployTarget;
  requestedModel?: string;
  requestedMachine?: string;
  requestedRegion?: string;
  allowPaidFlag?: boolean;
  strictFreeFlag?: boolean;
  envOverrides?: Record<string, string>;
}): FreeTierFailsafeEvaluation {
  const cfgPath = path.join(opts.repoDir, "agent.config.env");
  const exPath = path.join(opts.repoDir, "agent.config.env.example");
  const baseCfg = fs.existsSync(cfgPath)
    ? parseEnvFileContent(fs.readFileSync(cfgPath, "utf8"))
    : fs.existsSync(exPath)
      ? parseEnvFileContent(fs.readFileSync(exPath, "utf8"))
      : {};
  const cfg: Record<string, string> = { ...baseCfg, ...(opts.envOverrides ?? {}) };

  const policy: BillingFailsafePolicy = opts.strictFreeFlag
    ? "strict-free"
    : parseBillingFailsafePolicy(cfg.AGENT_BILLING_FAILSAFE ?? process.env.AGENT_BILLING_FAILSAFE);

  const effectiveCli = opts.requestedModel
    ? "ollama"
    : (cfg.AGENT_CLI ?? "claude").trim().toLowerCase();
  const effectiveModel = (opts.requestedModel ?? cfg.AGENT_MODEL ?? "").trim();
  const explicitOpenModel = (opts.requestedModel ?? cfg.AGENT_OPEN_MODEL ?? "").trim();
  const mode = (cfg.AGENT_MODE ?? "hybrid").trim().toLowerCase();

  let teamWorkers = 2;
  const teamPath = path.join(opts.repoDir, "agent", "team.json");
  if (mode === "team" && fs.existsSync(teamPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(teamPath, "utf8")) as { maxConcurrency?: number };
      if (typeof parsed.maxConcurrency === "number" && parsed.maxConcurrency > 0) {
        teamWorkers = parsed.maxConcurrency;
      }
    } catch {
      // Keep default concurrency estimate when team.json is unreadable
    }
  }

  const openModel = explicitOpenModel
    ? resolveOpenModelSpec(explicitOpenModel)
    : effectiveCli === "ollama"
      ? resolveOpenModelSpec(effectiveModel)
      : null;
  const baseOsAndNodeMb = opts.cloud === "cloudflare" ? 128 : 340;
  const modeRamMb = mode === "team" ? teamWorkers * 190 : 190;
  const modelRamMb = openModel ? openModel.weightsRamMb : 0;
  const estimatedPeakRamMb = baseOsAndNodeMb + modeRamMb + modelRamMb;

  let startsOnFreeInfra = false;
  let estimatedMonthlyUsd = 0;
  let configuredRamMb = 1024;
  let tierSummary = "";
  let freeTierWindowNote = "";
  const reasons: string[] = [];

  if (opts.cloud === "gcp") {
    const region = (opts.requestedRegion ?? cfg.GCP_REGION ?? "us-east1").trim() || "us-east1";
    const machine = (opts.requestedMachine ?? cfg.GCE_MACHINE_TYPE ?? "e2-micro").trim() || "e2-micro";
    const diskGb = Number.parseInt(cfg.GCE_DISK_SIZE_GB ?? "20", 10) || 20;
    const machineSpecs: Record<string, { ramMb: number; usd: number }> = {
      "e2-micro": { ramMb: 1024, usd: 6.11 },
      "e2-small": { ramMb: 2048, usd: 12.23 },
      "e2-medium": { ramMb: 4096, usd: 24.46 },
      "e2-standard-2": { ramMb: 8192, usd: 48.92 },
      "e2-standard-4": { ramMb: 16384, usd: 97.83 },
      "e2-standard-8": { ramMb: 32768, usd: 195.66 },
    };
    const spec = machineSpecs[machine] ?? { ramMb: 4096, usd: 24.46 };
    configuredRamMb = spec.ramMb;
    const regionFree = GCP_ALWAYS_FREE_REGIONS.has(region);
    const diskFree = diskGb <= 30;
    startsOnFreeInfra = machine === "e2-micro" && regionFree && diskFree;
    estimatedMonthlyUsd = startsOnFreeInfra ? 0 : roundUsd(spec.usd + (diskFree ? 0 : diskGb * 0.04));
    tierSummary = `Google Cloud ${machine} (${configuredRamMb} MB RAM + 4 GB swap) in ${region}`;
    freeTierWindowNote = startsOnFreeInfra
      ? "Always-Free GCP tier (1st e2-micro in us-east1/us-central1/us-west1 + <=30 GB standard disk + Cloud Run scale-to-zero)."
      : "Exceeds Always-Free GCP e2-micro envelope.";

    if (!regionFree && machine === "e2-micro") {
      reasons.push(
        `GCP region "${region}" is outside the Always-Free regions (us-east1, us-central1, us-west1), adding +$${estimatedMonthlyUsd.toFixed(2)}/mo.`,
      );
    }
    if (machine !== "e2-micro") {
      reasons.push(
        `Machine type "${machine}" is a paid GCE instance ($${estimatedMonthlyUsd.toFixed(2)}/mo vs $0.00/mo e2-micro).`,
      );
    }
    if (!diskFree) {
      reasons.push(`Boot disk (${diskGb} GB) exceeds the 30 GB Always-Free limit.`);
    }
  } else if (opts.cloud === "cloudflare") {
    const workersPaid = (cfg.CLOUDFLARE_WORKERS_PAID ?? "false").toLowerCase() === "true";
    configuredRamMb = 1024;
    startsOnFreeInfra = !workersPaid;
    estimatedMonthlyUsd = workersPaid ? 5.0 : 0;
    tierSummary = workersPaid
      ? "Cloudflare Workers Paid + R2 + Access ($5.00/mo)"
      : "Cloudflare Free Tier (R2 <10 GB + Zero Trust Access <=50 users)";
    freeTierWindowNote = "Always-Free R2 (<10 GB, zero egress) and Cloudflare Access (<=50 seats).";
    if (workersPaid) {
      reasons.push("CLOUDFLARE_WORKERS_PAID=true enables the $5.00/mo Workers Paid plan.");
    }
    if (openModel) {
      startsOnFreeInfra = false;
      estimatedMonthlyUsd = Math.max(estimatedMonthlyUsd, 5.0);
      reasons.push(
        `Self-hosted Ollama model "${openModel.id}" requires a Linux VM rather than stateless Cloudflare R2/Access alone.`,
      );
    }
  } else if (opts.cloud === "azure") {
    const vmSize = (opts.requestedMachine ?? cfg.AZURE_VM_SIZE ?? "Standard_B1s").trim() || "Standard_B1s";
    const azSpecs: Record<string, { ramMb: number; usd: number }> = {
      Standard_B1s: { ramMb: 1024, usd: 7.59 },
      Standard_B1ms: { ramMb: 2048, usd: 15.18 },
      Standard_B2s: { ramMb: 4096, usd: 30.37 },
      Standard_B2ms: { ramMb: 8192, usd: 60.74 },
      Standard_B4ms: { ramMb: 16384, usd: 121.47 },
      Standard_B8ms: { ramMb: 32768, usd: 242.94 },
    };
    const spec = azSpecs[vmSize] ?? { ramMb: 2048, usd: 15.18 };
    configuredRamMb = spec.ramMb;
    startsOnFreeInfra = vmSize === "Standard_B1s";
    estimatedMonthlyUsd = startsOnFreeInfra ? 0 : spec.usd;
    tierSummary = `Azure ${vmSize} (${configuredRamMb} MB RAM)`;
    freeTierWindowNote = startsOnFreeInfra
      ? "Included at $0.00/mo for 12 months on eligible Azure Free Accounts (750 hrs/mo Standard_B1s; $7.59/mo standard rate afterward)."
      : `Paid Azure VM tier ($${spec.usd.toFixed(2)}/mo).`;
    if (!startsOnFreeInfra) {
      reasons.push(
        `Azure VM size "${vmSize}" bills at $${spec.usd.toFixed(2)}/mo (Standard_B1s is the free-tier default).`,
      );
    }
  } else if (opts.cloud === "aws") {
    const bundle = (opts.requestedMachine ?? cfg.LIGHTSAIL_BUNDLE ?? "micro_3_0").trim() || "micro_3_0";
    const awsSpecs: Record<string, { ramMb: number; usd: number }> = {
      nano_3_0: { ramMb: 512, usd: 3.5 },
      micro_3_0: { ramMb: 1024, usd: 5.0 },
      small_3_0: { ramMb: 2048, usd: 10.0 },
      medium_3_0: { ramMb: 4096, usd: 20.0 },
      large_3_0: { ramMb: 8192, usd: 40.0 },
      xlarge_3_0: { ramMb: 16384, usd: 80.0 },
      "2xlarge_3_0": { ramMb: 32768, usd: 160.0 },
    };
    const spec = awsSpecs[bundle] ?? { ramMb: 1024, usd: 5.0 };
    configuredRamMb = spec.ramMb;
    startsOnFreeInfra = bundle === "micro_3_0" || bundle === "nano_3_0";
    estimatedMonthlyUsd = startsOnFreeInfra ? 0 : spec.usd;
    tierSummary = `AWS Lightsail ${bundle} (${configuredRamMb} MB RAM)`;
    freeTierWindowNote = startsOnFreeInfra
      ? "Included at $0.00/mo for the first 90 days on eligible AWS Lightsail accounts ($3.50-$5.00/mo afterward)."
      : `Paid AWS Lightsail bundle ($${spec.usd.toFixed(2)}/mo).`;
    if (!startsOnFreeInfra) {
      reasons.push(
        `AWS Lightsail bundle "${bundle}" is outside the free 90-day micro/nano tier ($${spec.usd.toFixed(2)}/mo).`,
      );
    }
  } else if (opts.cloud === "docker") {
    configuredRamMb = 4096;
    startsOnFreeInfra = true;
    estimatedMonthlyUsd = 0;
    tierSummary = "Self-hosted Docker Compose container on your existing host";
    freeTierWindowNote = "$0.00/mo extra cloud compute on hardware you already run.";
  } else if (opts.cloud === "digitalocean") {
    const sz = (opts.requestedMachine ?? cfg.DO_DROPLET_SIZE ?? "s-1vcpu-1gb").trim();
    configuredRamMb = sz.includes("32gb")
      ? 32768
      : sz.includes("16gb")
        ? 16384
        : sz.includes("8gb")
          ? 8192
          : sz.includes("4gb")
            ? 4096
            : sz.includes("2gb")
              ? 2048
              : 1024;
    estimatedMonthlyUsd =
      configuredRamMb >= 32768
        ? 192
        : configuredRamMb >= 16384
          ? 96
          : configuredRamMb >= 8192
            ? 48
            : configuredRamMb >= 4096
              ? 24
              : configuredRamMb >= 2048
                ? 12
                : 6;
    startsOnFreeInfra = false;
    tierSummary = `DigitalOcean Droplet ${sz} (${configuredRamMb} MB RAM)`;
    freeTierWindowNote = "DigitalOcean has no permanent $0/mo VM tier.";
    reasons.push(`DigitalOcean Droplet "${sz}" is a paid VM ($${estimatedMonthlyUsd.toFixed(2)}/mo).`);
  } else if (opts.cloud === "linode") {
    const tp = (opts.requestedMachine ?? cfg.LINODE_TYPE ?? "g6-nanode-1").trim();
    configuredRamMb = tp.includes("standard-4") ? 8192 : tp.includes("standard-2") ? 4096 : tp.includes("standard-1") ? 2048 : 1024;
    estimatedMonthlyUsd = configuredRamMb >= 8192 ? 48 : configuredRamMb >= 4096 ? 24 : configuredRamMb >= 2048 ? 12 : 5;
    startsOnFreeInfra = false;
    tierSummary = `Linode ${tp} (${configuredRamMb} MB RAM)`;
    freeTierWindowNote = "Linode Nanode starts at $5.00/mo (no permanent $0/mo tier).";
    reasons.push(`Linode instance "${tp}" is a paid VM ($${estimatedMonthlyUsd.toFixed(2)}/mo).`);
  } else if (opts.cloud === "hetzner") {
    const tp = (opts.requestedMachine ?? cfg.HETZNER_SERVER_TYPE ?? "cx22").trim();
    configuredRamMb = tp === "cx52" ? 32768 : tp === "cx42" ? 16384 : tp === "cx32" ? 8192 : 4096;
    estimatedMonthlyUsd = tp === "cx52" ? 36.9 : tp === "cx42" ? 18.5 : tp === "cx32" ? 8.5 : 4.5;
    startsOnFreeInfra = false;
    tierSummary = `Hetzner Cloud ${tp} (${configuredRamMb} MB RAM)`;
    freeTierWindowNote = "Hetzner CX22 starts at ~$4.50/mo (4 GB RAM, no permanent $0/mo tier).";
    reasons.push(`Hetzner Cloud "${tp}" is a paid VM ($${estimatedMonthlyUsd.toFixed(2)}/mo).`);
  } else if (opts.cloud === "fly") {
    const mem = Number.parseInt(cfg.FLY_VM_MEMORY_MB ?? "512", 10) || 512;
    configuredRamMb = mem;
    estimatedMonthlyUsd = mem <= 256 ? 1.94 : mem <= 512 ? 3.19 : mem <= 1024 ? 5.7 : 11.4;
    startsOnFreeInfra = false;
    tierSummary = `Fly.io Machine (${configuredRamMb} MB RAM)`;
    freeTierWindowNote = "Fly.io Machines bill by uptime (~$1.94-$5.70/mo).";
    reasons.push(`Fly.io 24/7 Machine bills ~$${estimatedMonthlyUsd.toFixed(2)}/mo.`);
  } else {
    configuredRamMb = Number.parseInt(cfg.VPS_RAM_MB ?? "1024", 10) || 1024;
    startsOnFreeInfra = true;
    estimatedMonthlyUsd = 0;
    tierSummary = "Existing SSH Linux host ($0.00/mo incremental cloud spend)";
    freeTierWindowNote = "Deploys onto an SSH server you already operate.";
  }

  // Workload vs container/VM memory ceiling check: prevent deploying a workload onto a free 1 GB VM
  // when open-weight weights or parallel workers will exceed RAM and force a paid resize!
  const effectiveCeilingMb =
    openModel?.fitsFreeOneGbVmWithSwap && configuredRamMb === 1024 ? 1150 : configuredRamMb;
  if (opts.cloud !== "docker" && estimatedPeakRamMb > effectiveCeilingMb) {
    startsOnFreeInfra = false;
    const minPaidUsd =
      openModel && openModel.recommendedHostRamMb >= 8192
        ? 8.5
        : openModel && openModel.recommendedHostRamMb >= 4096
          ? 4.5
          : 6.0;
    if (estimatedMonthlyUsd === 0) {
      estimatedMonthlyUsd = minPaidUsd;
    }
    reasons.push(
      openModel
        ? `Open-weight model "${openModel.id}" requires ~${openModel.weightsRamMb} MB for model weights (~${estimatedPeakRamMb} MB total RSS), exceeding ${configuredRamMb} MB RAM on ${tierSummary}. Recommended VM RAM: ${openModel.recommendedHostRamMb} MB (~$${minPaidUsd.toFixed(2)}+/mo on Hetzner CX22/CX32 or resized cloud VM).`
        : `Configured workload (~${estimatedPeakRamMb} MB peak RAM) exceeds ${configuredRamMb} MB RAM on ${tierSummary}, requiring a paid VM tier (~+$${minPaidUsd.toFixed(2)}/mo).`,
    );
  }

  const freeAlternatives = [
    "Deploy on Google Cloud Always-Free tier ($0.00/mo e2-micro in us-east1): liftoff deploy -c gcp",
    "Deploy state + Zero-Trust UI on Cloudflare Free Tier ($0.00/mo R2 + Access): liftoff deploy -c cloudflare",
    openModel && !openModel.fitsFreeOneGbVmWithSwap
      ? "Use a compact free-tier open model on 1 GB VMs (`liftoff deploy -c gcp --model qwen3:0.6b`) or use your flat-rate Claude/Codex/Gemini subscription where inference runs off-VM."
      : "Co-host additional agents on an existing server at $0.00/mo incremental cost (`liftoff agents add <name> --share-host`).",
  ];

  const requiresPaidApproval = !startsOnFreeInfra && estimatedMonthlyUsd > 0;
  const explicitlyApproved = Boolean(opts.allowPaidFlag) || policy === "allow-paid";
  const allowedToProceed =
    !requiresPaidApproval || (policy !== "strict-free" && explicitlyApproved);

  const modelArg = opts.requestedModel ? ` --model ${opts.requestedModel}` : "";
  const machineArg = opts.requestedMachine ? ` --machine ${opts.requestedMachine}` : "";
  const approvalCommandHint =
    policy === "strict-free"
      ? `AGENT_BILLING_FAILSAFE="strict-free" is active. Unset strict-free or use a $0.00/mo free target (liftoff deploy -c gcp).`
      : `liftoff deploy -c ${opts.cloud}${modelArg}${machineArg} --allow-paid`;

  return {
    cloud: opts.cloud,
    policy,
    startsOnFreeInfra,
    allowedToProceed,
    requiresPaidApproval,
    currentFreeBaselineUsd: 0,
    estimatedMonthlyUsd: roundUsd(estimatedMonthlyUsd),
    monthlyDeltaFromFreeUsd: roundUsd(estimatedMonthlyUsd),
    tierSummary,
    freeTierWindowNote,
    estimatedPeakRamMb,
    configuredRamMb,
    reasons,
    freeAlternatives,
    approvalCommandHint,
  };
}

export function formatFreeTierFailsafeMessage(evalResult: FreeTierFailsafeEvaluation): string {
  const lines = [
    `[Billing Failsafe] Paid cloud infrastructure blocked before provisioning (+$${evalResult.monthlyDeltaFromFreeUsd.toFixed(2)}/mo over $0.00/mo free baseline).`,
    `Target: ${evalResult.tierSummary}`,
    "",
    "Why this leaves the $0.00/mo free tier:",
    ...evalResult.reasons.map((r) => `  - ${r}`),
    "",
    "$0.00/mo free-tier options you can run right now:",
    ...evalResult.freeAlternatives.map((a) => `  - ${a}`),
    "",
    `To approve ~$${evalResult.estimatedMonthlyUsd.toFixed(2)}/mo and deploy anyway:`,
    `  ${evalResult.approvalCommandHint}`,
  ];
  return lines.join("\n");
}
