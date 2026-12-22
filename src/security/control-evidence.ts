import { AsyncLocalStorage } from "node:async_hooks";
import type { ChildProcess } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { SandboxMode } from "../config.ts";
import type { ResolvedOsSandboxDriver } from "./os-sandbox.ts";

const custody = ["env-master-key", "env-passphrase", "systemd-creds", "docker-run-secrets",
  "macos-keychain", "linux-secret-service", "outside-repo-keyfile"];
const providers = ["cloudflare", "aws", "gcp", "azure", "fly", "digitalocean", "linode",
  "hetzner", "ssh", "docker", "render", "railway"];
const policy = ["host-list", "no-host-list"];
const values = {
  trust: ["shadow", "approval", "autopilot"],
  workspaceLaunch: ["read-only", "workspace-write"],
  sandboxLaunch: ["bwrap", "openshell", "native"],
  runnerEgress: policy,
  outboundCheck: policy,
  privateNetworks: ["allowed", "restricted"],
  loopback: ["blocked", "port-check", "allowed"],
  dashboardListener: ["loopback", "other"],
  dashboardAuthMode: ["auto", "iap", "cloudflare-access", "token"],
  dashboardAdminList: ["configured", "empty"],
  dashboardRole: ["admin", "editor", "viewer"],
  dashboardSignIn: ["token", "local-dev", "iap", "cloudflare-access"],
  vaultUnlock: custody,
  vaultWrite: custody,
  vaultKeyRotation: custody,
  vaultRemoval: custody,
  syncCommand: providers,
  syncLocalFiles: ["docker"],
  simulatedSync: providers,
};
export type Control = keyof typeof values;

function evidenceSource(control: Control) {
  if (control === "simulatedSync") {
    return "simulation";
  }
  if (control === "syncCommand") {
    return "provider-command";
  }
  if (control === "syncLocalFiles") {
    return "local-files";
  }
  return control.startsWith("vault") ? "local-vault" : "runtime";
}

const runner = new AsyncLocalStorage<{ dataDir: string; observed: Map<Control, string> }>();

export function withRunnerEvidence<T>(dataDir: string, action: () => T): T {
  return runner.run({ dataDir, observed: new Map() }, action);
}

export function observeSandboxLaunch(child: ChildProcess, driver: ResolvedOsSandboxDriver, mode: SandboxMode): void {
  if (runner.getStore()) {
    child.once("spawn", () => {
      observeRunnerControl("sandboxLaunch", driver);
      observeRunnerControl("workspaceLaunch", mode);
    });
  }
}

export function observeRunnerControl(control: Control, value: string): void {
  const current = runner.getStore();
  if (current && current.observed.get(control) !== value) {
    if (recordControl(current.dataDir, control, value)) {
      current.observed.set(control, value);
    }
  }
}

export function controlDataDir(repoDir: string, configured?: string): string {
  const current = path.resolve(process.env.AGENT_REPO_DIR || process.cwd()) === path.resolve(repoDir);
  const override = current ? process.env.AGENT_DATA_DIR?.trim() : undefined;
  return path.resolve(repoDir, override || configured?.trim() || ".agent-data");
}

function scopeId(dataDir: string): string {
  return createHash("sha256").update(JSON.stringify([os.hostname(), path.resolve(dataDir)])).digest("hex");
}

function evidenceDir(dataDir: string): string {
  return path.join(dataDir, "control-evidence", scopeId(dataDir));
}

// Keep host observations outside the shared agent database and its published snapshots.
export function recordControl(dataDir: string, control: Control, value: string): boolean {
  if (!Object.hasOwn(values, control) || !values[control].includes(value)) {
    return false;
  }
  const dir = evidenceDir(dataDir);
  const temp = path.join(dir, randomUUID() + ".tmp");
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const row = { observedAt: new Date().toISOString(), value };
    fs.writeFileSync(temp, JSON.stringify(row), { flag: "wx", mode: 0o600 });
    fs.renameSync(temp, path.join(dir, control + ".json"));
    return true;
  } catch {
    try {
      fs.rmSync(temp, { force: true });
    } catch {
      // A read-only data directory can also prevent cleanup.
    }
    console.warn("LiftOff could not save a control observation for " + control + ".");
    return false;
  }
}

export function isUtcTime(value: unknown): value is string {
  return typeof value === "string" && value.length === 24 &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
}

export function isCloudProvider(value: unknown): value is string {
  return typeof value === "string" && providers.includes(value);
}

function lastObservation(dir: string, control: Control, now: string) {
  const file = path.join(dir, control + ".json");
  try {
    const info = fs.lstatSync(file);
    if (info.isFile() && info.size <= 512) {
      const row: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
      if (row && typeof row === "object" &&
          "observedAt" in row && isUtcTime(row.observedAt) && row.observedAt <= now &&
          "value" in row && typeof row.value === "string" && values[control].includes(row.value)) {
        return { control, status: "recorded", source: evidenceSource(control), observedAt: row.observedAt, value: row.value };
      }
    }
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return { control, status: "unobserved" };
    }
  }
  return { control, status: "unreadable" };
}

export function controlEvidence(dataDir: string) {
  const checkedAt = new Date().toISOString();
  const dir = evidenceDir(dataDir);
  const observations = Object.keys(values).filter(isControl).map(key => lastObservation(dir, key, checkedAt));
  return { scope: "host-data-directory", scopeId: scopeId(dataDir), checkedAt, observations };
}

function isControl(key: string): key is Control {
  return Object.hasOwn(values, key);
}

export function formatControlEvidence(report: ReturnType<typeof controlEvidence>): string {
  const rows = report.observations.map(item => item.observedAt
    ? `  ${item.control}  ${item.value}  ${item.observedAt}  (${item.source})`
    : `  ${item.control}  ${item.status}`);
  return [
    "Last observations on this host and data directory",
    "Scope " + report.scopeId,
    ...rows,
    "A launch records the driver started. A network check records LiftOff’s application policy.",
    "An earlier observation can outlive the process. A local vault removal leaves provider access unchanged.",
    "Sync commands and simulations do not verify cloud permissions or revocation.",
  ].join("\n");
}
