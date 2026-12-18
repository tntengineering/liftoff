import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { parseEnvFileContent } from "../config.ts";
import { AgentDatabase } from "../storage/db.ts";
import {
  type CloudDeployTarget,
  evaluateFreeTierFailsafe,
  formatFreeTierFailsafeMessage,
  type FreeTierFailsafeEvaluation,
} from "./free-tier-guard.ts";
import {
  inspectTargetReadiness,
  MissingPrerequisiteGuidedError,
  type SetupTargetId,
} from "./auto-setup.ts";
import { resolveOpenModelSpec, upsertAgentOpenModelConfig } from "./open-models.ts";

export class BillingFailsafeBlockedError extends Error {
  public readonly evaluation: FreeTierFailsafeEvaluation;
  constructor(evaluation: FreeTierFailsafeEvaluation) {
    super(formatFreeTierFailsafeMessage(evaluation));
    this.name = "BillingFailsafeBlockedError";
    this.evaluation = evaluation;
  }
}

const CLOUD_ALIASES: Record<string, CloudDeployTarget> = {
  gcp: "gcp",
  google: "gcp",
  "google-cloud": "gcp",
  cloudflare: "cloudflare",
  cf: "cloudflare",
  aws: "aws",
  lightsail: "aws",
  azure: "azure",
  az: "azure",
  digitalocean: "digitalocean",
  do: "digitalocean",
  linode: "linode",
  akamai: "linode",
  fly: "fly",
  "fly.io": "fly",
  flyio: "fly",
  hetzner: "hetzner",
  ssh: "ssh",
  vps: "ssh",
  docker: "docker",
  compose: "docker",
};

export function normalizeCloudDeployTarget(raw?: string): CloudDeployTarget {
  const clean = (raw ?? "gcp").trim().toLowerCase();
  const mapped = CLOUD_ALIASES[clean];
  if (!mapped) {
    throw new Error(
      `Unknown cloud target "${raw}". Supported (-c / --cloud): gcp, cloudflare, aws, azure, digitalocean, linode, fly, hetzner, ssh, docker.`,
    );
  }
  return mapped;
}

function upsertEnvKeys(configPath: string, updates: Record<string, string>): void {
  let text = fs.existsSync(configPath) ? fs.readFileSync(configPath, "utf8") : "";
  for (const [k, v] of Object.entries(updates)) {
    const line = `${k}="${v}"`;
    const re = new RegExp(`^#?\\s*${k}=.*$`, "m");
    text = re.test(text) ? text.replace(re, line) : `${text.trimEnd()}\n${line}\n`;
  }
  fs.writeFileSync(configPath, text, "utf8");
}

function recordDeploySecurityEvent(
  repoDir: string,
  eventType: string,
  summary: string,
  metadata: Record<string, unknown>,
): void {
  const dbPath = path.join(repoDir, ".agent-data", "agent.db");
  try {
    const db = new AgentDatabase(dbPath);
    try {
      db.appendSecurityAuditEvent({
        eventType,
        actor: process.env.USER ?? "liftoff-cli",
        summary,
        metadata,
      });
    } finally {
      db.close();
    }
  } catch {
    // Audit logging should not block read-only or uninitialized directories
  }
}

export interface UnifiedDeployOptions {
  repoDir: string;
  cloudRaw?: string;
  model?: string;
  machine?: string;
  region?: string;
  sshTarget?: string;
  noUi?: boolean;
  storageOnly?: boolean;
  allowPaid?: boolean;
  strictFree?: boolean;
  dryRun?: boolean;
}

export interface UnifiedDeployResult {
  status: "deployed" | "dry_run";
  cloud: CloudDeployTarget;
  command: string;
  openModelInstalled?: string;
  failsafe: FreeTierFailsafeEvaluation;
}

export function buildUnderlyingProvisionCommand(
  cloud: CloudDeployTarget,
  opts: {
    machine?: string;
    region?: string;
    sshTarget?: string;
    noUi?: boolean;
    storageOnly?: boolean;
  },
): { cmd: string; args: string[]; display: string } {
  const extra: string[] = [];
  switch (cloud) {
    case "gcp": {
      if (opts.noUi) extra.push("--skip-ui");
      return {
        cmd: "bash",
        args: ["./deploy/provision-gcp.sh", ...extra],
        display: `./deploy/provision-gcp.sh${extra.length ? ` ${extra.join(" ")}` : ""}`,
      };
    }
    case "cloudflare": {
      if (opts.storageOnly) extra.push("--storage-only");
      return {
        cmd: "bash",
        args: ["./deploy/provision-cloudflare.sh", ...extra],
        display: `./deploy/provision-cloudflare.sh${extra.length ? ` ${extra.join(" ")}` : ""}`,
      };
    }
    case "aws": {
      if (opts.region) extra.push("--region", opts.region);
      if (opts.machine) extra.push("--bundle", opts.machine);
      if (opts.noUi) extra.push("--no-ui");
      return {
        cmd: "bash",
        args: ["./deploy/provision-lightsail.sh", ...extra],
        display: `./deploy/provision-lightsail.sh${extra.length ? ` ${extra.join(" ")}` : ""}`,
      };
    }
    case "azure": {
      if (opts.region) extra.push("--location", opts.region);
      if (opts.machine) extra.push("--size", opts.machine);
      if (opts.noUi) extra.push("--no-ui");
      return {
        cmd: "bash",
        args: ["./deploy/provision-azure.sh", ...extra],
        display: `./deploy/provision-azure.sh${extra.length ? ` ${extra.join(" ")}` : ""}`,
      };
    }
    case "digitalocean": {
      if (opts.region) extra.push("--region", opts.region);
      if (opts.machine) extra.push("--size", opts.machine);
      if (opts.noUi) extra.push("--no-ui");
      return {
        cmd: "bash",
        args: ["./deploy/provision-digitalocean.sh", ...extra],
        display: `./deploy/provision-digitalocean.sh${extra.length ? ` ${extra.join(" ")}` : ""}`,
      };
    }
    case "linode": {
      if (opts.region) extra.push("--region", opts.region);
      if (opts.machine) extra.push("--type", opts.machine);
      if (opts.noUi) extra.push("--no-ui");
      return {
        cmd: "bash",
        args: ["./deploy/provision-linode.sh", ...extra],
        display: `./deploy/provision-linode.sh${extra.length ? ` ${extra.join(" ")}` : ""}`,
      };
    }
    case "hetzner": {
      if (opts.region) extra.push("--location", opts.region);
      if (opts.machine) extra.push("--type", opts.machine);
      if (opts.noUi) extra.push("--no-ui");
      return {
        cmd: "bash",
        args: ["./deploy/provision-hetzner.sh", ...extra],
        display: `./deploy/provision-hetzner.sh${extra.length ? ` ${extra.join(" ")}` : ""}`,
      };
    }
    case "fly": {
      if (opts.region) extra.push("--region", opts.region);
      return {
        cmd: "bash",
        args: ["./deploy/provision-fly.sh", ...extra],
        display: `./deploy/provision-fly.sh${extra.length ? ` ${extra.join(" ")}` : ""}`,
      };
    }
    case "ssh": {
      if (!opts.sshTarget) {
        throw new Error("liftoff deploy -c ssh requires --target <user@server-ip> (or DEPLOY_SSH_HOST in agent.config.env).");
      }
      extra.push(opts.sshTarget);
      if (opts.noUi) extra.push("--no-ui");
      return {
        cmd: "bash",
        args: ["./deploy/deploy-ssh-vm.sh", ...extra],
        display: `./deploy/deploy-ssh-vm.sh ${extra.join(" ")}`,
      };
    }
    case "docker": {
      return {
        cmd: "docker",
        args: ["compose", "up", "-d", "--build"],
        display: "docker compose up -d --build",
      };
    }
  }
}

export function runUnifiedCloudDeploy(opts: UnifiedDeployOptions): UnifiedDeployResult {
  const cloud = normalizeCloudDeployTarget(opts.cloudRaw);
  const cfgPath = path.join(opts.repoDir, "agent.config.env");
  const templatePath = path.join(opts.repoDir, "agent.config.env.example");
  if (!fs.existsSync(cfgPath) && fs.existsSync(templatePath) && !opts.dryRun) {
    fs.copyFileSync(templatePath, cfgPath);
  }
  const existing = fs.existsSync(cfgPath)
    ? parseEnvFileContent(fs.readFileSync(cfgPath, "utf8"))
    : {};

  // Pin free-tier defaults when unset so deployments always start on $0.00/mo infra where supported.
  const freeDefaults: Record<string, string> = {};
  if (cloud === "gcp") {
    if (!existing.GCP_REGION && !opts.region) freeDefaults.GCP_REGION = "us-east1";
    if (!existing.GCE_MACHINE_TYPE && !opts.machine) freeDefaults.GCE_MACHINE_TYPE = "e2-micro";
    if (!existing.GCE_DISK_SIZE_GB) freeDefaults.GCE_DISK_SIZE_GB = "20";
  } else if (cloud === "azure") {
    if (!existing.AZURE_VM_SIZE && !opts.machine) freeDefaults.AZURE_VM_SIZE = "Standard_B1s";
  } else if (cloud === "aws") {
    if (!existing.LIGHTSAIL_BUNDLE && !opts.machine) freeDefaults.LIGHTSAIL_BUNDLE = "micro_3_0";
  }

  const failsafe = evaluateFreeTierFailsafe({
    repoDir: opts.repoDir,
    cloud,
    requestedModel: opts.model,
    requestedMachine: opts.machine,
    requestedRegion: opts.region,
    allowPaidFlag: opts.allowPaid,
    strictFreeFlag: opts.strictFree,
    envOverrides: freeDefaults,
  });

  if (!failsafe.allowedToProceed) {
    recordDeploySecurityEvent(
      opts.repoDir,
      "billing_failsafe_blocked",
      `Blocked unapproved paid deploy to ${cloud} ($${failsafe.estimatedMonthlyUsd.toFixed(2)}/mo)`,
      {
        cloud,
        estimatedMonthlyUsd: failsafe.estimatedMonthlyUsd,
        reasons: failsafe.reasons,
      },
    );
    throw new BillingFailsafeBlockedError(failsafe);
  }

  const resolvedSshTarget = opts.sshTarget ?? existing.DEPLOY_SSH_HOST;
  const plan = buildUnderlyingProvisionCommand(cloud, {
    machine: opts.machine,
    region: opts.region,
    sshTarget: resolvedSshTarget,
    noUi: opts.noUi,
    storageOnly: opts.storageOnly,
  });

  let openModelId: string | undefined;
  if (opts.model) {
    openModelId = resolveOpenModelSpec(opts.model).id;
  }

  if (opts.dryRun) {
    return {
      status: "dry_run",
      cloud,
      command: plan.display,
      openModelInstalled: openModelId,
      failsafe,
    };
  }

  if (cloud !== "ssh") {
    const readiness = inspectTargetReadiness(cloud as SetupTargetId, { repoDir: opts.repoDir });
    if (!readiness.installed || !readiness.authenticated) {
      throw new MissingPrerequisiteGuidedError(readiness);
    }
  }

  if (Object.keys(freeDefaults).length > 0 && fs.existsSync(cfgPath)) {
    upsertEnvKeys(cfgPath, freeDefaults);
  }
  if (opts.machine && cloud === "gcp" && fs.existsSync(cfgPath)) {
    upsertEnvKeys(cfgPath, { GCE_MACHINE_TYPE: opts.machine });
  }
  if (opts.region && cloud === "gcp" && fs.existsSync(cfgPath)) {
    upsertEnvKeys(cfgPath, { GCP_REGION: opts.region, GCP_ZONE: `${opts.region}-b` });
  }
  if (openModelId) {
    upsertAgentOpenModelConfig(opts.repoDir, openModelId);
  }

  if (failsafe.requiresPaidApproval) {
    recordDeploySecurityEvent(
      opts.repoDir,
      "billing_failsafe_approved",
      `User approved paid cloud deploy to ${cloud} ($${failsafe.estimatedMonthlyUsd.toFixed(2)}/mo)`,
      { cloud, estimatedMonthlyUsd: failsafe.estimatedMonthlyUsd, openModel: openModelId ?? null },
    );
  }

  execFileSync(plan.cmd, plan.args, { cwd: opts.repoDir, stdio: "inherit" });

  return {
    status: "deployed",
    cloud,
    command: plan.display,
    openModelInstalled: openModelId,
    failsafe,
  };
}
