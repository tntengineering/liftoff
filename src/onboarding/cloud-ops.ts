import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { ProcessSubscriptionCliExecutor } from "../cli-runner/executor.ts";
import { type CliProvider, parseEnvFileContent } from "../config.ts";
import {
  type CloudSyncExecRunner,
  detectConfiguredCloudVaultTarget,
  setVaultSecrets,
  syncVaultToCloudProvider,
} from "../security/vault.ts";
import { resolvePackageRoot } from "./scaffolder.ts";
import { parseHumanSchedule } from "./schedule.ts";
import {
  execCrossPlatformSync,
  resolveCrossPlatformSpawnSpec,
  runPosixScriptCrossPlatform,
} from "./windows-compat.ts";

export interface GcpProjectSummary {
  projectId: string;
  name: string;
  billingEnabled?: boolean;
  billingAccountName?: string;
}

export interface GcpBillingAccountSummary {
  accountId: string;
  displayName: string;
  open: boolean;
}

export interface GcpBillingReadinessReport {
  projectId: string;
  billingEnabled: boolean;
  billingAccountId?: string;
  accessibleBillingAccounts: GcpBillingAccountSummary[];
  alreadyBilledProjects: string[];
  adminSlackSnippet: string;
  zeroBillingFallbacks: string[];
}

export interface PreflightReport {
  claudeAuthenticated: boolean;
  claudeDetail: string;
  codexAuthenticated: boolean;
  codexDetail: string;
  geminiAuthenticated: boolean;
  geminiDetail: string;
  ghInstalled: boolean;
  ghAuthenticated: boolean;
  ghAccount?: string;
  gcloudInstalled: boolean;
  gcloudAuthenticated: boolean;
  gcloudAccount?: string;
  gcpProjects: GcpProjectSummary[];
  gcpBillingAccounts?: GcpBillingAccountSummary[];
}

function tryExec(cmd: string, args: string[], timeoutMs = 8_000): { ok: boolean; stdout: string; stderr: string } {
  try {
    const stdout = execCrossPlatformSync(cmd, args, {
      stdio: ["ignore", "pipe", "pipe"],
      timeout: timeoutMs,
    });
    return { ok: true, stdout: stdout.trim(), stderr: "" };
  } catch (err) {
    const e = err as { stdout?: string | Buffer; stderr?: string | Buffer; message?: string };
    return {
      ok: false,
      stdout: e.stdout ? String(e.stdout).trim() : "",
      stderr: e.stderr ? String(e.stderr).trim() : e.message ?? "",
    };
  }
}

function commandExists(cmd: string): boolean {
  const probe = process.platform === "win32" ? "where" : "which";
  return tryExec(probe, [cmd], 3_000).ok;
}

/**
 * Inspects the user's laptop for Claude/Codex subscriptions, GitHub CLI, and Google Cloud projects
 * so both the Browser Setup Wizard and `/launch` slash command can guide non-technical users cleanly.
 */
export async function runOnboardingPreflight(): Promise<PreflightReport> {
  const executor = new ProcessSubscriptionCliExecutor();
  const [claudeAuth, codexAuth, geminiAuth] = await Promise.all([
    executor.checkAuthStatus("claude"),
    executor.checkAuthStatus("codex"),
    executor.checkAuthStatus("gemini"),
  ]);

  const ghInstalled = commandExists("gh");
  let ghAuthenticated = false;
  let ghAccount: string | undefined;
  if (ghInstalled) {
    const ghUser = tryExec("gh", ["api", "user", "--jq", ".login"]);
    if (ghUser.ok && ghUser.stdout) {
      ghAuthenticated = true;
      ghAccount = ghUser.stdout;
    }
  }

  const gcloudInstalled = commandExists("gcloud");
  let gcloudAuthenticated = false;
  let gcloudAccount: string | undefined;
  let gcpProjects: GcpProjectSummary[] = [];
  let gcpBillingAccounts: GcpBillingAccountSummary[] = [];

  if (gcloudInstalled) {
    const acct = tryExec("gcloud", [
      "auth",
      "list",
      "--filter=status:ACTIVE",
      "--format=value(account)",
    ]);
    if (acct.ok && acct.stdout) {
      gcloudAuthenticated = true;
      gcloudAccount = acct.stdout.split(/\r?\n/)[0]?.trim();
      const projRes = tryExec(
        "gcloud",
        ["projects", "list", "--format=json(projectId,name)", "--limit=25"],
        12_000,
      );
      if (projRes.ok && projRes.stdout) {
        try {
          const parsed = JSON.parse(projRes.stdout) as Array<{ projectId?: string; name?: string }>;
          gcpProjects = parsed
            .filter((p) => Boolean(p.projectId))
            .map((p) => ({
              projectId: p.projectId!,
              name: p.name ?? p.projectId!,
            }));
        } catch {
          // Ignore malformed gcloud output
        }
      }

      const billAccts = tryExec(
        "gcloud",
        ["billing", "accounts", "list", "--format=json(name,displayName,open)"],
        8_000,
      );
      if (billAccts.ok && billAccts.stdout) {
        try {
          const parsedAccts = JSON.parse(billAccts.stdout) as Array<{
            name?: string;
            displayName?: string;
            open?: boolean;
          }>;
          gcpBillingAccounts = parsedAccts
            .filter((a) => Boolean(a.name))
            .map((a) => ({
              accountId: String(a.name).replace(/^billingAccounts\//, ""),
              displayName: a.displayName ?? String(a.name),
              open: Boolean(a.open),
            }));
        } catch {
          // Ignore malformed billing accounts JSON
        }
      }

      // Enrich up to 8 candidate projects with billingEnabled so wizards surface ready projects first
      for (const proj of gcpProjects.slice(0, 8)) {
        const bInfo = tryExec(
          "gcloud",
          [
            "billing",
            "projects",
            "describe",
            proj.projectId,
            "--format=json(billingEnabled,billingAccountName)",
          ],
          4_000,
        );
        if (bInfo.ok && bInfo.stdout) {
          try {
            const parsedInfo = JSON.parse(bInfo.stdout) as {
              billingEnabled?: boolean;
              billingAccountName?: string;
            };
            proj.billingEnabled = Boolean(parsedInfo.billingEnabled);
            proj.billingAccountName = parsedInfo.billingAccountName;
          } catch {
            // Ignore billing describe parse error
          }
        }
      }
    }
  }

  return {
    claudeAuthenticated: claudeAuth.authenticated,
    claudeDetail: claudeAuth.detail,
    codexAuthenticated: codexAuth.authenticated,
    codexDetail: codexAuth.detail,
    geminiAuthenticated: geminiAuth.authenticated,
    geminiDetail: geminiAuth.detail,
    ghInstalled,
    ghAuthenticated,
    ghAccount,
    gcloudInstalled,
    gcloudAuthenticated,
    gcloudAccount,
    gcpProjects,
    gcpBillingAccounts,
  };
}

/**
 * Checks whether a target GCP project has an active billing account linked (required by Google Cloud
 * even for `$0.00/mo` Always-Free `e2-micro` VMs), lists sibling projects that already have active
 * billing, optionally links an open billing account when permitted, and builds a ready-to-paste
 * Slack snippet for the org's Billing Admin when the user lacks `roles/billing.user`.
 */
export function inspectGcpBillingReadiness(opts: {
  projectId: string;
  autoLink?: boolean;
  execOverride?: (cmd: string, args: string[]) => { ok: boolean; stdout: string; stderr: string };
}): GcpBillingReadinessReport {
  const run = opts.execOverride ?? ((cmd: string, args: string[]) => tryExec(cmd, args, 8_000));
  const projectId = opts.projectId.trim();

  let billingEnabled = false;
  let billingAccountId: string | undefined;

  const desc = run("gcloud", [
    "billing",
    "projects",
    "describe",
    projectId,
    "--format=json(billingEnabled,billingAccountName)",
  ]);
  if (desc.ok && desc.stdout) {
    try {
      const parsed = JSON.parse(desc.stdout) as {
        billingEnabled?: boolean;
        billingAccountName?: string;
      };
      billingEnabled = Boolean(parsed.billingEnabled);
      if (parsed.billingAccountName) {
        billingAccountId = parsed.billingAccountName.replace(/^billingAccounts\//, "");
      }
    } catch {
      // Ignore parse error
    }
  }

  const accessibleBillingAccounts: GcpBillingAccountSummary[] = [];
  const accts = run("gcloud", [
    "billing",
    "accounts",
    "list",
    "--format=json(name,displayName,open)",
  ]);
  if (accts.ok && accts.stdout) {
    try {
      const list = JSON.parse(accts.stdout) as Array<{
        name?: string;
        displayName?: string;
        open?: boolean;
      }>;
      for (const a of list) {
        if (!a.name) continue;
        accessibleBillingAccounts.push({
          accountId: a.name.replace(/^billingAccounts\//, ""),
          displayName: a.displayName ?? a.name,
          open: Boolean(a.open),
        });
      }
    } catch {
      // Ignore
    }
  }

  const openAcct = accessibleBillingAccounts.find((a) => a.open);
  if (!billingEnabled && opts.autoLink && openAcct) {
    const linkRes = run("gcloud", [
      "billing",
      "projects",
      "link",
      projectId,
      `--billing-account=${openAcct.accountId}`,
    ]);
    if (linkRes.ok) {
      billingEnabled = true;
      billingAccountId = openAcct.accountId;
    }
  }

  const alreadyBilledProjects: string[] = [];
  const projs = run("gcloud", ["projects", "list", "--format=value(projectId)", "--limit=15"]);
  if (projs.ok && projs.stdout) {
    for (const candidate of projs.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean).slice(0, 8)) {
      if (candidate === projectId) continue;
      const pDesc = run("gcloud", [
        "billing",
        "projects",
        "describe",
        candidate,
        "--format=value(billingEnabled)",
      ]);
      if (pDesc.ok && /^true$/i.test(pDesc.stdout.trim())) {
        alreadyBilledProjects.push(candidate);
      }
    }
  }

  const suggestedAcct = openAcct?.accountId ?? "<ORG_BILLING_ACCOUNT_ID>";
  const adminSlackSnippet =
    `Hi! Could a GCP Billing Admin link our billing account to project \`${projectId}\` (needed even for Google's $0/mo free e2-micro VM)? One-liner:\n` +
    `\`gcloud billing projects link ${projectId} --billing-account=${suggestedAcct}\``;

  return {
    projectId,
    billingEnabled,
    billingAccountId,
    accessibleBillingAccounts,
    alreadyBilledProjects,
    adminSlackSnippet,
    zeroBillingFallbacks: [
      ...(alreadyBilledProjects.length > 0
        ? [`Deploy into an existing billed project right now: npx @tntgrowth/liftoff deploy -c gcp --project ${alreadyBilledProjects[0]}`]
        : []),
      "Co-host on an existing team VM for $0 extra: npx @tntgrowth/liftoff agents add \"My Agent\" --share-host",
      "Deploy to Cloudflare or Docker without GCP Billing Admin: npx @tntgrowth/liftoff deploy -c cloudflare",
    ],
  };
}

export function slugifyAgentName(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 28);
  return slug || "my-agent";
}

export interface WizardSettingsInput {
  agentName: string;
  agentSlug?: string;
  cli: CliProvider;
  fallbackChain?: string;
  quotaPolicy?: "automatic" | "pause";
  mode: "pipeline" | "workspace" | "hybrid" | "team" | "workflow";
  selfImproveMode?: "off" | "propose" | "autonomous";
  scheduleInput: string;
  timezone: string;
  uiEnabled: boolean;
  adminEmails: string;
  gcpProjectId?: string;
  gcpRegion?: string;
  githubRepo?: string;
  rubricContent?: string;
}

const ENV_ASSIGNMENT = /^(\s*(?:export\s+)?(\w+)\s*=)/;
const LINE_BREAK = /[\r\n]/;
const NEWLINE = /\r?\n/;
const TEMPLATE_SETTINGS = /^(?:export\s+)?(?:AGENT_TRUST_MODE|AGENT_LOCKDOWN|EMERGENCY_LOCKDOWN|AGENT_SIGNALS_FILE|ACTIVE_RECIPE_ID|ACTIVE_BLUEPRINT_ID|ACTION_QUEUE_ENABLED|AGENT_BILLING_FAILSAFE|ALLOW_API_KEY_BILLING|WATCHDOG_ALERT_WEBHOOK_URL)\s*=/;

export function configuredGcpProject(value?: string): string {
  const project = value?.trim() ?? "";
  return project === "your-gcp-project-id" ? "" : project;
}

function updateSettings(content: string, changes: Map<string, string>): string {
  const newline = content.includes("\r\n") ? "\r\n" : "\n";
  const lines = content.split(newline);
  for (let i = lines.length - 1; i >= 0 && changes.size; i--) {
    const match = ENV_ASSIGNMENT.exec(lines[i] ?? "");
    if (!match?.[2]) {
      continue;
    }
    const value = changes.get(match[2]);
    if (value === undefined) {
      continue;
    }
    lines[i] = match[1] + '"' + value + '"';
    changes.delete(match[2]);
  }
  if (changes.size) {
    if (lines.at(-1) === "") {
      lines.pop();
    }
    for (const [key, value] of changes) {
      lines.push(key + '="' + value + '"');
    }
    lines.push("");
  }
  return lines.join(newline);
}

export function saveWizardSettings(repoDir: string, input: WizardSettingsInput): {
  configPath: string;
  slug: string;
  onCalendar: string;
  scheduleSummary: string;
} {
  const resolvedSchedule = parseHumanSchedule(input.scheduleInput, input.timezone);

  const configPath = path.join(repoDir, "agent.config.env");
  const templatePath = path.join(repoDir, "agent.config.env.example");
  const configured = fs.existsSync(configPath);
  const existingContent = configured
    ? fs.readFileSync(configPath, "utf8")
    : fs.existsSync(templatePath)
      ? fs.readFileSync(templatePath, "utf8")
      : "";
  const existingMap = parseEnvFileContent(existingContent);
  const slug = slugifyAgentName(input.agentSlug?.trim() || input.agentName);

  const gcpProject = configuredGcpProject(input.gcpProjectId ?? existingMap.GCP_PROJECT_ID);
  const gcpRegion = (input.gcpRegion ?? existingMap.GCP_REGION ?? "us-east1").trim() || "us-east1";
  const githubRepo = (input.githubRepo ?? existingMap.GITHUB_REPO ?? "").trim();
  const editable = {
    AGENT_SLUG: slug,
    AGENT_NAME: input.agentName.replace(/"/g, "'").trim() || "My Autonomous Agent",
    AGENT_TIMEZONE: input.timezone.trim() || "America/New_York",
    AGENT_CLI: input.cli,
    AGENT_FALLBACK_CLIS: input.fallbackChain?.replace(/"/g, "").trim(),
    AGENT_QUOTA_POLICY: input.quotaPolicy,
    AGENT_MODE: input.mode,
    AGENT_SELF_IMPROVE_MODE: input.selfImproveMode,
    AGENT_SCHEDULE: input.scheduleInput.replace(/"/g, "'").trim(),
    AGENT_SCHEDULE_ONCALENDAR: resolvedSchedule.onCalendar,
    UI_ENABLED: String(input.uiEnabled),
    UI_ADMIN_EMAILS: input.adminEmails.replace(/"/g, "").trim(),
    GCP_PROJECT_ID: input.gcpProjectId === undefined && !existingMap.GCP_PROJECT_ID ? undefined : gcpProject,
    GCP_REGION: input.gcpRegion === undefined ? undefined : gcpRegion,
    GITHUB_REPO: input.githubRepo?.trim(),
  };
  const changes = new Map<string, string>();
  for (const [key, value] of Object.entries(editable)) {
    if (value === undefined) {
      continue;
    }
    if (LINE_BREAK.test(value)) {
      throw new Error("Enter each setting on a single line.");
    }
    if (!configured || value !== existingMap[key]) {
      changes.set(key, value);
    }
  }

  if (configured && existingContent.trim()) {
    if (changes.size) {
      fs.writeFileSync(configPath, updateSettings(existingContent, changes), "utf8");
    }
  } else {
    const defaults = {
      AGENT_PAUSED: existingMap.AGENT_PAUSED ?? "false",
      AGENT_ACCOUNT_PROFILE: existingMap.AGENT_ACCOUNT_PROFILE ?? "",
      AGENT_FALLBACK_CLIS: existingMap.AGENT_FALLBACK_CLIS ?? "",
      AGENT_QUOTA_POLICY: existingMap.AGENT_QUOTA_POLICY === "pause" ? "pause" : "automatic",
      AGENT_MODEL: existingMap.AGENT_MODEL ?? "",
      AGENT_SANDBOX: existingMap.AGENT_SANDBOX ?? "read-only",
      AGENT_MEMORY_ENABLED: existingMap.AGENT_MEMORY_ENABLED ?? "true",
      AGENT_SELF_IMPROVE_MODE: existingMap.AGENT_SELF_IMPROVE_MODE ?? "propose",
      AGENT_ENABLE_TRIGGER_WATCHER: "true",
      AGENT_ENABLE_QUEUE_POLLER: existingMap.AGENT_ENABLE_QUEUE_POLLER ?? "false",
      STORAGE_BACKEND: existingMap.STORAGE_BACKEND || "local",
      GCS_BUCKET: gcpProject ? `${gcpProject}-${slug}` : existingMap.GCS_BUCKET ?? "",
      PORT: existingMap.PORT ?? "8080",
      UI_AUTH_MODE: existingMap.UI_AUTH_MODE ?? "auto",
      UI_LOCAL_DEV_EMAIL: existingMap.UI_LOCAL_DEV_EMAIL ?? "dev@localhost",
      GCP_PROJECT_ID: gcpProject,
      GCP_REGION: gcpRegion,
      GCP_ZONE: `${gcpRegion}-b`,
      GCE_MACHINE_TYPE: existingMap.GCE_MACHINE_TYPE ?? "e2-micro",
      GCE_DISK_SIZE_GB: existingMap.GCE_DISK_SIZE_GB ?? "20",
      GCE_SWAP_SIZE_GB: existingMap.GCE_SWAP_SIZE_GB ?? "4",
      GITHUB_REPO: githubRepo,
      GCP_ENABLE_IAP: "true",
      GCP_RUNTIME_SECRETS: existingMap.GCP_RUNTIME_SECRETS ?? "",
      GCP_GITHUB_SSH_SECRET: existingMap.GCP_GITHUB_SSH_SECRET ?? "",
    };
    const lines = [
      "# Generated by Agent Starter Setup Wizard",
      ...Object.entries({ ...defaults, ...Object.fromEntries(changes) }).map(([key, value]) => `${key}="${value}"`),
      ...existingContent.split(NEWLINE).filter((line) =>
        TEMPLATE_SETTINGS.test(line.trim())
      ),
      "",
    ];
    fs.writeFileSync(configPath, lines.join("\n"), "utf8");
  }

  if (input.rubricContent !== undefined && input.rubricContent.trim().length > 0) {
    const rubricPath = path.join(repoDir, "agent", "RUBRIC.md");
    fs.mkdirSync(path.dirname(rubricPath), { recursive: true });
    fs.writeFileSync(rubricPath, input.rubricContent.trim() + "\n", "utf8");
  }

  return {
    configPath,
    slug,
    onCalendar: resolvedSchedule.onCalendar,
    scheduleSummary: resolvedSchedule.humanSummary,
  };
}

/**
 * Day-2 Zero-Console Cloud Operations (share dashboard access, trigger cloud run, tail logs, store secret).
 */
export function loadDeploymentTarget(repoDir: string): {
  vmName: string;
  slug: string;
  projectId: string;
  region: string;
  zone: string;
  uiEnabled: boolean;
  configMap: Record<string, string>;
} {
  const configPath = path.join(repoDir, "agent.config.env");
  if (!fs.existsSync(configPath)) {
    throw new Error("agent.config.env not found. Run setup first (`npm run setup` or `/launch`).");
  }
  const map = parseEnvFileContent(fs.readFileSync(configPath, "utf8"));
  const projectId = configuredGcpProject(map.GCP_PROJECT_ID);
  if (!projectId) {
    throw new Error("GCP_PROJECT_ID is not configured in agent.config.env yet.");
  }
  const region = (map.GCP_REGION ?? "us-east1").trim() || "us-east1";
  const zone = (map.GCP_ZONE ?? `${region}-b`).trim() || `${region}-b`;
  const slug = (map.AGENT_SLUG ?? "my-agent").trim() || "my-agent";
  const uiEnabled = (map.UI_ENABLED ?? "true").toLowerCase() !== "false";
  const vmName = map.GCE_INSTANCE_NAME?.trim() || slug + "-runner";
  if (![slug, vmName].every(value => /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(value))) {
    throw new Error("Check AGENT_SLUG and GCE_INSTANCE_NAME before managing this VM.");
  }
  return { slug, vmName, projectId, region, zone, uiEnabled, configMap: map };
}

export function resolveRunNow(repoDir: string):
  | { kind: "ssh" | "gcloud"; args: string[] }
  | { kind: "queue"; remote: boolean } {
  const file = path.join(repoDir, "agent.config.env");
  const map: Record<string, string> = fs.existsSync(file) ? parseEnvFileContent(fs.readFileSync(file, "utf8")) : {};
  if (/^(true|yes|on|1)$/i.test(map.AGENT_PAUSED ?? "")) {
    throw new Error("Resume the agent before requesting a run.");
  }
  const target = map.DEPLOY_TARGET?.trim().toLowerCase();
  const host = map.DEPLOY_SSH_HOST?.trim();
  const slug = map.AGENT_SLUG?.trim() || "my-agent";
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(slug)) throw new Error("Check AGENT_SLUG.");
  const command = `sudo systemctl start ${slug}-run.service && sudo journalctl -u ${slug}-run.service -n 40 --no-pager`;
  if (target === "gcp" || target === "google" || (!target && !host && configuredGcpProject(map.GCP_PROJECT_ID))) {
    const { projectId, zone, vmName } = loadDeploymentTarget(repoDir);
    return { kind: "gcloud", args: [
      "compute", "ssh", vmName, `--project=${projectId}`, `--zone=${zone}`, `--command=${command}`,
    ] };
  }
  if (host && (!target || ["ssh", "azure", "aws", "lightsail", "digitalocean", "linode", "hetzner"].includes(target))) {
    if (host.startsWith("-") || !/^(?:[a-zA-Z0-9._-]+@)?[a-zA-Z0-9.:_-]+$/.test(host)) {
      throw new Error("Check DEPLOY_SSH_HOST before starting the runner.");
    }
    return { kind: "ssh", args: ["--", host, command] };
  }
  return { kind: "queue", remote: Boolean(target && target !== "local") };
}

export function shareCloudUiAccess(repoDir: string, email: string, revoke = false): string {
  const cleanEmail = email.trim().toLowerCase();
  if (!cleanEmail.includes("@")) {
    throw new Error(`Invalid email address: "${email}"`);
  }
  const { slug, projectId, region, uiEnabled } = loadDeploymentTarget(repoDir);
  if (!uiEnabled) {
    throw new Error("Dashboard UI is disabled (UI_ENABLED=false).");
  }
  const verb = revoke ? "remove-iam-policy-binding" : "add-iam-policy-binding";
  const service = `${slug}-ui`;

  execFileSync(
    "gcloud",
    [
      "run",
      "services",
      verb,
      service,
      `--project=${projectId}`,
      `--region=${region}`,
      `--member=user:${cleanEmail}`,
      "--role=roles/run.invoker",
    ],
    { stdio: "inherit" },
  );

  execFileSync(
    "gcloud",
    [
      "iap",
      "web",
      verb,
      `--project=${projectId}`,
      "--resource-type=cloud-run",
      `--region=${region}`,
      `--service=${service}`,
      `--member=user:${cleanEmail}`,
      "--role=roles/iap.httpsResourceAccessor",
    ],
    { stdio: "inherit" },
  );

  return revoke
    ? `Removed dashboard access for ${cleanEmail}.`
    : `Granted Google Sign-In dashboard access to ${cleanEmail} on ${service}.`;
}

export interface StoreCloudRuntimeSecretOptions {
  cloud?: string;
  sshTarget?: string;
  vaultName?: string;
  keyDir?: string;
  preferKeychain?: boolean;
  execRunner?: CloudSyncExecRunner;
}

export function storeCloudRuntimeSecret(
  repoDir: string,
  envVarName: string,
  secretValue: string,
  opts?: StoreCloudRuntimeSecretOptions,
): string {
  const cleanEnv = envVarName.trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9_]*$/.test(cleanEnv)) {
    throw new Error(`Invalid environment variable name "${envVarName}" (use e.g. SLACK_BOT_TOKEN).`);
  }
  const trimmedVal = secretValue.replace(/[\r\n]+$/, "");
  if (!trimmedVal.trim()) {
    throw new Error("Secret value cannot be empty.");
  }

  // 1. Always encrypt into LiftOff's zero-.env AES-256-GCM vault (unlocked via OS Keychain or outside-repo 0600 key)
  const saved = setVaultSecrets(
    repoDir,
    { [cleanEnv]: trimmedVal },
    {
      keyDir: opts?.keyDir,
      preferKeychain: opts?.preferKeychain,
    },
  );

  // 2. Resolve active cloud target (explicit --cloud flag > agent.config.env HOST_PROVIDER / VPS_PROVIDER / DEPLOY_TARGET / GCP_PROJECT_ID / wrangler / fly)
  const explicitCloud = (opts?.cloud ?? "").trim().toLowerCase();
  if (explicitCloud === "local" || explicitCloud === "none") {
    return `Encrypted ${cleanEnv} into LiftOff Vault (${saved.vaultPath}, unlocked via ${saved.keySource}; zero .env files).`;
  }

  const activeCloud = explicitCloud || detectConfiguredCloudVaultTarget(repoDir);
  if (!activeCloud) {
    return `Encrypted ${cleanEnv} into LiftOff Vault (${saved.vaultPath}, unlocked via ${saved.keySource}; zero .env files). Run 'liftoff vault sync -c <cloud>' after choosing a cloud host.`;
  }

  const syncPlan = syncVaultToCloudProvider(repoDir, activeCloud, {
    sshTarget: opts?.sshTarget,
    vaultName: opts?.vaultName,
    keyDir: opts?.keyDir,
    preferKeychain: opts?.preferKeychain,
    execRunner: opts?.execRunner,
  });

  if (syncPlan.evidence === "simulation") {
    return `Encrypted ${cleanEnv} into LiftOff Vault. Simulated a sync to ${syncPlan.cloud}. Provider access remains unverified.`;
  }
  if (syncPlan.evidence === "local-files") {
    return `Encrypted ${cleanEnv} into LiftOff Vault and prepared local Docker files. Deployment remains unverified.`;
  }
  if (syncPlan.evidence !== "command-completed") {
    return `Encrypted ${cleanEnv} into LiftOff Vault. No sync command ran.`;
  }
  return `Encrypted ${cleanEnv} into LiftOff Vault. The sync command for ${syncPlan.cloud} completed for ${syncPlan.syncedCount} secret(s). Provider access remains unverified.`;
}

export function assertDedicatedGcpTarget(map: Record<string, string>) {
  const vm = map.GCE_INSTANCE_NAME?.trim();
  if (vm && vm !== (map.AGENT_SLUG || "my-agent") + "-runner") {
    throw new Error("This agent uses " + vm + ". Automatic provisioning would create a different VM. Keep the shared server and verify its per-agent installation.");
  }
}

export function getCloudDeploymentSummary(repoDir: string): Record<string, unknown> {
  const { slug, vmName, projectId, region, zone, uiEnabled } = loadDeploymentTarget(repoDir);
  let uiUrl: string | null = null;
  if (uiEnabled) {
    const urlRes = tryExec("gcloud", [
      "run",
      "services",
      "describe",
      `${slug}-ui`,
      `--project=${projectId}`,
      `--region=${region}`,
      "--format=value(status.url)",
    ]);
    if (urlRes.ok && urlRes.stdout) {
      uiUrl = urlRes.stdout;
    }
  }

  const vmRes = tryExec("gcloud", [
    "compute",
    "instances",
    "describe",
    vmName,
    `--project=${projectId}`,
    `--zone=${zone}`,
    "--format=value(status)",
  ]);

  return {
    slug,
    projectId,
    region,
    zone,
    vmName,
    vmStatus: vmRes.ok ? vmRes.stdout : "UNKNOWN",
    uiService: uiEnabled ? `${slug}-ui` : null,
    uiUrl,
  };
}

/**
 * Deploys code, RUBRIC.md, workspace files, schedule updates, and optional Cloud Run UI changes
 * directly from the user's computer to Google Cloud - with ZERO GitHub repository or git required!
 */
export function deployDirectToGcp(repoDir: string): string {
  const { slug, projectId, region, zone, uiEnabled, configMap } = loadDeploymentTarget(repoDir);
  assertDedicatedGcpTarget(configMap);
  const configPath = path.join(repoDir, "agent.config.env");

  // Re-resolve plain-English AGENT_SCHEDULE if present so schedule changes take effect
  const rawSchedule = configMap.AGENT_SCHEDULE?.trim();
  const tz = configMap.AGENT_TIMEZONE?.trim() || "America/New_York";
  if (rawSchedule) {
    const resolved = parseHumanSchedule(rawSchedule, tz);
    let content = fs.readFileSync(configPath, "utf8");
    if (/^AGENT_SCHEDULE_ONCALENDAR=/m.test(content)) {
      content = content.replace(
        /^AGENT_SCHEDULE_ONCALENDAR=.*$/m,
        `AGENT_SCHEDULE_ONCALENDAR="${resolved.onCalendar}"`,
      );
    } else {
      content += `\nAGENT_SCHEDULE_ONCALENDAR="${resolved.onCalendar}"\n`;
    }
    fs.writeFileSync(configPath, content, "utf8");
  }

  const tag = `direct-${Date.now()}`;
  const uiService = `${slug}-ui`;
  const imageUri = `${region}-docker.pkg.dev/${projectId}/${slug}/agent:${tag}`;
  const gcsBucket = (configMap.GCS_BUCKET ?? "").trim() || `${projectId}-${slug}`;

  // 1. Build & push container directly from local folder via Cloud Build
  execFileSync(
    "gcloud",
    [
      "builds",
      "submit",
      `--project=${projectId}`,
      `--region=${region}`,
      "--config=deploy/cloudbuild.gcp.yaml",
      `--substitutions=_REGION=${region},_REPO=${slug},_IMAGE=agent,_UI_SERVICE=${uiService},_TAG=${tag},_DEPLOY_CLOUD_RUN=false`,
      "--suppress-logs",
      ".",
    ],
    { cwd: repoDir, stdio: "inherit" },
  );

  // 2. Roll out Cloud Run UI if enabled
  if (uiEnabled) {
    const adminEmails = (configMap.UI_ADMIN_EMAILS ?? "").trim();
    const agentName = (configMap.AGENT_NAME ?? "Autonomous Agent").trim();
    execFileSync(
      "gcloud",
      [
        "run",
        "services",
        "update",
        uiService,
        `--project=${projectId}`,
        `--region=${region}`,
        `--image=${imageUri}`,
        `--update-env-vars=AGENT_SLUG=${slug},AGENT_NAME=${agentName},STORAGE_BACKEND=gcs,GCS_BUCKET=${gcsBucket},UI_ENABLED=true,UI_ADMIN_EMAILS=${adminEmails}`,
      ],
      { cwd: repoDir, stdio: "inherit" },
    );
  }

  // 3. Push updated agent.config.env metadata to Runner VM and re-apply systemd timers/env
  const vmCheck = tryExec("gcloud", [
    "compute",
    "instances",
    "describe",
    `${slug}-runner`,
    `--project=${projectId}`,
    `--zone=${zone}`,
    "--format=value(status)",
  ]);
  if (!vmCheck.ok || vmCheck.stdout !== "RUNNING") {
    throw new Error("The new image is available, but the runner VM is unavailable. Start or provision the runner before redeploying.");
  }
  const identity = tryExec("gcloud", [
    "compute", "instances", "describe", `${slug}-runner`, `--project=${projectId}`, `--zone=${zone}`,
    "--format=value(serviceAccounts[0].email)",
  ]);
  if (!identity.ok || identity.stdout !== `${slug}-runner@${projectId}.iam.gserviceaccount.com`) {
    throw new Error("Could not confirm the LiftOff runner identity. Left the VM startup script unchanged.");
  }
  execFileSync(
    "gcloud",
    [
      "compute",
      "instances",
      "add-metadata",
      `${slug}-runner`,
      `--project=${projectId}`,
      `--zone=${zone}`,
      `--metadata-from-file=startup-script=deploy/setup-runner-vm.sh,agent-config=${configPath}`,
    ],
    { cwd: repoDir, stdio: "inherit" },
  );

  execFileSync(
    "gcloud",
    [
      "compute",
      "ssh",
      `${slug}-runner`,
      `--project=${projectId}`,
      `--zone=${zone}`,
      "--command=sudo google_metadata_script_runner startup",
    ],
    { cwd: repoDir, stdio: "inherit" },
  );

  return `Deployed latest agent files and schedule (${tag}) directly to GCP (${projectId}).`;
}

export type CloudProvisionerTarget =
  | "gcp"
  | "azure"
  | "digitalocean"
  | "cloudflare"
  | "linode"
  | "hetzner"
  | "fly"
  | "lightsail";

/**
 * Unified 1-command cloud provisioner dispatcher across GCP, Azure, DigitalOcean, Cloudflare,
 * Linode, Hetzner, Fly.io, and AWS Lightsail.
 */
export function deployToCloudProvider(
  repoDir: string,
  targetRaw?: string,
  extraArgs: string[] = [],
): string {
  const normalized = (targetRaw ?? "gcp").trim().toLowerCase();
  if (!normalized || normalized === "gcp" || normalized === "google") {
    return deployDirectToGcp(repoDir);
  }

  const scriptByTarget: Record<string, string> = {
    azure: "provision-azure.sh",
    az: "provision-azure.sh",
    digitalocean: "provision-digitalocean.sh",
    do: "provision-digitalocean.sh",
    cloudflare: "provision-cloudflare.sh",
    cf: "provision-cloudflare.sh",
    linode: "provision-linode.sh",
    akamai: "provision-linode.sh",
    hetzner: "provision-hetzner.sh",
    fly: "provision-fly.sh",
    "fly.io": "provision-fly.sh",
    lightsail: "provision-lightsail.sh",
    aws: "provision-lightsail.sh",
  };

  const scriptName = scriptByTarget[normalized];
  if (!scriptName) {
    throw new Error(
      `Unknown cloud provider "${targetRaw}". Supported targets: gcp, cloudflare, aws, azure, digitalocean, linode, hetzner, fly.`,
    );
  }

  const localScriptPath = path.join(repoDir, "deploy", scriptName);
  const scriptPath = fs.existsSync(localScriptPath)
    ? localScriptPath
    : path.join(resolvePackageRoot(), "deploy", scriptName);
  runPosixScriptCrossPlatform(scriptPath, extraArgs, { cwd: repoDir });
  return `Provisioned and deployed agent to ${normalized} via deploy/${scriptName}.`;
}

/**
 * Pure-Node cross-platform subscription authenticator for Windows PowerShell, macOS,
 * Linux, Codex Desktop App, and Claude Code Desktop App (zero `.sh` shell dependency
 * when uploading a Claude OAuth token or running Codex device-auth).
 */
export function connectCloudSubscriptionCrossPlatform(opts: {
  repoDir: string;
  cli?: string;
  oauthToken?: string;
  switchAccount?: boolean;
}): { connected: boolean; provider: string; target: string; secretName?: string; message: string } {
  const configPath = path.join(opts.repoDir, "agent.config.env");
  const cfg = fs.existsSync(configPath)
    ? parseEnvFileContent(fs.readFileSync(configPath, "utf8"))
    : {};
  const slug = (cfg.AGENT_SLUG ?? "my-agent").trim() || "my-agent";
  const provider = ((opts.cli ?? cfg.AGENT_CLI ?? "claude").trim().toLowerCase()) || "claude";
  const deployTarget = (cfg.DEPLOY_TARGET ?? "gcp").trim().toLowerCase();

  // If a token was explicitly provided (e.g. from Desktop App or CLI --token) on GCP, store directly via pure Node + gcloud stdin
  if (provider === "claude" && opts.oauthToken?.trim() && deployTarget === "gcp") {
    const projectId = configuredGcpProject(cfg.GCP_PROJECT_ID);
    if (!projectId) {
      throw new Error("GCP_PROJECT_ID must be set in agent.config.env before uploading subscription credentials.");
    }
    const secName = `${slug}-claude-oauth-token`;
    const runnerSa = `${slug}-runner@${projectId}.iam.gserviceaccount.com`;
    const descSpec = resolveCrossPlatformSpawnSpec("gcloud", [
      "secrets",
      "describe",
      secName,
      `--project=${projectId}`,
    ]);
    const existsRes = spawnSync(descSpec.command, descSpec.args, {
      stdio: "ignore",
      windowsVerbatimArguments: descSpec.windowsVerbatimArguments,
    });
    if (existsRes.status !== 0) {
      const createSpec = resolveCrossPlatformSpawnSpec("gcloud", [
        "secrets",
        "create",
        secName,
        `--project=${projectId}`,
        "--replication-policy=automatic",
      ]);
      spawnSync(createSpec.command, createSpec.args, {
        stdio: "ignore",
        windowsVerbatimArguments: createSpec.windowsVerbatimArguments,
      });
      const bindSpec = resolveCrossPlatformSpawnSpec("gcloud", [
        "secrets",
        "add-iam-policy-binding",
        secName,
        `--project=${projectId}`,
        `--member=serviceAccount:${runnerSa}`,
        "--role=roles/secretmanager.secretAccessor",
      ]);
      spawnSync(bindSpec.command, bindSpec.args, {
        stdio: "ignore",
        windowsVerbatimArguments: bindSpec.windowsVerbatimArguments,
      });
    }
    const addSpec = resolveCrossPlatformSpawnSpec("gcloud", [
      "secrets",
      "versions",
      "add",
      secName,
      `--project=${projectId}`,
      "--data-file=-",
    ]);
    const addRes = spawnSync(addSpec.command, addSpec.args, {
      input: opts.oauthToken.trim(),
      encoding: "utf8",
      stdio: ["pipe", "pipe", "pipe"],
      windowsVerbatimArguments: addSpec.windowsVerbatimArguments,
    });
    if (addRes.status !== 0) {
      throw new Error(
        `Failed uploading ${secName} to GCP Secret Manager: ${(addRes.stderr ?? "").trim()}`,
      );
    }
    return {
      connected: true,
      provider,
      target: `gcp:${projectId}`,
      secretName: secName,
      message: `Stored Claude subscription OAuth token in GCP Secret Manager (${secName}, mounted only into RAM tmpfs on ${slug}-runner).`,
    };
  }

  // Interactive browser sign-in delegates through our cross-platform Git Bash / POSIX runner
  const localScriptPath = path.join(opts.repoDir, "deploy", "connect-subscription.sh");
  const scriptPath = fs.existsSync(localScriptPath)
    ? localScriptPath
    : path.join(resolvePackageRoot(), "deploy", "connect-subscription.sh");
  const scriptArgs: string[] = ["--cli", provider];
  if (opts.switchAccount) scriptArgs.push("--switch");
  runPosixScriptCrossPlatform(scriptPath, scriptArgs, { cwd: opts.repoDir });
  return {
    connected: true,
    provider,
    target: deployTarget,
    message: `Connected ${provider} subscription on ${deployTarget}.`,
  };
}
