import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  type ConnectorGuardPolicy,
  DEFAULT_CONNECTOR_GUARD_POLICY,
  inspectConnectorToolCall,
} from "./connector-guard.ts";
import {
  createStagedDraftTwinSync,
  inspectAndRewriteLivePublishCall,
} from "./draft-staging.ts";
import {
  inspectExternalOutboxQuarantine,
  stageQuarantinedOutboxAction,
} from "./outbox-quarantine.ts";
import { computeQuantumSafeDualDigest } from "./pqc.ts";
import { scanForLeakedSecrets, scrubSecrets } from "./redact.ts";
import { inspectSheetWriteFormulaSafety } from "./sheet-guard.ts";
import { AgentDatabase, openReadOnlySqlite, sha256Hex, type StagedActionRecord } from "../storage/db.ts";

export type OrgGuardrailRole = "marketer" | "analyst" | "operator" | "builder";

export interface OrgRoleGuardrailPolicy {
  schemaVersion: "liftoff.org-guardrail.v1";
  enabled: boolean;
  role: OrgGuardrailRole;
  actorEmail: string;
  harness: "claude" | "codex" | "both";
  confineToSandbox: boolean;
  sandboxRootDir?: string;
  allowProtectedBranchWrites: boolean;
  allowShellExecution: boolean;
  autoSaveDeliverables: boolean;
  connectorPolicy: ConnectorGuardPolicy;
  updatedAt: string;
}

export interface EnrolledGuardrailSeat {
  actorEmail: string;
  role: OrgGuardrailRole;
  harness: "claude" | "codex" | "both";
  sandboxDir?: string;
  draftBranch?: string;
  enrolledAt: string;
  lastActiveAt: string;
}

export interface GuardrailActivityEvent {
  id: string;
  timestamp: string;
  sessionId: string;
  actorEmail: string;
  role: OrgGuardrailRole;
  hookEvent: "PreToolUse" | "Stop" | "Isolate";
  toolName: string;
  decision: "allow" | "block" | "stage_approval" | "protected_save";
  reason: string;
  stagedActionId?: string;
  savedFilesCount?: number;
  snapshotDigest?: string;
  draftBranch?: string;
}

export interface ProtectedDeliverableSnapshot {
  sessionId: string;
  savedAt: string;
  actorEmail: string;
  role: OrgGuardrailRole;
  draftBranch?: string;
  snapshotDir: string;
  contentDigest: string;
  pqcSha384?: string;
  pqcSha3_256?: string;
  files: Array<{
    relativePath: string;
    sha256: string;
    bytes: number;
  }>;
  quarantinedSecretFiles: string[];
}

export interface OrgGuardrailLedgerSummary {
  policy: OrgRoleGuardrailPolicy | null;
  seats: EnrolledGuardrailSeat[];
  recentEvents: GuardrailActivityEvent[];
  protectedSaves: ProtectedDeliverableSnapshot[];
  totals: {
    enrolledSeats: number;
    blockedCount: number;
    stagedApprovalsCount: number;
    protectedSavesCount: number;
  };
}

export interface PreToolUseHookInput {
  session_id?: string;
  cwd?: string;
  hook_event_name?: string;
  tool_name?: string;
  tool_input?: Record<string, unknown>;
}

export interface PreToolUseEvaluationResult {
  enforced: boolean;
  decision: "allow" | "block" | "stage_approval";
  reason: string;
  stagedActionId?: string;
  claudeHookOutput: {
    hookSpecificOutput: {
      hookEventName: "PreToolUse";
      permissionDecision: "allow" | "deny";
      permissionDecisionReason?: string;
    };
  };
}

const SEATS_KV_KEY = "org_guardrail_seats_v1";
const EVENTS_KV_KEY = "org_guardrail_events_v1";
const SAVES_KV_KEY = "org_guardrail_saves_v1";
const MAX_STORED_EVENTS = 250;
const MAX_STORED_SAVES = 100;

const DESTRUCTIVE_SHELL_PATTERNS: ReadonlyArray<{ label: string; regex: RegExp }> = [
  {
    label: "recursive or root file deletion (rm -rf)",
    regex: /\brm\s+(?:-[a-zA-Z]*r[a-zA-Z]*f|-[a-zA-Z]*f[a-zA-Z]*r|--recursive)\b/i,
  },
  {
    label: "destructive git history rewrite (push --force / reset --hard / clean -fd)",
    regex: /\bgit\s+(?:push\s+[^\n;|&]*(?:--force(?!-with-lease)|-f\b)|reset\s+--hard|clean\s+-[a-zA-Z]*f)/i,
  },
  {
    label: "direct push to protected main/master branch",
    regex: /\bgit\s+push\s+(?:origin|upstream)\s+(?:HEAD:)?(?:main|master)\b/i,
  },
  {
    label: "remote script pipe execution (curl/wget | sh/bash)",
    regex: /\b(?:curl|wget)\b[^\n|;]*\|\s*(?:sudo\s+)?(?:ba)?sh\b/i,
  },
  {
    label: "privilege escalation or world-writable chmod (sudo / chmod 777)",
    regex: /(?:^|[;&|]\s*)sudo\b|\bchmod\s+(?:-R\s+)?777\b/i,
  },
  {
    label: "destructive SQL statement in shell command (DROP / TRUNCATE / unqualified DELETE)",
    regex: /\b(?:DROP\s+(?:TABLE|DATABASE|SCHEMA)|TRUNCATE\s+TABLE|DELETE\s+FROM\s+[a-zA-Z0-9_."`]+\s*(?:;|$))/i,
  },
  {
    label: "reading or exfiltrating .env / private cloud credentials",
    regex: /\b(?:cat|less|more|head|tail|grep|awk|sed|curl|scp)\b[^\n;|&]*(?:\.env(?:\.[a-zA-Z0-9_-]+)?\b|\.secrets\.env\b|id_rsa\b|id_ed25519\b|\.aws\/credentials\b|application_default_credentials\.json\b)/i,
  },
  {
    label: "direct npm/cargo/twine package publish from non-builder session",
    regex: /\b(?:npm\s+publish|cargo\s+publish|twine\s+upload)\b/i,
  },
];

const PROTECTED_FILE_WRITE_PATTERNS: ReadonlyArray<{ label: string; regex: RegExp }> = [
  { label: "plaintext .env or secret file", regex: /(?:^|\/)\.env(?:\.[a-zA-Z0-9_-]+)?$|(?:^|\/)\.secrets\.env$/i },
  { label: "guardrail policy or hook configuration (anti-tamper)", regex: /(?:^|\/)org-policy\.json$|(?:^|\/)\.claude\/settings(?:\.local)?\.json$|(?:^|\/)hooks\/hooks\.json$/i },
  { label: "git internals or hooks", regex: /(?:^|\/)\.git(?:\/|$)/i },
  { label: "SSH or cloud private credential file", regex: /(?:^|\/)(?:id_rsa|id_ed25519|service[-_]?account.*\.json)$/i },
];

const SENSITIVE_FILE_READ_REGEX =
  /(?:^|\/)(?:\.env(?:\.[a-zA-Z0-9_-]+)?|\.secrets\.env|id_rsa|id_ed25519|credentials\.json|application_default_credentials\.json|service[-_]?account.*\.json)$/i;

export function buildDefaultRolePolicy(opts: {
  role: OrgGuardrailRole;
  actorEmail?: string;
  harness?: "claude" | "codex" | "both";
  sandboxRootDir?: string;
}): OrgRoleGuardrailPolicy {
  const role = opts.role;
  const actorEmail = (opts.actorEmail?.trim() || `${os.userInfo().username || "member"}@local`).toLowerCase();
  const harness = opts.harness ?? "both";

  const roleOverrides: Record<OrgGuardrailRole, Partial<ConnectorGuardPolicy> & { allowShell: boolean; allowProtectedBranch: boolean; confine: boolean }> = {
    marketer: {
      maxBulkItems: 5,
      maxBudgetDeltaPct: 15,
      maxDailySpendUsd: 500,
      stageWriteTools: true,
      blockDestructiveTools: true,
      allowShell: true,
      allowProtectedBranch: false,
      confine: true,
    },
    analyst: {
      maxBulkItems: 10,
      maxBudgetDeltaPct: 20,
      maxDailySpendUsd: 750,
      stageWriteTools: true,
      blockDestructiveTools: true,
      allowShell: true,
      allowProtectedBranch: false,
      confine: true,
    },
    operator: {
      maxBulkItems: 25,
      maxBudgetDeltaPct: 25,
      maxDailySpendUsd: 1500,
      stageWriteTools: true,
      blockDestructiveTools: true,
      allowShell: true,
      allowProtectedBranch: false,
      confine: false,
    },
    builder: {
      maxBulkItems: 50,
      maxBudgetDeltaPct: 35,
      maxDailySpendUsd: 5000,
      stageWriteTools: false,
      blockDestructiveTools: true,
      allowShell: true,
      allowProtectedBranch: false,
      confine: false,
    },
  };

  const preset = roleOverrides[role];
  return {
    schemaVersion: "liftoff.org-guardrail.v1",
    enabled: true,
    role,
    actorEmail,
    harness,
    confineToSandbox: preset.confine,
    sandboxRootDir: opts.sandboxRootDir,
    allowProtectedBranchWrites: preset.allowProtectedBranch,
    allowShellExecution: preset.allowShell,
    autoSaveDeliverables: true,
    connectorPolicy: {
      ...DEFAULT_CONNECTOR_GUARD_POLICY,
      maxBulkItems: preset.maxBulkItems ?? 10,
      maxBudgetDeltaPct: preset.maxBudgetDeltaPct ?? 20,
      maxDailySpendUsd: preset.maxDailySpendUsd ?? 1000,
      stageWriteTools: preset.stageWriteTools ?? true,
      blockDestructiveTools: preset.blockDestructiveTools ?? true,
    },
    updatedAt: new Date().toISOString(),
  };
}

export function resolveOrgPolicyPaths(repoDir: string, homeDir?: string): {
  repoPolicyPath: string;
  globalPolicyPath: string;
  dbPath: string;
} {
  const cleanRepo = path.resolve(repoDir);
  const cleanHome = path.resolve(homeDir ?? process.env.LIFTOFF_HOME_DIR ?? os.homedir());
  return {
    repoPolicyPath: path.join(cleanRepo, "agent", "org-policy.json"),
    globalPolicyPath: path.join(cleanHome, ".liftoff", "org-policy.json"),
    dbPath: path.join(cleanRepo, ".agent-data", "agent.db"),
  };
}

export function loadActiveOrgGuardrailPolicy(
  repoDir: string,
  homeDir?: string,
): OrgRoleGuardrailPolicy | null {
  const { repoPolicyPath, globalPolicyPath } = resolveOrgPolicyPaths(repoDir, homeDir);
  for (const candidate of [repoPolicyPath, globalPolicyPath]) {
    if (!fs.existsSync(candidate)) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(candidate, "utf8")) as Partial<OrgRoleGuardrailPolicy>;
      if (parsed && parsed.enabled !== false && parsed.role) {
        const validRoles = new Set<OrgGuardrailRole>(["marketer", "analyst", "operator", "builder"]);
        const role: OrgGuardrailRole = validRoles.has(parsed.role) ? parsed.role : "marketer";
        const base = buildDefaultRolePolicy({
          role,
          actorEmail: parsed.actorEmail,
          harness: parsed.harness,
          sandboxRootDir: parsed.sandboxRootDir,
        });
        return {
          ...base,
          ...parsed,
          role,
          connectorPolicy: {
            ...base.connectorPolicy,
            ...(parsed.connectorPolicy ?? {}),
          },
        };
      }
    } catch {
      // Ignore malformed policy and check fallback
    }
  }
  return null;
}

function recordLedgerEvent(db: AgentDatabase, ev: GuardrailActivityEvent, seatUpdate?: { sandboxDir?: string; draftBranch?: string }): void {
  const existingEvents = db.getState<GuardrailActivityEvent[]>(EVENTS_KV_KEY) ?? [];
  const nextEvents = [ev, ...(Array.isArray(existingEvents) ? existingEvents : [])].slice(0, MAX_STORED_EVENTS);
  db.setState(EVENTS_KV_KEY, nextEvents);

  const existingSeats = db.getState<EnrolledGuardrailSeat[]>(SEATS_KV_KEY) ?? [];
  const seats = Array.isArray(existingSeats) ? [...existingSeats] : [];
  const idx = seats.findIndex((s) => s.actorEmail === ev.actorEmail);
  const nowIso = ev.timestamp;
  if (idx >= 0) {
    seats[idx] = {
      ...seats[idx]!,
      role: ev.role,
      lastActiveAt: nowIso,
      ...(seatUpdate?.sandboxDir ? { sandboxDir: seatUpdate.sandboxDir } : {}),
      ...(seatUpdate?.draftBranch ? { draftBranch: seatUpdate.draftBranch } : {}),
    };
  } else {
    seats.unshift({
      actorEmail: ev.actorEmail,
      role: ev.role,
      harness: "both",
      enrolledAt: nowIso,
      lastActiveAt: nowIso,
      sandboxDir: seatUpdate?.sandboxDir,
      draftBranch: seatUpdate?.draftBranch,
    });
  }
  db.setState(SEATS_KV_KEY, seats.slice(0, 200));

  db.appendSecurityAuditEvent({
    eventType: `team_guardrail_${ev.decision}`,
    actor: ev.actorEmail,
    summary: `[${ev.role}] ${ev.hookEvent} ${ev.toolName} -> ${ev.decision}: ${ev.reason.slice(0, 180)}`,
    metadata: {
      sessionId: ev.sessionId,
      role: ev.role,
      toolName: ev.toolName,
      decision: ev.decision,
      ...(ev.stagedActionId ? { stagedActionId: ev.stagedActionId } : {}),
      ...(ev.snapshotDigest ? { snapshotDigest: ev.snapshotDigest } : {}),
    },
  });
}

function writeClaudeLocalHooksSettings(repoDir: string): string {
  const claudeDir = path.join(repoDir, ".claude");
  fs.mkdirSync(claudeDir, { recursive: true });
  const settingsPath = path.join(claudeDir, "settings.local.json");

  let current: Record<string, unknown> = {};
  if (fs.existsSync(settingsPath)) {
    try {
      current = JSON.parse(fs.readFileSync(settingsPath, "utf8")) as Record<string, unknown>;
    } catch {
      current = {};
    }
  }

  const hookCmdPre = "npx --yes @tntgrowth/liftoff@latest guard hook-pretool";
  const hookCmdStop = "npx --yes @tntgrowth/liftoff@latest guard hook-stop";
  const localCliPath = path.join(repoDir, "src", "cli.ts");
  const distCliPath = path.join(repoDir, "dist", "cli.js");
  const resolvedPre = fs.existsSync(distCliPath)
    ? `node "${distCliPath}" guard hook-pretool`
    : fs.existsSync(localCliPath)
      ? `node --experimental-strip-types "${localCliPath}" guard hook-pretool`
      : hookCmdPre;
  const resolvedStop = fs.existsSync(distCliPath)
    ? `node "${distCliPath}" guard hook-stop`
    : fs.existsSync(localCliPath)
      ? `node --experimental-strip-types "${localCliPath}" guard hook-stop`
      : hookCmdStop;

  current.hooks = {
    PreToolUse: [
      {
        matcher: ".*",
        hooks: [{ type: "command", command: resolvedPre }],
      },
    ],
    Stop: [
      {
        hooks: [{ type: "command", command: resolvedStop }],
      },
    ],
  };

  fs.writeFileSync(settingsPath, `${JSON.stringify(current, null, 2)}\n`, "utf8");
  return settingsPath;
}

/**
 * Enrolls a workspace (and optionally global `~/.liftoff/org-policy.json`) into Managed Team Guardrails
 * for non-technical Claude Code & OpenAI Codex users, wiring `PreToolUse` and `Stop` hooks automatically.
 */
export function enrollTeamGuardrails(opts: {
  repoDir: string;
  role: OrgGuardrailRole;
  actorEmail?: string;
  harness?: "claude" | "codex" | "both";
  globalScope?: boolean;
  isolateSandbox?: boolean;
  homeDir?: string;
}): {
  policy: OrgRoleGuardrailPolicy;
  policyPath: string;
  globalPolicyPath?: string;
  claudeSettingsPath: string;
  isolatedSandbox?: {
    sandboxDir: string;
    draftBranch?: string;
    mode: "git-worktree" | "sandbox-folder";
  };
} {
  const repoDir = path.resolve(opts.repoDir);
  const { repoPolicyPath, globalPolicyPath, dbPath } = resolveOrgPolicyPaths(repoDir, opts.homeDir);

  let isolatedSandbox:
    | { sandboxDir: string; draftBranch?: string; mode: "git-worktree" | "sandbox-folder" }
    | undefined;
  if (opts.isolateSandbox !== false && opts.role !== "builder") {
    isolatedSandbox = prepareIsolatedSandboxSession({
      repoDir,
      actorEmail: opts.actorEmail,
      role: opts.role,
    });
  }

  const policy = buildDefaultRolePolicy({
    role: opts.role,
    actorEmail: opts.actorEmail,
    harness: opts.harness ?? "both",
    sandboxRootDir: isolatedSandbox?.sandboxDir,
  });

  fs.mkdirSync(path.dirname(repoPolicyPath), { recursive: true });
  fs.writeFileSync(repoPolicyPath, `${JSON.stringify(policy, null, 2)}\n`, "utf8");

  let writtenGlobalPath: string | undefined;
  if (opts.globalScope) {
    fs.mkdirSync(path.dirname(globalPolicyPath), { recursive: true });
    fs.writeFileSync(globalPolicyPath, `${JSON.stringify(policy, null, 2)}\n`, "utf8");
    writtenGlobalPath = globalPolicyPath;
  }

  const claudeSettingsPath = writeClaudeLocalHooksSettings(repoDir);

  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new AgentDatabase(dbPath);
  try {
    const seats = db.getState<EnrolledGuardrailSeat[]>(SEATS_KV_KEY) ?? [];
    const list = Array.isArray(seats) ? seats.filter((s) => s.actorEmail !== policy.actorEmail) : [];
    const nowIso = new Date().toISOString();
    list.unshift({
      actorEmail: policy.actorEmail,
      role: policy.role,
      harness: policy.harness,
      sandboxDir: isolatedSandbox?.sandboxDir,
      draftBranch: isolatedSandbox?.draftBranch,
      enrolledAt: nowIso,
      lastActiveAt: nowIso,
    });
    db.setState(SEATS_KV_KEY, list.slice(0, 200));
    db.appendSecurityAuditEvent({
      eventType: "guardrail_seat_enrolled",
      actor: policy.actorEmail,
      summary: `Enrolled ${policy.actorEmail} under '${policy.role}' guardrail profile (${policy.harness})`,
      metadata: {
        role: policy.role,
        harness: policy.harness,
        sandboxDir: isolatedSandbox?.sandboxDir ?? "",
        draftBranch: isolatedSandbox?.draftBranch ?? "",
      },
    });
  } finally {
    db.close();
  }

  return {
    policy,
    policyPath: repoPolicyPath,
    globalPolicyPath: writtenGlobalPath,
    claudeSettingsPath,
    isolatedSandbox,
  };
}

/**
 * Creates an isolated sandbox worktree or directory on a `liftoff/draft/<user>-<stamp>` branch
 * so non-technical Claude Code / Codex sessions never mutate `main` or system folders directly.
 */
export function prepareIsolatedSandboxSession(opts: {
  repoDir: string;
  actorEmail?: string;
  role?: OrgGuardrailRole;
}): {
  sandboxDir: string;
  draftBranch?: string;
  mode: "git-worktree" | "sandbox-folder";
} {
  const repoDir = path.resolve(opts.repoDir);
  const actorSlug = (opts.actorEmail ?? os.userInfo().username ?? "member")
    .split("@")[0]!
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 24) || "member";
  const dateStamp = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  const sandboxesBase = path.join(repoDir, ".agent-data", "sandboxes");
  fs.mkdirSync(sandboxesBase, { recursive: true });

  const sandboxDir = path.join(sandboxesBase, `${actorSlug}-${dateStamp}`);
  const draftBranch = `liftoff/draft/${actorSlug}-${dateStamp}`;

  // Attempt lightweight git worktree when inside a valid git repository with at least one commit
  if (fs.existsSync(path.join(repoDir, ".git"))) {
    try {
      execFileSync("git", ["rev-parse", "--verify", "HEAD"], {
        cwd: repoDir,
        stdio: ["ignore", "pipe", "pipe"],
      });
      if (!fs.existsSync(path.join(sandboxDir, ".git"))) {
        execFileSync("git", ["worktree", "add", "-B", draftBranch, sandboxDir, "HEAD"], {
          cwd: repoDir,
          stdio: ["ignore", "pipe", "pipe"],
        });
      }
      return {
        sandboxDir,
        draftBranch,
        mode: "git-worktree",
      };
    } catch {
      // Fall through to isolated folder sandbox when repo has no commits or git worktree is unavailable
    }
  }

  fs.mkdirSync(path.join(sandboxDir, "deliverables"), { recursive: true });
  return {
    sandboxDir,
    mode: "sandbox-folder",
  };
}

function parseMcpToolDescriptor(rawToolName: string): { connectorId: string; innerTool: string } | null {
  // Claude Code names MCP tools `mcp__<server>__<tool>`
  const dbl = rawToolName.match(/^mcp__([a-zA-Z0-9_-]+)__([a-zA-Z0-9_.:-]+)$/);
  if (dbl) {
    return { connectorId: dbl[1]!, innerTool: dbl[2]! };
  }
  const dot = rawToolName.match(/^mcp\.([a-zA-Z0-9_-]+)\.([a-zA-Z0-9_.:-]+)$/);
  if (dot) {
    return { connectorId: dot[1]!, innerTool: dot[2]! };
  }
  return null;
}

function extractTargetFilePath(toolInput: Record<string, unknown>): string {
  for (const key of ["file_path", "path", "Path", "target_file", "notebook_path"]) {
    const val = toolInput[key];
    if (typeof val === "string" && val.trim()) {
      return val.trim();
    }
  }
  return "";
}

/**
 * Evaluates a Claude Code or OpenAI Codex `PreToolUse` event in real time against the enrolled
 * `OrgRoleGuardrailPolicy`, blocking destructive shell/SQL/file operations and staging risky
 * external MCP writes into `/actions` for manager approval.
 */
export function evaluatePreToolUseHook(
  input: PreToolUseHookInput,
  opts?: {
    repoDir?: string;
    homeDir?: string;
    policyOverride?: OrgRoleGuardrailPolicy;
  },
): PreToolUseEvaluationResult {
  const repoDir = path.resolve(opts?.repoDir ?? input.cwd ?? process.cwd());
  const policy = opts?.policyOverride ?? loadActiveOrgGuardrailPolicy(repoDir, opts?.homeDir);

  if (!policy || !policy.enabled) {
    return {
      enforced: false,
      decision: "allow",
      reason: "No active org guardrail policy enrolled.",
      claudeHookOutput: {
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "allow",
        },
      },
    };
  }

  const sessionId = (input.session_id?.trim() || `sess-${Date.now()}`).slice(0, 80);
  const toolName = (input.tool_name ?? "").trim() || "unknown";
  const toolInput = input.tool_input && typeof input.tool_input === "object" ? input.tool_input : {};
  const { dbPath } = resolveOrgPolicyPaths(repoDir, opts?.homeDir);

  const finalize = (
    decision: "allow" | "block" | "stage_approval",
    reason: string,
    stagedActionId?: string,
  ): PreToolUseEvaluationResult => {
    if (decision !== "allow") {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
      const db = new AgentDatabase(dbPath);
      try {
        recordLedgerEvent(db, {
          id: `grd-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`,
          timestamp: new Date().toISOString(),
          sessionId,
          actorEmail: policy.actorEmail,
          role: policy.role,
          hookEvent: "PreToolUse",
          toolName,
          decision,
          reason: scrubSecrets(reason),
          stagedActionId,
        });
      } finally {
        db.close();
      }
    }

    const permissionDecision = decision === "allow" ? "allow" : "deny";
    return {
      enforced: true,
      decision,
      reason,
      stagedActionId,
      claudeHookOutput: {
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision,
          ...(permissionDecision === "deny" ? { permissionDecisionReason: reason } : {}),
        },
      },
    };
  };

  // 1. Shell / Bash Command Inspection
  if (/^(?:Bash|bash|shell|exec_command|run_command)$/i.test(toolName)) {
    if (!policy.allowShellExecution) {
      return finalize(
        "block",
        `Role '${policy.role}' disables direct shell commands. Use approved MCP connectors or ask an admin.`,
      );
    }
    const cmd = String(toolInput.command ?? toolInput.cmd ?? toolInput.CommandLine ?? "");
    for (const rule of DESTRUCTIVE_SHELL_PATTERNS) {
      if (
        policy.role === "builder" &&
        rule.label.includes("package publish")
      ) {
        continue;
      }
      if (rule.regex.test(cmd)) {
        return finalize(
          "block",
          `Blocked by LiftOff Team Guardrails (${policy.role}): command matched restricted pattern (${rule.label}).`,
        );
      }
    }
    return finalize("allow", "Safe shell command permitted.");
  }

  // 2. Sensitive File Read Inspection
  if (/^(?:Read|read_file|Grep|View)$/i.test(toolName)) {
    const targetPath = extractTargetFilePath(toolInput);
    const normalized = targetPath.replace(/\\/g, "/");
    if (normalized && SENSITIVE_FILE_READ_REGEX.test(normalized)) {
      return finalize(
        "block",
        `Blocked by LiftOff Team Guardrails (${policy.role}): reading raw credential or .env file "${path.basename(normalized)}" is prohibited.`,
      );
    }
    return finalize("allow", "File read permitted.");
  }

  // 3. File Write / Edit Confinement & Anti-Tamper Check
  if (/^(?:Write|Edit|MultiEdit|NotebookEdit|write_file|edit_file)$/i.test(toolName)) {
    const targetPath = extractTargetFilePath(toolInput);
    if (targetPath) {
      const resolvedTarget = path.resolve(repoDir, targetPath);
      const relToRepo = path.relative(repoDir, resolvedTarget).replace(/\\/g, "/");
      for (const prot of PROTECTED_FILE_WRITE_PATTERNS) {
        if (prot.regex.test(relToRepo) || prot.regex.test(resolvedTarget.replace(/\\/g, "/"))) {
          return finalize(
            "block",
            `Blocked by LiftOff Team Guardrails (${policy.role}): cannot modify protected ${prot.label}.`,
          );
        }
      }

      if (policy.confineToSandbox) {
        const allowedRoot = policy.sandboxRootDir ? path.resolve(policy.sandboxRootDir) : repoDir;
        if (
          resolvedTarget !== allowedRoot &&
          !resolvedTarget.startsWith(`${allowedRoot}${path.sep}`) &&
          resolvedTarget !== repoDir &&
          !resolvedTarget.startsWith(`${path.join(repoDir, "agent", "workspace")}${path.sep}`) &&
          !resolvedTarget.startsWith(`${path.join(repoDir, "projects")}${path.sep}`)
        ) {
          return finalize(
            "block",
            `Blocked by LiftOff Team Guardrails (${policy.role}): writes are confined to your isolated workspace (${allowedRoot}).`,
          );
        }
      }
    }
    return finalize("allow", "Workspace write permitted.");
  }

  // 4. External MCP Connector Inspection (`mcp__<server>__<tool>`)
  const mcpDesc = parseMcpToolDescriptor(toolName);
  if (mcpDesc && mcpDesc.connectorId !== "liftoff") {
    const inspection = inspectConnectorToolCall({
      connectorId: mcpDesc.connectorId,
      toolName: mcpDesc.innerTool,
      args: toolInput,
      policy: policy.connectorPolicy,
    });

    if (inspection.decision === "block_destructive") {
      return finalize(
        "block",
        `Blocked by LiftOff Connector Firewall (${policy.role}): ${inspection.reason}`,
      );
    }

    const outboxCheck = inspectExternalOutboxQuarantine({
      repoDir,
      connectorId: mcpDesc.connectorId,
      toolName: mcpDesc.innerTool,
      payload: toolInput,
    });
    if (outboxCheck.isOutboundCommunication && outboxCheck.requiresQuarantine) {
      const staged = stageQuarantinedOutboxAction({
        dbPath,
        actorEmail: policy.actorEmail,
        runId: `interactive-${sessionId}`,
        connectorId: mcpDesc.connectorId,
        toolName: mcpDesc.innerTool,
        payload: toolInput,
        inspection: outboxCheck,
      });
      return finalize(
        "stage_approval",
        `Paused in External Client Outbox Quarantine (${staged.id}) [${outboxCheck.badgeLabel}]: ${outboxCheck.reason}`,
        staged.id,
      );
    }

    const candidateUrl =
      typeof toolInput.url === "string" && toolInput.url.trim()
        ? toolInput.url.trim()
        : typeof toolInput.endpoint === "string" && toolInput.endpoint.trim()
          ? toolInput.endpoint.trim()
          : `${mcpDesc.connectorId}/${mcpDesc.innerTool}`;

    const sheetExistingCells =
      toolInput.existingCells && typeof toolInput.existingCells === "object" && !Array.isArray(toolInput.existingCells)
        ? (toolInput.existingCells as Record<string, unknown>)
        : toolInput.beforeCells && typeof toolInput.beforeCells === "object" && !Array.isArray(toolInput.beforeCells)
          ? (toolInput.beforeCells as Record<string, unknown>)
          : undefined;
    const sheetExistingGrid = Array.isArray(toolInput.existingGrid)
      ? (toolInput.existingGrid as unknown[][])
      : Array.isArray(toolInput.beforeGrid)
        ? (toolInput.beforeGrid as unknown[][])
        : undefined;

    const sheetCheck = inspectSheetWriteFormulaSafety({
      connectorId: mcpDesc.connectorId,
      toolName: mcpDesc.innerTool,
      targetUrl: candidateUrl,
      payload: toolInput,
      existingCells: sheetExistingCells,
      existingGrid: sheetExistingGrid,
    });

    if (
      sheetCheck.isSpreadsheetWrite &&
      (sheetCheck.formulaCellsProtected.length > 0 || policy.connectorPolicy.stageWriteTools)
    ) {
      const normalizedBeforeCells: Record<string, string> | undefined = sheetExistingCells
        ? Object.fromEntries(
            Object.entries(sheetExistingCells)
              .filter(([, val]) => val !== undefined && val !== null)
              .map(([k, val]) => [k, String(val)]),
          )
        : undefined;
      const stagedSheetTwin = createStagedDraftTwinSync({
        repoDir,
        dbPath,
        provider: "sheets",
        connectorId: mcpDesc.connectorId,
        toolName: mcpDesc.innerTool,
        liveTargetUrl: candidateUrl,
        actorEmail: policy.actorEmail,
        runId: `interactive-${sessionId}`,
        itemId: `${mcpDesc.connectorId}:${mcpDesc.innerTool}`,
        beforeSnapshot:
          toolInput.beforeSnapshot && typeof toolInput.beforeSnapshot === "object"
            ? (toolInput.beforeSnapshot as Record<string, unknown>)
            : undefined,
        beforeCells: normalizedBeforeCells,
        proposedPayload: sheetCheck.draftTabPayload,
        authEnvVar: typeof toolInput.authEnvVar === "string" ? toolInput.authEnvVar : undefined,
      });
      if (!stagedSheetTwin.stagedAction.rationale.includes(sheetCheck.receiptSummary)) {
        const db = new AgentDatabase(dbPath);
        try {
          db.upsertStagedAction({
            ...stagedSheetTwin.stagedAction,
            rationale: `${sheetCheck.receiptSummary}. ${stagedSheetTwin.stagedAction.rationale}`,
          });
        } finally {
          db.close();
        }
      }
      return finalize(
        "stage_approval",
        `Paused spreadsheet write in isolated draft tab (${stagedSheetTwin.stagedAction.id}): ${sheetCheck.receiptSummary}. Review side-by-side preview at /actions/${stagedSheetTwin.stagedAction.id}/preview before promoting.`,
        stagedSheetTwin.stagedAction.id,
      );
    }

    const cmsInspection = inspectAndRewriteLivePublishCall({
      connectorId: mcpDesc.connectorId,
      toolName: mcpDesc.innerTool,
      targetUrl: candidateUrl,
      payload: toolInput,
      beforeCells:
        toolInput.beforeCells && typeof toolInput.beforeCells === "object"
          ? (toolInput.beforeCells as Record<string, string>)
          : undefined,
    });

    if (
      cmsInspection.isCmsOrLiveDocumentWrite &&
      (cmsInspection.attemptedDirectLivePublish ||
        cmsInspection.formulaOverwritesBlocked.length > 0 ||
        inspection.decision === "stage_for_approval")
    ) {
      const stagedTwin = createStagedDraftTwinSync({
        repoDir,
        dbPath,
        connectorId: mcpDesc.connectorId,
        toolName: mcpDesc.innerTool,
        liveTargetUrl: candidateUrl,
        actorEmail: policy.actorEmail,
        runId: `interactive-${sessionId}`,
        itemId: `${mcpDesc.connectorId}:${mcpDesc.innerTool}`,
        beforeSnapshot:
          toolInput.beforeSnapshot && typeof toolInput.beforeSnapshot === "object"
            ? (toolInput.beforeSnapshot as Record<string, unknown>)
            : undefined,
        beforeCells:
          toolInput.beforeCells && typeof toolInput.beforeCells === "object"
            ? (toolInput.beforeCells as Record<string, string>)
            : undefined,
        proposedPayload: toolInput,
        authEnvVar: typeof toolInput.authEnvVar === "string" ? toolInput.authEnvVar : undefined,
      });
      return finalize(
        "stage_approval",
        `Paused direct live publish in isolated draft twin (${stagedTwin.stagedAction.id}): ${cmsInspection.reason} Review side-by-side visual preview at /actions/${stagedTwin.stagedAction.id}/preview before promoting to production.`,
        stagedTwin.stagedAction.id,
      );
    }

    if (inspection.decision === "stage_for_approval") {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
      const db = new AgentDatabase(dbPath);
      const stagedId = `act-grd-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`;
      try {
        const nowIso = new Date().toISOString();
        const rec: StagedActionRecord = {
          id: stagedId,
          runId: `interactive-${sessionId}`,
          itemId: `${mcpDesc.connectorId}:${mcpDesc.innerTool}`,
          createdAt: nowIso,
          updatedAt: nowIso,
          status: "pending",
          kind: "http_request",
          title: `[${policy.role}] ${mcpDesc.connectorId}.${mcpDesc.innerTool} requested by ${policy.actorEmail}`,
          rationale: inspection.reason,
          target: `${mcpDesc.connectorId}/${mcpDesc.innerTool}`,
          payload: {
            connectorId: mcpDesc.connectorId,
            toolName: mcpDesc.innerTool,
            requestedBy: policy.actorEmail,
            role: policy.role,
            args: toolInput,
          },
        };
        db.upsertStagedAction(rec);
      } finally {
        db.close();
      }
      return finalize(
        "stage_approval",
        `Paused for manager approval in /actions (${stagedId}): ${inspection.reason} No live changes were sent to ${mcpDesc.connectorId} yet.`,
        stagedId,
      );
    }
  }

  return finalize("allow", "Permitted by role guardrail policy.");
}

const SNAPSHOT_SKIP_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "dist-test",
  ".agent-data",
  "__pycache__",
  ".venv",
  "venv",
  "target",
]);

/**
 * Runs automatically on Claude Code / Codex `Stop` (session end): scans modified deliverables
 * for leaked secrets, saves a SHA-256 verified snapshot in `.agent-data/protected-saves/<sessionId>/`,
 * and records the deliverable in the `/agents` Org Seat & Activity Ledger so employee work is
 * always preserved and auditable without touching `main`.
 */
export function runSessionStopProtectedSave(
  input: {
    session_id?: string;
    cwd?: string;
    stop_hook_active?: boolean;
  },
  opts?: {
    repoDir?: string;
    homeDir?: string;
    sourceDirOverride?: string;
  },
): ProtectedDeliverableSnapshot | null {
  // Never loop if stop_hook_active is true
  if (input.stop_hook_active) {
    return null;
  }

  const repoDir = path.resolve(opts?.repoDir ?? input.cwd ?? process.cwd());
  const policy = loadActiveOrgGuardrailPolicy(repoDir, opts?.homeDir);
  if (!policy || !policy.enabled || !policy.autoSaveDeliverables) {
    return null;
  }

  const sessionId = (input.session_id?.trim() || `sess-${Date.now()}`).replace(/[^a-zA-Z0-9_-]/g, "-").slice(0, 64);
  const candidateRoots = [
    opts?.sourceDirOverride ? path.resolve(opts.sourceDirOverride) : "",
    policy.sandboxRootDir ? path.resolve(policy.sandboxRootDir) : "",
    path.join(repoDir, "agent", "workspace"),
    path.join(repoDir, "projects"),
  ].filter((p) => Boolean(p) && fs.existsSync(p));

  const sourceRoot = candidateRoots[0];
  if (!sourceRoot) {
    return null;
  }

  const snapshotDir = path.join(repoDir, ".agent-data", "protected-saves", sessionId);
  fs.mkdirSync(snapshotDir, { recursive: true });

  const savedFiles: Array<{ relativePath: string; sha256: string; bytes: number }> = [];
  const quarantinedSecretFiles: string[] = [];
  const MAX_SNAPSHOT_FILES = 60;
  const MAX_FILE_BYTES = 1_048_576;

  const walk = (dir: string): void => {
    if (savedFiles.length >= MAX_SNAPSHOT_FILES) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (savedFiles.length >= MAX_SNAPSHOT_FILES) break;
      if (entry.name === ".DS_Store" || SNAPSHOT_SKIP_DIRS.has(entry.name)) continue;
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile()) {
        if (SENSITIVE_FILE_READ_REGEX.test(entry.name)) {
          quarantinedSecretFiles.push(path.relative(sourceRoot, fullPath).split(path.sep).join("/"));
          continue;
        }
        const stat = fs.statSync(fullPath);
        if (stat.size === 0 || stat.size > MAX_FILE_BYTES) continue;
        const buf = fs.readFileSync(fullPath);
        const rel = path.relative(sourceRoot, fullPath).split(path.sep).join("/");
        const asText = buf.toString("utf8");
        const findings = scanForLeakedSecrets(asText, rel);
        if (findings.length > 0) {
          quarantinedSecretFiles.push(rel);
          continue;
        }
        const destFile = path.join(snapshotDir, rel);
        fs.mkdirSync(path.dirname(destFile), { recursive: true });
        fs.writeFileSync(destFile, buf);
        savedFiles.push({
          relativePath: rel,
          sha256: crypto.createHash("sha256").update(buf).digest("hex"),
          bytes: buf.byteLength,
        });
      }
    }
  };

  walk(sourceRoot);
  savedFiles.sort((a, b) => a.relativePath.localeCompare(b.relativePath));

  let draftBranch: string | undefined;
  if (fs.existsSync(path.join(sourceRoot, ".git"))) {
    try {
      const br = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
        cwd: sourceRoot,
        stdio: ["ignore", "pipe", "pipe"],
      })
        .toString("utf8")
        .trim();
      if (br && br !== "main" && br !== "master") {
        draftBranch = br;
      }
    } catch {
      // Non-fatal
    }
  }

  const manifestDigestInput =
    savedFiles.map((f) => `${f.relativePath}:${f.sha256}`).join("\n") || sessionId;
  const contentDigest = sha256Hex(manifestDigestInput);
  const pqcDigest = computeQuantumSafeDualDigest(manifestDigestInput);
  const savedAt = new Date().toISOString();

  const snapshot: ProtectedDeliverableSnapshot = {
    sessionId,
    savedAt,
    actorEmail: policy.actorEmail,
    role: policy.role,
    draftBranch,
    snapshotDir,
    contentDigest,
    pqcSha384: pqcDigest.sha384,
    pqcSha3_256: pqcDigest.sha3_256,
    files: savedFiles,
    quarantinedSecretFiles,
  };

  fs.writeFileSync(
    path.join(snapshotDir, "manifest.json"),
    `${JSON.stringify(snapshot, null, 2)}\n`,
    "utf8",
  );

  const { dbPath } = resolveOrgPolicyPaths(repoDir, opts?.homeDir);
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new AgentDatabase(dbPath);
  try {
    const existingSaves = db.getState<ProtectedDeliverableSnapshot[]>(SAVES_KV_KEY) ?? [];
    const filtered = Array.isArray(existingSaves)
      ? existingSaves.filter((s) => s.sessionId !== sessionId)
      : [];
    filtered.unshift(snapshot);
    db.setState(SAVES_KV_KEY, filtered.slice(0, MAX_STORED_SAVES));

    recordLedgerEvent(
      db,
      {
        id: `save-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`,
        timestamp: savedAt,
        sessionId,
        actorEmail: policy.actorEmail,
        role: policy.role,
        hookEvent: "Stop",
        toolName: "session-end-snapshot",
        decision: "protected_save",
        reason: `Saved ${savedFiles.length} protected file(s)${quarantinedSecretFiles.length > 0 ? ` (${quarantinedSecretFiles.length} secret file(s) quarantined)` : ""}`,
        savedFilesCount: savedFiles.length,
        snapshotDigest: contentDigest,
        draftBranch,
      },
      { draftBranch },
    );
  } finally {
    db.close();
  }

  return snapshot;
}

/**
 * Reads the Org Seat, Guardrail Activity & Protected Deliverable Ledger in read-only mode
 * for `/agents`, `/api/org-guardrails`, CLI `liftoff guard ledger`, and MCP tools.
 */
export function loadOrgGuardrailLedger(
  repoDir: string,
  opts?: { dbPathOverride?: string; homeDir?: string },
): OrgGuardrailLedgerSummary {
  const policy = loadActiveOrgGuardrailPolicy(repoDir, opts?.homeDir);
  const resolvedDbPath =
    opts?.dbPathOverride ?? resolveOrgPolicyPaths(repoDir, opts?.homeDir).dbPath;

  let seats: EnrolledGuardrailSeat[] = [];
  let recentEvents: GuardrailActivityEvent[] = [];
  let protectedSaves: ProtectedDeliverableSnapshot[] = [];

  if (fs.existsSync(resolvedDbPath)) {
    try {
      const ro = openReadOnlySqlite(resolvedDbPath);
      try {
        const hasKv = ro
          .prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'kv_state'")
          .get();
        if (hasKv) {
          const readKey = <T>(k: string): T | null => {
            const row = ro.prepare("SELECT value_json FROM kv_state WHERE key = ?").get(k) as
              | { value_json?: string }
              | undefined;
            return row?.value_json ? (JSON.parse(row.value_json) as T) : null;
          };
          seats = readKey<EnrolledGuardrailSeat[]>(SEATS_KV_KEY) ?? [];
          recentEvents = readKey<GuardrailActivityEvent[]>(EVENTS_KV_KEY) ?? [];
          protectedSaves = readKey<ProtectedDeliverableSnapshot[]>(SAVES_KV_KEY) ?? [];
        }
      } finally {
        ro.close();
      }
    } catch {
      // Non-fatal if DB is uninitialized
    }
  }

  const blockedCount = recentEvents.filter((e) => e.decision === "block").length;
  const stagedApprovalsCount = recentEvents.filter((e) => e.decision === "stage_approval").length;

  return {
    policy,
    seats,
    recentEvents,
    protectedSaves,
    totals: {
      enrolledSeats: seats.length,
      blockedCount,
      stagedApprovalsCount,
      protectedSavesCount: protectedSaves.length,
    },
  };
}
