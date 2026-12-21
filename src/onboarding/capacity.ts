import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseEnvFileContent } from "../config.ts";
import type { InfraPlatform } from "./cost.ts";
import { resolveOpenModelSpec } from "./open-models.ts";

export interface VmTierSpec {
  id: string;
  label: string;
  ramMb: number;
  vcpus: number;
  monthlyUsd: number;
}

export interface UpgradeRecommendation {
  currentTierLabel: string;
  currentRamMb: number;
  currentMonthlyUsd: number;
  nextTierId: string;
  nextTierLabel: string;
  nextRamMb: number;
  nextMonthlyUsd: number;
  monthlyDeltaUsd: number;
  configHint: string;
  scaleOutHint: string;
}

export interface HostCapacityAssessment {
  hostKey: string;
  platform: InfraPlatform;
  hostLabel: string;
  activeAgentsCount: number;
  totalRamMb: number;
  estimatedPeakRamMb: number;
  utilizationPercent: number;
  liveAvailableRamMb?: number;
  status: "healthy" | "warning" | "upgrade_recommended";
  freeTierUpgradeRequired?: boolean;
  summary: string;
  reasons: string[];
  recommendedUpgrade?: UpgradeRecommendation;
}

const TIER_LADDERS: Record<string, VmTierSpec[]> = {
  gcp: [
    { id: "e2-micro", label: "e2-micro (1 GB RAM, 2 shared vCPU)", ramMb: 1024, vcpus: 2, monthlyUsd: 6.11 },
    { id: "e2-small", label: "e2-small (2 GB RAM, 2 shared vCPU)", ramMb: 2048, vcpus: 2, monthlyUsd: 12.23 },
    { id: "e2-medium", label: "e2-medium (4 GB RAM, 2 shared vCPU)", ramMb: 4096, vcpus: 2, monthlyUsd: 24.46 },
    { id: "e2-standard-2", label: "e2-standard-2 (8 GB RAM, 2 vCPU)", ramMb: 8192, vcpus: 2, monthlyUsd: 48.92 },
    { id: "e2-standard-4", label: "e2-standard-4 (16 GB RAM, 4 vCPU)", ramMb: 16384, vcpus: 4, monthlyUsd: 97.83 },
  ],
  azure: [
    { id: "Standard_B1s", label: "Standard_B1s (1 GB RAM, 1 vCPU)", ramMb: 1024, vcpus: 1, monthlyUsd: 7.59 },
    { id: "Standard_B1ms", label: "Standard_B1ms (2 GB RAM, 1 vCPU)", ramMb: 2048, vcpus: 1, monthlyUsd: 15.18 },
    { id: "Standard_B2s", label: "Standard_B2s (4 GB RAM, 2 vCPU)", ramMb: 4096, vcpus: 2, monthlyUsd: 30.37 },
    { id: "Standard_B2ms", label: "Standard_B2ms (8 GB RAM, 2 vCPU)", ramMb: 8192, vcpus: 2, monthlyUsd: 60.74 },
  ],
  digitalocean: [
    { id: "s-1vcpu-512mb-10gb", label: "512 MB Basic Droplet", ramMb: 512, vcpus: 1, monthlyUsd: 4.0 },
    { id: "s-1vcpu-1gb", label: "1 GB Basic Droplet", ramMb: 1024, vcpus: 1, monthlyUsd: 6.0 },
    { id: "s-1vcpu-2gb", label: "2 GB Basic Droplet", ramMb: 2048, vcpus: 1, monthlyUsd: 12.0 },
    { id: "s-2vcpu-4gb", label: "4 GB Basic Droplet (2 vCPU)", ramMb: 4096, vcpus: 2, monthlyUsd: 24.0 },
    { id: "s-4vcpu-8gb", label: "8 GB Basic Droplet (4 vCPU)", ramMb: 8192, vcpus: 4, monthlyUsd: 48.0 },
    { id: "s-4vcpu-16gb-amd", label: "16 GB General Droplet (4 vCPU)", ramMb: 16384, vcpus: 4, monthlyUsd: 84.0 },
  ],
  lightsail: [
    { id: "nano_3_0", label: "512 MB Lightsail (nano)", ramMb: 512, vcpus: 2, monthlyUsd: 3.5 },
    { id: "micro_3_0", label: "1 GB Lightsail (micro)", ramMb: 1024, vcpus: 2, monthlyUsd: 5.0 },
    { id: "small_3_0", label: "2 GB Lightsail (small)", ramMb: 2048, vcpus: 2, monthlyUsd: 10.0 },
    { id: "medium_3_0", label: "4 GB Lightsail (medium)", ramMb: 4096, vcpus: 2, monthlyUsd: 20.0 },
    { id: "large_3_0", label: "8 GB Lightsail (large)", ramMb: 8192, vcpus: 2, monthlyUsd: 40.0 },
  ],
  hetzner: [
    { id: "cx22", label: "CX22 (4 GB RAM, 2 vCPU)", ramMb: 4096, vcpus: 2, monthlyUsd: 4.5 },
    { id: "cx32", label: "CX32 (8 GB RAM, 4 vCPU)", ramMb: 8192, vcpus: 4, monthlyUsd: 8.5 },
    { id: "cx42", label: "CX42 (16 GB RAM, 8 vCPU)", ramMb: 16384, vcpus: 8, monthlyUsd: 18.5 },
  ],
  linode: [
    { id: "g6-nanode-1", label: "Nanode 1 GB", ramMb: 1024, vcpus: 1, monthlyUsd: 5.0 },
    { id: "g6-standard-1", label: "Linode 2 GB", ramMb: 2048, vcpus: 1, monthlyUsd: 12.0 },
    { id: "g6-standard-2", label: "Linode 4 GB", ramMb: 4096, vcpus: 2, monthlyUsd: 24.0 },
    { id: "g6-standard-4", label: "Linode 8 GB", ramMb: 8192, vcpus: 4, monthlyUsd: 48.0 },
  ],
  vultr: [
    { id: "vc2-1c-1gb", label: "1 GB Cloud Compute", ramMb: 1024, vcpus: 1, monthlyUsd: 6.0 },
    { id: "vc2-1c-2gb", label: "2 GB Cloud Compute", ramMb: 2048, vcpus: 1, monthlyUsd: 12.0 },
    { id: "vc2-2c-4gb", label: "4 GB Cloud Compute", ramMb: 4096, vcpus: 2, monthlyUsd: 24.0 },
    { id: "vc2-4c-8gb", label: "8 GB Cloud Compute", ramMb: 8192, vcpus: 4, monthlyUsd: 48.0 },
  ],
  fly: [
    { id: "shared-cpu-1x-512mb", label: "Fly Machine 512 MB", ramMb: 512, vcpus: 1, monthlyUsd: 3.19 },
    { id: "shared-cpu-1x-1gb", label: "Fly Machine 1 GB", ramMb: 1024, vcpus: 1, monthlyUsd: 5.7 },
    { id: "shared-cpu-2x-2gb", label: "Fly Machine 2 GB", ramMb: 2048, vcpus: 2, monthlyUsd: 10.7 },
    { id: "shared-cpu-2x-4gb", label: "Fly Machine 4 GB", ramMb: 4096, vcpus: 2, monthlyUsd: 20.7 },
    { id: "shared-cpu-4x-8gb", label: "Fly Machine 8 GB", ramMb: 8192, vcpus: 4, monthlyUsd: 41.4 },
  ],
  render: [
    { id: "starter", label: "Render Starter (512 MB RAM)", ramMb: 512, vcpus: 1, monthlyUsd: 7.0 },
    { id: "standard", label: "Render Standard (2 GB RAM)", ramMb: 2048, vcpus: 1, monthlyUsd: 25.0 },
    { id: "pro", label: "Render Pro (4 GB RAM, 2 CPU)", ramMb: 4096, vcpus: 2, monthlyUsd: 85.0 },
    { id: "pro-plus", label: "Render Pro Plus (8 GB RAM, 4 CPU)", ramMb: 8192, vcpus: 4, monthlyUsd: 175.0 },
  ],
  railway: [
    { id: "railway-1gb", label: "Railway ~1 GB Container", ramMb: 1024, vcpus: 1, monthlyUsd: 5.0 },
    { id: "railway-2gb", label: "Railway ~2 GB Container", ramMb: 2048, vcpus: 2, monthlyUsd: 10.0 },
    { id: "railway-4gb", label: "Railway ~4 GB Container", ramMb: 4096, vcpus: 2, monthlyUsd: 20.0 },
    { id: "railway-8gb", label: "Railway ~8 GB Container", ramMb: 8192, vcpus: 4, monthlyUsd: 40.0 },
  ],
  vps: [
    { id: "vps-1gb", label: "1 GB Linux VPS", ramMb: 1024, vcpus: 1, monthlyUsd: 5.0 },
    { id: "vps-2gb", label: "2 GB Linux VPS", ramMb: 2048, vcpus: 2, monthlyUsd: 10.0 },
    { id: "vps-4gb", label: "4 GB Linux VPS", ramMb: 4096, vcpus: 2, monthlyUsd: 20.0 },
    { id: "vps-8gb", label: "8 GB Linux VPS", ramMb: 8192, vcpus: 4, monthlyUsd: 40.0 },
  ],
};

function roundUsd(n: number): number {
  return Math.round(n * 100) / 100;
}

function inferConfiguredRamMb(platform: InfraPlatform, cfg: Record<string, string>): number {
  const explicitRam = Number.parseInt(cfg.HOST_RAM_MB ?? "", 10);
  if (Number.isFinite(explicitRam) && explicitRam >= 256) {
    return explicitRam;
  }

  if (platform === "gcp") {
    const mt = (cfg.GCE_MACHINE_TYPE ?? "e2-micro").trim().toLowerCase();
    const match = TIER_LADDERS.gcp!.find((t) => t.id === mt);
    return match?.ramMb ?? 1024;
  }
  if (platform === "digitalocean") {
    const sz = (cfg.DO_DROPLET_SIZE ?? "s-1vcpu-1gb").trim().toLowerCase();
    if (sz.includes("512mb")) return 512;
    if (sz.includes("16gb")) return 16384;
    if (sz.includes("8gb")) return 8192;
    if (sz.includes("4gb")) return 4096;
    if (sz.includes("2gb")) return 2048;
    return 1024;
  }
  if (platform === "lightsail") {
    const b = (cfg.LIGHTSAIL_BUNDLE ?? "micro_3_0").trim().toLowerCase();
    if (b.startsWith("nano")) return 512;
    if (b.startsWith("small")) return 2048;
    if (b.startsWith("medium")) return 4096;
    if (b.startsWith("large")) return 8192;
    return 1024;
  }
  if (platform === "azure") {
    const sz = (cfg.AZURE_VM_SIZE ?? "Standard_B1s").trim().toLowerCase();
    if (sz.includes("b2ms")) return 8192;
    if (sz.includes("b2s")) return 4096;
    if (sz.includes("b1ms")) return 2048;
    return 1024;
  }
  if (platform === "hetzner") return 4096;
  if (platform === "render") {
    const plan = (cfg.RENDER_PLAN ?? "starter").trim().toLowerCase();
    if (plan === "pro-plus") return 8192;
    if (plan === "pro") return 4096;
    if (plan === "standard") return 2048;
    return 512;
  }
  if (platform === "fly") return 1024;
  if (platform === "railway") return 1024;
  if (platform === "local" || platform === "docker") {
    return Math.round(os.totalmem() / (1024 * 1024));
  }
  return 1024;
}

function readAgentWorkloadFootprint(repoDir: string): {
  paused: boolean;
  ramMb: number;
  usesLocalOllama: boolean;
  isTeamMode: boolean;
  teamConcurrency: number;
  uiOnSameBox: boolean;
  rawCfg: Record<string, string>;
} {
  const cfgPath = path.join(repoDir, "agent.config.env");
  const exPath = path.join(repoDir, "agent.config.env.example");
  const rawCfg = fs.existsSync(cfgPath)
    ? parseEnvFileContent(fs.readFileSync(cfgPath, "utf8"))
    : fs.existsSync(exPath)
      ? parseEnvFileContent(fs.readFileSync(exPath, "utf8"))
      : {};

  const paused = ["1", "true", "yes"].includes((rawCfg.AGENT_PAUSED ?? "").trim().toLowerCase());
  const cli = (rawCfg.AGENT_CLI ?? "claude").trim().toLowerCase();
  const mode = (rawCfg.AGENT_MODE ?? "hybrid").trim().toLowerCase();
  const ollamaHost = (rawCfg.OLLAMA_HOST ?? "http://127.0.0.1:11434").trim().toLowerCase();
  const usesLocalOllama =
    cli === "ollama" &&
    (ollamaHost.includes("127.0.0.1") || ollamaHost.includes("localhost") || !rawCfg.OLLAMA_HOST);

  let teamConcurrency = 2;
  const teamPath = path.join(repoDir, "agent", "team.json");
  if (mode === "team" && fs.existsSync(teamPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(teamPath, "utf8")) as { maxConcurrency?: number };
      if (typeof parsed.maxConcurrency === "number" && parsed.maxConcurrency > 0) {
        teamConcurrency = parsed.maxConcurrency;
      }
    } catch {
      // ignore
    }
  }

  const uiEnabled = (rawCfg.UI_ENABLED ?? "true").trim().toLowerCase() !== "false";
  const deployTarget = (rawCfg.DEPLOY_TARGET ?? "").trim().toLowerCase();
  // On GCP, UI runs on serverless Cloud Run; on SSH/Fly/Render/Railway/Docker it runs on the box
  const uiOnSameBox = uiEnabled && deployTarget !== "gcp" && !rawCfg.GCP_PROJECT_ID;

  if (paused) {
    return {
      paused: true,
      ramMb: 0,
      usesLocalOllama,
      isTeamMode: mode === "team",
      teamConcurrency,
      uiOnSameBox: false,
      rawCfg,
    };
  }

  let ramMb = 210; // Single scheduled agent CLI + Node + SQLite overhead
  if (mode === "team") {
    ramMb += teamConcurrency * 200;
  }
  if (usesLocalOllama) {
    ramMb += resolveOpenModelSpec(rawCfg.AGENT_MODEL).weightsRamMb;
  }
  const sandboxDriver = (rawCfg.AGENT_SANDBOX_DRIVER ?? "").trim().toLowerCase();
  if (sandboxDriver === "openshell" || sandboxDriver === "nemoclaw") {
    ramMb += 550;
  }

  return {
    paused: false,
    ramMb,
    usesLocalOllama,
    isTeamMode: mode === "team",
    teamConcurrency,
    uiOnSameBox,
    rawCfg,
  };
}

function configHintForPlatform(platform: InfraPlatform, nextTierId: string): string {
  switch (platform) {
    case "gcp":
      return `Set GCE_MACHINE_TYPE="${nextTierId}" in agent.config.env and re-run ./deploy/provision-gcp.sh`;
    case "digitalocean":
      return `Resize Droplet to "${nextTierId}" in DigitalOcean (or set DO_DROPLET_SIZE="${nextTierId}")`;
    case "azure":
      return `Set AZURE_VM_SIZE="${nextTierId}" and resize via 'az vm resize --size ${nextTierId}'`;
    case "lightsail":
      return `Set LIGHTSAIL_BUNDLE="${nextTierId}" and snapshot/upgrade in AWS Lightsail`;
    case "render":
      return `Switch Render instance plan to "${nextTierId}" in Render Settings`;
    case "fly":
      return `Run 'flyctl scale memory ${nextTierId.endsWith("8gb") ? 8192 : nextTierId.endsWith("4gb") ? 4096 : 2048}'`;
    default:
      return `Upgrade server plan to ${nextTierId} (or set HOST_RAM_MB after resizing)`;
  }
}

/**
 * Evaluates RAM & concurrency headroom for a host running 1..N LiftOff agents and computes
 * the exact next-tier VM upgrade AND monthly dollar difference (`+$X.XX/mo`) before OOM occurs.
 */
export function assessHostCapacityAndUpgrade(opts: {
  hostKey: string;
  platform: InfraPlatform;
  hostLabel: string;
  currentMonthlyUsd: number;
  agentRepoDirs: string[];
  envOverrides?: Record<string, string>;
}): HostCapacityAssessment {
  const footprints = opts.agentRepoDirs.map((d) => readAgentWorkloadFootprint(d));
  const mergedFirstCfg = {
    ...(footprints[0]?.rawCfg ?? {}),
    ...(opts.envOverrides ?? {}),
  };
  if (opts.envOverrides && footprints[0]) {
    // Re-evaluate primary footprint if envOverrides were passed (e.g. in tests or wizard preview)
    const cli = (mergedFirstCfg.AGENT_CLI ?? "claude").trim().toLowerCase();
    const mode = (mergedFirstCfg.AGENT_MODE ?? "hybrid").trim().toLowerCase();
    const paused = ["1", "true", "yes"].includes(
      (mergedFirstCfg.AGENT_PAUSED ?? "").trim().toLowerCase(),
    );
    const ollamaHost = (mergedFirstCfg.OLLAMA_HOST ?? "http://127.0.0.1:11434").trim().toLowerCase();
    const usesLocalOllama =
      cli === "ollama" && (ollamaHost.includes("127.0.0.1") || ollamaHost.includes("localhost"));
    const modelRam = usesLocalOllama
      ? resolveOpenModelSpec(mergedFirstCfg.AGENT_MODEL).weightsRamMb
      : 0;
    const ovDriver = (mergedFirstCfg.AGENT_SANDBOX_DRIVER ?? "").trim().toLowerCase();
    const openshellRam = ovDriver === "openshell" || ovDriver === "nemoclaw" ? 550 : 0;
    footprints[0] = {
      paused,
      ramMb: paused ? 0 : 210 + (mode === "team" ? 400 : 0) + modelRam + openshellRam,
      usesLocalOllama,
      isTeamMode: mode === "team",
      teamConcurrency: 2,
      uiOnSameBox: (mergedFirstCfg.UI_ENABLED ?? "true").toLowerCase() !== "false",
      rawCfg: mergedFirstCfg,
    };
  }

  const totalRamMb = inferConfiguredRamMb(opts.platform, mergedFirstCfg);
  const activeFootprints = footprints.filter((f) => !f.paused);
  const baseOsRamMb = opts.platform === "local" ? 0 : 320;
  const uiRamMb = activeFootprints.some((f) => f.uiOnSameBox) ? 110 : 0;

  // Co-hosted agents stagger schedules slightly, so first agent counts 100% and each extra co-hosted agent adds ~75% concurrency buffer
  const sortedAgentRams = activeFootprints.map((f) => f.ramMb).sort((a, b) => b - a);
  const agentsPeakMb = sortedAgentRams.reduce(
    (sum, mb, idx) => sum + (idx === 0 ? mb : Math.round(mb * 0.75)),
    0,
  );
  const estimatedPeakRamMb =
    activeFootprints.length === 0 ? 180 : baseOsRamMb + uiRamMb + agentsPeakMb;

  const utilizationPercent = Math.round((estimatedPeakRamMb / Math.max(256, totalRamMb)) * 100);
  const reasons: string[] = [];

  const maxRecommendedModelRam = activeFootprints.some((f) => f.usesLocalOllama)
    ? Math.max(
        ...activeFootprints
          .filter((f) => f.usesLocalOllama)
          .map((f) => resolveOpenModelSpec(f.rawCfg.AGENT_MODEL).recommendedHostRamMb),
      )
    : 0;

  const usesOpenShell = activeFootprints.some((f) => {
    const drv = (f.rawCfg.AGENT_SANDBOX_DRIVER ?? "").trim().toLowerCase();
    return (drv === "openshell" || drv === "nemoclaw") && !f.rawCfg.OPENSHELL_GATEWAY_URL;
  });
  if (usesOpenShell && totalRamMb < 4096) {
    reasons.push(
      `OpenShell sandbox driver (gateway + supervisor + container runtime) requires >= 4.0 GB RAM; current host has ${(totalRamMb / 1024).toFixed(1)} GB RAM (use "bwrap" on $0 1 GB VMs).`,
    );
  }
  if (maxRecommendedModelRam > totalRamMb) {
    reasons.push(
      `Configured open-weight Ollama model recommends ${(maxRecommendedModelRam / 1024).toFixed(1)} GB RAM; current host has ${(totalRamMb / 1024).toFixed(1)} GB RAM.`,
    );
  }
  if (activeFootprints.some((f) => f.isTeamMode && f.teamConcurrency >= 3) && totalRamMb <= 1024) {
    reasons.push(
      `Multi-agent team mode (${Math.max(...activeFootprints.map((f) => f.teamConcurrency))} parallel workers) can exceed 1 GB RAM during concurrent runs.`,
    );
  }
  if (activeFootprints.length >= 4 && totalRamMb <= 1024) {
    reasons.push(
      `${activeFootprints.length} active co-hosted agents on ${(totalRamMb / 1024).toFixed(1)} GB RAM leave tight headroom if schedules overlap.`,
    );
  }
  if (utilizationPercent >= 85 && reasons.length === 0) {
    reasons.push(
      `Estimated peak memory (${estimatedPeakRamMb} MB) is ${utilizationPercent}% of ${totalRamMb} MB host RAM.`,
    );
  }

  const status: HostCapacityAssessment["status"] =
    utilizationPercent >= 90 || maxRecommendedModelRam > totalRamMb || (usesOpenShell && totalRamMb < 4096)
      ? "upgrade_recommended"
      : utilizationPercent >= 75
        ? "warning"
        : "healthy";
  const freeTierUpgradeRequired =
    status !== "healthy" && opts.currentMonthlyUsd === 0 && opts.platform !== "local";

  let recommendedUpgrade: UpgradeRecommendation | undefined;
  const ladder = TIER_LADDERS[opts.platform] ?? TIER_LADDERS.vps!;
  if (status !== "healthy" && opts.platform !== "local" && opts.platform !== "cloudflare") {
    const requiredSafeRam = Math.max(
      Math.ceil(estimatedPeakRamMb / 0.7),
      maxRecommendedModelRam,
      usesOpenShell ? 4096 : 0,
    );
    const currentSpec =
      ladder.find((t) => t.ramMb >= totalRamMb) ?? ladder[ladder.length - 1]!;
    const nextSpec =
      ladder.find((t) => t.ramMb >= Math.max(totalRamMb * 2, requiredSafeRam)) ??
      ladder[ladder.length - 1]!;

    if (nextSpec.ramMb > totalRamMb) {
      const effectiveCurrentUsd = opts.currentMonthlyUsd;
      const delta = roundUsd(Math.max(0, nextSpec.monthlyUsd - effectiveCurrentUsd));
      recommendedUpgrade = {
        currentTierLabel: currentSpec.label,
        currentRamMb: totalRamMb,
        currentMonthlyUsd: effectiveCurrentUsd,
        nextTierId: nextSpec.id,
        nextTierLabel: nextSpec.label,
        nextRamMb: nextSpec.ramMb,
        nextMonthlyUsd: nextSpec.monthlyUsd,
        monthlyDeltaUsd: delta,
        configHint: configHintForPlatform(opts.platform, nextSpec.id),
        scaleOutHint:
          "Alternatively, deploy overflow agents onto a second VM or Render/Railway/Fly service and connect them via Cross-VM Peer Mesh (`liftoff agents link-peer`).",
      };
    }
  }

  const summary =
    status === "healthy"
      ? `Healthy headroom (~${estimatedPeakRamMb} MB est. peak / ${totalRamMb} MB RAM — ${utilizationPercent}% used across ${activeFootprints.length} active agent${activeFootprints.length === 1 ? "" : "s"}).`
      : recommendedUpgrade
        ? `Upgrade recommended (${utilizationPercent}% RAM est.): move from ${recommendedUpgrade.currentTierLabel} ($${recommendedUpgrade.currentMonthlyUsd.toFixed(2)}/mo) to ${recommendedUpgrade.nextTierLabel} ($${recommendedUpgrade.nextMonthlyUsd.toFixed(2)}/mo — +$${recommendedUpgrade.monthlyDeltaUsd.toFixed(2)}/mo difference).`
        : `High memory utilization (${estimatedPeakRamMb} MB / ${totalRamMb} MB — ${utilizationPercent}%).`;

  return {
    hostKey: opts.hostKey,
    platform: opts.platform,
    hostLabel: opts.hostLabel,
    activeAgentsCount: activeFootprints.length,
    totalRamMb,
    estimatedPeakRamMb,
    utilizationPercent,
    status,
    freeTierUpgradeRequired,
    summary,
    reasons,
    recommendedUpgrade,
  };
}
