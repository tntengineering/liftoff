import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { discoverFleetDirectories, identity, loadRegistry, registerAgentDirectory, resolveHomeDir, saveRegistry } from "./registry.ts";
import { offboardInventory } from "./inventory.ts";
import path from "node:path";
import {
  type AgentExecutionMode,
  type CliProvider,
  parseEnvFileContent,
} from "../config.ts";
import { slugifyAgentName } from "./cloud-ops.ts";
import {
  type AgentInfraCostReport,
  estimateFleetInfraCost,
  type FleetInfraCostReport,
} from "./cost.ts";
import { resolvePackageRoot, scaffoldAgentProject } from "./scaffolder.ts";
import { resetRecovery } from "./recovery.ts";
import { readRunStatus, type RunStatus } from "./run-status.ts";
import { parseHumanSchedule } from "./schedule.ts";

export { discoverFleetDirectories, registerAgentDirectory, type RegisteredAgentEntry } from "./registry.ts";

export interface FleetAgentSummary {
  runtime: RunStatus;
  slug: string;
  name: string;
  repoDir: string;
  paused: boolean;
  cli: string;
  mode: string;
  schedule: string;
  platform: string;
  hostSummary: string;
  monthlyInfraUsd: number;
  effectiveMonthlyUsd: number;
  coHostedAgentsCount: number;
}

export function listFleetAgents(options?: {
  cwd?: string;
  homeDir?: string;
  includeCwd?: boolean;
  probeLive?: boolean;
}): {
  agents: FleetAgentSummary[];
  costReport: FleetInfraCostReport;
} {
  const dirs = discoverFleetDirectories(options);
  const costReport = estimateFleetInfraCost(dirs, { probeLive: options?.probeLive });

  const summaries: FleetAgentSummary[] = costReport.agents.map((ag) => {
    const cfgPath = path.join(ag.repoDir, "agent.config.env");
    const exPath = path.join(ag.repoDir, "agent.config.env.example");
    const map = fs.existsSync(cfgPath)
      ? parseEnvFileContent(fs.readFileSync(cfgPath, "utf8"))
      : fs.existsSync(exPath)
        ? parseEnvFileContent(fs.readFileSync(exPath, "utf8"))
        : {};

    return {
      slug: ag.slug,
      name: ag.name,
      repoDir: ag.repoDir,
      paused: ag.paused,
      runtime: readRunStatus(ag.repoDir, map, ag.paused, !["local", "docker"].includes(ag.platform)),
      cli: map.AGENT_CLI || "claude",
      mode: map.AGENT_MODE || "hybrid",
      schedule: map.AGENT_SCHEDULE || map.AGENT_SCHEDULE_ONCALENDAR || "daily",
      platform: ag.platform,
      hostSummary: ag.hostSummary,
      monthlyInfraUsd: ag.standaloneMonthlyUsd,
      effectiveMonthlyUsd: ag.effectiveMonthlyUsd,
      coHostedAgentsCount: ag.coHostedAgentsCount,
    };
  });

  return { agents: summaries, costReport };
}

function upsertEnvKeyInFile(filePath: string, key: string, value: string): void {
  let content = fs.existsSync(filePath) ? fs.readFileSync(filePath, "utf8") : "";
  if (/[\r\n]/.test(value)) throw new Error("Use one line per setting.");
  const safeVal = value.replace(/"/g, "'");
  const regex = new RegExp(`^${key}=.*$`, "m");
  if (regex.test(content)) {
    content = content.replace(regex, () => `${key}="${safeVal}"`);
  } else {
    content = content.trimEnd() + `\n${key}="${safeVal}"\n`;
  }
  fs.writeFileSync(filePath, content, "utf8");
}

export interface AddFleetAgentInput {
  name: string;
  destDir?: string;
  cli?: CliProvider;
  mode?: AgentExecutionMode;
  schedule?: string;
  timezone?: string;
  shareHostFromDir?: string;
  homeDir?: string;
  templateRoot?: string;
}

export function addFleetAgent(input: AddFleetAgentInput): {
  slug: string;
  name: string;
  destDir: string;
  sharedHostSummary?: string;
  costEstimate: AgentInfraCostReport;
} {
  const homeDir = resolveHomeDir(input.homeDir);
  const slug = slugifyAgentName(input.name);
  const targetDir = path.resolve(input.destDir ?? path.join(homeDir, "CloudAgents", slug));

  if (fs.existsSync(path.join(targetDir, "agent.config.env"))) {
    throw new Error(`Agent project already exists at ${targetDir}. Choose another name or folder.`);
  }

  loadRegistry(homeDir);
  const donorPath = input.shareHostFromDir && path.resolve(input.shareHostFromDir, "agent.config.env");
  const donor = donorPath && fs.existsSync(donorPath) ? parseEnvFileContent(fs.readFileSync(donorPath, "utf8")) : undefined;
  if (input.shareHostFromDir && !donor?.DEPLOY_SSH_HOST &&
      (!donor?.GCP_PROJECT_ID || donor.GCP_PROJECT_ID === "your-gcp-project-id")) {
    throw new Error("Choose an agent folder with an SSH or Google Cloud host before using --share-host.");
  }
  if (donor && (!donor.AGENT_SLUG || donor.AGENT_SLUG === slug)) {
    throw new Error("Set the original agent slug and choose a different name for the new agent before sharing a host.");
  }

  const cfgPath = path.join(targetDir, "agent.config.env");
  const tz = input.timezone ?? "America/New_York";
  const schedulePhrase = input.schedule ?? "weekdays at 8:00am";
  const parsedSchedule = parseHumanSchedule(schedulePhrase, tz);

  scaffoldAgentProject(targetDir, { templateRoot: input.templateRoot, initEnvFiles: true,
    registerFleet: false, agent: { name: input.name.trim(), slug } });
  upsertEnvKeyInFile(cfgPath, "AGENT_PAUSED", "false");
  upsertEnvKeyInFile(cfgPath, "AGENT_TIMEZONE", tz);
  if (input.cli) upsertEnvKeyInFile(cfgPath, "AGENT_CLI", input.cli);
  if (input.mode) upsertEnvKeyInFile(cfgPath, "AGENT_MODE", input.mode);
  upsertEnvKeyInFile(cfgPath, "AGENT_SCHEDULE", schedulePhrase);
  upsertEnvKeyInFile(cfgPath, "AGENT_SCHEDULE_ONCALENDAR", parsedSchedule.onCalendar);

  let sharedHostSummary: string | undefined;
  if (donor) {
    const existingFleet = discoverFleetDirectories({ homeDir, includeCwd: true });
    const nextPort = String(8080 + existingFleet.length);
    upsertEnvKeyInFile(cfgPath, "PORT", nextPort);

    if (donor.DEPLOY_TARGET) upsertEnvKeyInFile(cfgPath, "DEPLOY_TARGET", donor.DEPLOY_TARGET);
    if (donor.DEPLOY_SSH_HOST) {
      upsertEnvKeyInFile(cfgPath, "DEPLOY_SSH_HOST", donor.DEPLOY_SSH_HOST);
      if (donor.VPS_PROVIDER) upsertEnvKeyInFile(cfgPath, "VPS_PROVIDER", donor.VPS_PROVIDER);
      if (donor.INFRA_MONTHLY_COST_USD) {
        upsertEnvKeyInFile(cfgPath, "INFRA_MONTHLY_COST_USD", donor.INFRA_MONTHLY_COST_USD);
      }
      sharedHostSummary = `Configured to share ${donor.DEPLOY_SSH_HOST} (port ${nextPort}). Estimated $0.00/mo extra server cost. Verify installation.`;
    } else if (donor.GCP_PROJECT_ID && donor.GCP_PROJECT_ID !== "your-gcp-project-id") {
      const donorSlug = (donor.AGENT_SLUG || "my-agent").trim();
      const donorVm = (donor.GCE_INSTANCE_NAME || `${donorSlug}-runner`).trim();
      upsertEnvKeyInFile(cfgPath, "GCP_PROJECT_ID", donor.GCP_PROJECT_ID);
      if (donor.GCP_REGION) upsertEnvKeyInFile(cfgPath, "GCP_REGION", donor.GCP_REGION);
      if (donor.GCP_ZONE) upsertEnvKeyInFile(cfgPath, "GCP_ZONE", donor.GCP_ZONE);
      if (donor.GCE_MACHINE_TYPE) {
        upsertEnvKeyInFile(cfgPath, "GCE_MACHINE_TYPE", donor.GCE_MACHINE_TYPE);
      }
      upsertEnvKeyInFile(cfgPath, "GCE_INSTANCE_NAME", donorVm);
      upsertEnvKeyInFile(cfgPath, "STORAGE_BACKEND", "gcs");
      upsertEnvKeyInFile(cfgPath, "GCS_BUCKET", `${donor.GCP_PROJECT_ID}-${slug}`);
      sharedHostSummary = `Configured to share ${donorVm} (${donor.GCP_PROJECT_ID}). Verify the agent is installed before scheduling work.`;
    }
  }

  registerAgentDirectory(targetDir, homeDir);
  const fleetCost = estimateFleetInfraCost(discoverFleetDirectories({ homeDir, includeCwd: true }));
  const thisCost =
    fleetCost.agents.find((a) => path.resolve(a.repoDir) === targetDir) ?? fleetCost.agents[0]!;

  return {
    slug,
    name: input.name.trim(),
    destDir: targetDir,
    sharedHostSummary,
    costEstimate: thisCost,
  };
}

export function resolveFleetAgentDir(
  slugOrPath: string | undefined,
  options?: { cwd?: string; homeDir?: string; allowArbitraryDirectory?: boolean },
): string {
  const cwd = path.resolve(options?.cwd ?? process.cwd());
  if (!slugOrPath?.trim()) {
    return cwd;
  }
  const clean = slugOrPath.trim();
  const allowArbitrary = options?.allowArbitraryDirectory !== false;
  const explicit = path.isAbsolute(clean) || clean.includes("/") || clean.includes("\\") || clean === ".";
  const target = path.resolve(cwd, clean);
  if (allowArbitrary && explicit && fs.existsSync(target) && fs.statSync(target).isDirectory()) {
    return target;
  }

  const dirs = discoverFleetDirectories({ cwd, homeDir: options?.homeDir, includeCwd: true });
  const resolvedCandidate = explicit ? target : undefined;
  const matches: string[] = [];
  for (const dir of dirs) {
    const resolvedDir = path.resolve(dir);
    if (resolvedCandidate && resolvedCandidate === resolvedDir) {
      return resolvedDir;
    }
    const cfgPath = path.join(dir, "agent.config.env");
    const map = fs.existsSync(cfgPath)
      ? parseEnvFileContent(fs.readFileSync(cfgPath, "utf8"))
      : {};
    if (map.AGENT_SLUG === clean || path.basename(dir) === clean) matches.push(dir);
  }
  if (matches.length > 1) throw new Error("Several agents match. Use the full folder path from liftoff agents list.");
  if (matches[0]) return matches[0];
  if (!allowArbitrary && (clean.includes("/") || clean.includes("\\") || clean.includes(".."))) {
    throw new Error(
      `Blocked unregistered agent directory path "${clean}" over remote MCP transport.`,
    );
  }
  throw new Error(
    `Could not find agent "${clean}". Run \`liftoff agents list\` to see registered agents.`,
  );
}

function tryRemoteExec(cmd: string, args: string[], timeoutMs = 25_000): boolean {
  try {
    execFileSync(cmd, args, { stdio: ["ignore", "pipe", "pipe"], timeout: timeoutMs });
    return true;
  } catch {
    return false;
  }
}

export function verifyGcpRunner(vm: string, project: string, zone: string) {
  try {
    const account = execFileSync("gcloud", ["compute", "instances", "describe", vm,
      "--project=" + project, "--zone=" + zone, "--format=value(serviceAccounts[0].email)"],
    { encoding: "utf8", stdio: "pipe", timeout: 25_000 }).trim();
    return account === vm + "@" + project + ".iam.gserviceaccount.com";
  } catch {
    return false;
  }
}

function timerCommand(slug: string, map: Record<string, string>, paused: boolean) {
  const units = [];
  if (!["disabled", "none", "manual", "always-on", "off"].includes(map.AGENT_SCHEDULE_ONCALENDAR ?? "")) {
    units.push(slug + "-run.timer");
  }
  if (map.AGENT_ENABLE_TRIGGER_WATCHER !== "false") units.push(slug + "-trigger-watcher.service");
  if (map.AGENT_ENABLE_QUEUE_POLLER === "true") units.push(slug + "-poll.timer");
  if (!units.length) throw new Error("No remote timers configured. Check the host before relying on this change.");
  const checks = units.map(unit => `test "$(sudo systemctl show -p ActiveState --value ${unit})" = ${paused ? "inactive" : "active"}`);
  return [`sudo systemctl ${paused ? "disable" : "enable"} --now ${units.join(" ")}`, ...checks].join(" && ");
}

export function setAgentPausedState(
  slugOrPath: string | undefined,
  paused: boolean,
  options?: {
    cwd?: string;
    homeDir?: string;
    applyCloud?: boolean;
    stopGcpVm?: boolean;
  },
): {
  slug: string;
  repoDir: string;
  paused: boolean;
  cloudActionTaken: string;
} {
  const repoDir = resolveFleetAgentDir(slugOrPath, options);
  const cfgPath = path.join(repoDir, "agent.config.env");
  if (!fs.existsSync(cfgPath)) {
    const exPath = path.join(repoDir, "agent.config.env.example");
    if (!fs.existsSync(exPath)) throw new Error("Choose an agent folder from liftoff agents list.");
    fs.copyFileSync(exPath, cfgPath);
  }

  loadRegistry(options?.homeDir);
  const prior = parseEnvFileContent(fs.readFileSync(cfgPath, "utf8"));
  if (paused || /^(true|yes|on|1)$/i.test(prior.AGENT_PAUSED ?? "")) {
    resetRecovery(path.resolve(repoDir, prior.AGENT_DATA_DIR || ".agent-data"));
  }
  upsertEnvKeyInFile(cfgPath, "AGENT_PAUSED", paused ? "true" : "false");
  const entry = registerAgentDirectory(repoDir, options?.homeDir);

  const map = parseEnvFileContent(fs.readFileSync(cfgPath, "utf8"));
  const slug = entry.slug;
  let cloudActionTaken = "Updated local AGENT_PAUSED flag";

  if (options?.applyCloud !== false) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(slug)) throw new Error("Review the agent slug before managing a remote timer.");
    const sshHost = (map.DEPLOY_SSH_HOST || "").trim();
    const gcpProject = (map.GCP_PROJECT_ID || "").trim();
    const hasRealGcp = Boolean(gcpProject && gcpProject !== "your-gcp-project-id");

    if (sshHost) {
      if (sshHost.startsWith("-")) throw new Error("Review the SSH host before managing timers.");
      const systemctlCmd = timerCommand(slug, map, paused);
      const ok = tryRemoteExec("ssh", ["-o", "BatchMode=yes", sshHost, systemctlCmd]);
      cloudActionTaken = ok
        ? `${paused ? "Paused" : "Resumed"} systemd timer on ${sshHost}`
        : `Saved locally. Could not verify remote timers on ${sshHost}. Check the host.`;
    } else if (hasRealGcp) {
      const region = (map.GCP_REGION || "us-east1").trim();
      const zone = (map.GCP_ZONE || `${region}-b`).trim();
      const vmName = (map.GCE_INSTANCE_NAME || `${slug}-runner`).trim();

      if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(vmName)) throw new Error("Check the VM name before managing timers.");
      const canStop = offboardInventory({ cwd: repoDir, homeDir: options?.homeDir })
        .some(a => identity(a.dir) === identity(repoDir) && a.provider === "gcp" && a.scopes.includes("vm"));

      if (!verifyGcpRunner(vmName, gcpProject, zone)) {
        cloudActionTaken = `Saved locally. Could not verify the runner account on ${vmName}. Check Google Cloud.`;
      } else if (paused) {
        if (options?.stopGcpVm !== false && canStop) {
          const stopped = tryRemoteExec(
            "gcloud",
            ["compute", "instances", "stop", vmName, `--project=${gcpProject}`, `--zone=${zone}`, "--quiet"],
            60_000,
          );
          cloudActionTaken = stopped
            ? `Stopped GCE VM ${vmName}. Storage charges may continue.`
            : `Saved locally. Could not verify the stop on ${vmName}. Check Google Cloud.`;
        } else {
          const timerPaused = tryRemoteExec("gcloud", [
            "compute",
            "ssh",
            vmName,
            `--project=${gcpProject}`,
            `--zone=${zone}`,
            "--command=" + timerCommand(slug, map, true),
          ]);
          cloudActionTaken = timerPaused
            ? `Paused timers for ${slug} on ${vmName}. Kept the VM running.`
            : `Saved locally. Verify timers for ${slug} on ${vmName}.`;
        }
      } else {
        if (canStop) tryRemoteExec(
          "gcloud",
          ["compute", "instances", "start", vmName, `--project=${gcpProject}`, `--zone=${zone}`, "--quiet"],
          60_000,
        );
        const resumed = tryRemoteExec("gcloud", [
          "compute",
          "ssh",
          vmName,
          `--project=${gcpProject}`,
          `--zone=${zone}`,
          "--command=" + timerCommand(slug, map, false),
        ]);
        cloudActionTaken = resumed
          ? `Verified active timers for ${slug} on ${vmName}.`
          : `Saved locally. Verify timers for ${slug} on ${vmName}.`;
      }
    }
  }

  return {
    slug,
    repoDir,
    paused,
    cloudActionTaken,
  };
}

export function removeFleetAgent(
  slugOrPath: string,
  options?: {
    cwd?: string;
    homeDir?: string;
    decommissionCloud?: boolean;
    purgeLocal?: boolean;
  },
): {
  slug: string;
  removedRepoDir: string;
  cloudDecommissioned: string;
  localDeleted: boolean;
} {
  if (options?.decommissionCloud) throw new Error("Use liftoff offboard to review the exact server before deleting it.");
  const dirs = discoverFleetDirectories(options);
  const matches = dirs.filter(dir => {
    if (path.isAbsolute(slugOrPath)) return identity(dir) === identity(slugOrPath);
    const file = path.join(dir, "agent.config.env");
    return path.basename(dir) === slugOrPath ||
      (fs.existsSync(file) && parseEnvFileContent(fs.readFileSync(file, "utf8")).AGENT_SLUG === slugOrPath);
  });
  if (!slugOrPath.trim() || matches.length !== 1 || !matches[0]) throw new Error("Select one registered agent by its full folder path in liftoff offboard.");
  const repoDir = matches[0];
  const templateRoot = path.resolve(resolvePackageRoot());
  if (options?.purgeLocal && identity(repoDir) === identity(templateRoot)) {
    throw new Error("Refusing to delete the LiftOff starter template directory itself.");
  }

  const cfgPath = path.join(repoDir, "agent.config.env");
  const map = fs.existsSync(cfgPath)
    ? parseEnvFileContent(fs.readFileSync(cfgPath, "utf8"))
    : {};
  const slug = (map.AGENT_SLUG || path.basename(repoDir)).trim();

  const cloudDecommissioned = "Skipped cloud teardown";
  const reg = loadRegistry(options?.homeDir);
  reg.agents = reg.agents.filter(a => identity(a.repoDir) !== identity(repoDir));
  if (!options?.purgeLocal) reg.removed = [...new Set([...(reg.removed ?? []), repoDir])];
  saveRegistry(reg, options?.homeDir);

  let localDeleted = false;
  if (options?.purgeLocal && fs.existsSync(repoDir)) {
    fs.rmSync(repoDir, { recursive: true, force: true });
    localDeleted = true;
  }

  return {
    slug,
    removedRepoDir: repoDir,
    cloudDecommissioned,
    localDeleted,
  };
}
