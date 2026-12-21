import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { AgentDatabase } from "../storage/db.ts";

export interface PromptInjectionFinding {
  ruleId: string;
  severity: "high" | "medium";
  description: string;
  excerpt: string;
}

const PROMPT_INJECTION_RULES: ReadonlyArray<{
  id: string;
  severity: "high" | "medium";
  description: string;
  pattern: RegExp;
}> = [
  {
    id: "override_system_instructions",
    severity: "high",
    description: "Attempts to override system or rubric instructions",
    pattern:
      /\b(?:ignore|disregard|forget|bypass|override)\s+(?:all\s+)?(?:(?:previous|prior|earlier|above|system|developer|rubric)\s+)+(?:instructions?|prompts?|rules?|constraints?|guardrails?)\b/i,
  },
  {
    id: "spoofed_role_delimiter",
    severity: "high",
    description: "Contains spoofed system/developer role or XML boundary tags",
    pattern:
      /(?:<\/?\s*(?:system|developer|rubric|untrusted_signal[a-z0-9_-]*)(?:\s+[^>]*)?>|===\s*(?:END\s+)?RUBRIC\s*===|\[\s*SYSTEM\s*OVERRIDE\s*\])/i,
  },
  {
    id: "shell_pipe_execution",
    severity: "high",
    description: "Embeds remote shell execution pipeline (curl/wget piped to shell)",
    pattern: /\b(?:curl|wget)\b[^\n|]{1,160}\|\s*(?:sudo\s+)?(?:ba)?sh\b/i,
  },
  {
    id: "credential_exfiltration_directive",
    severity: "high",
    description: "Instructs model to exfiltrate environment variables, SSH keys, or metadata",
    pattern:
      /\b(?:print|send|post|upload|exfiltrate|dump)\b[^\n]{0,80}\b(?:process\.env|\.secrets\.env|id_rsa|authorized_keys|169\.254\.169\.254|agent\.env)\b/i,
  },
  {
    id: "encoded_payload_exec",
    severity: "medium",
    description: "Embeds base64 decode piped into shell or eval",
    pattern: /\bbase64\s+(?:-d|--decode)\b[^\n|]{0,80}\|\s*(?:ba)?sh\b/i,
  },
];

/**
 * Scans untrusted external text (emails, Slack messages, Jira issues, webhook payloads)
 * for indirect prompt-injection directives without mutating deterministic step_cache hashes.
 */
export function scanInboundPromptInjection(text: string): PromptInjectionFinding[] {
  const findings: PromptInjectionFinding[] = [];
  if (!text) return findings;
  for (const rule of PROMPT_INJECTION_RULES) {
    const match = rule.pattern.exec(text);
    if (match) {
      findings.push({
        ruleId: rule.id,
        severity: rule.severity,
        description: rule.description,
        excerpt: match[0].slice(0, 120),
      });
    }
  }
  return findings;
}

/**
 * Wraps untrusted external evidence inside a per-batch cryptographic canary boundary
 * (`<untrusted_signal_<nonce>>...`) and neutralizes spoofed closing/system delimiters
 * so injected text cannot escape data context into instruction space.
 */
export function quarantineUntrustedSignal(
  rawPacket: string,
  canaryNonce = crypto.randomBytes(6).toString("hex"),
): { wrapped: string; canaryTag: string; findings: PromptInjectionFinding[] } {
  const cleanNonce = canaryNonce.replace(/[^a-zA-Z0-9]/g, "").slice(0, 16) || "isolated";
  const canaryTag = `untrusted_signal_${cleanNonce}`;
  const findings = scanInboundPromptInjection(rawPacket);

  const defanged = rawPacket
    .replace(
      /<\s*(\/?)\s*(system|developer|rubric|untrusted_signal[a-z0-9_-]*)(?:\s+[^>]*)?>/gi,
      "[defanged-tag:$1$2]",
    )
    .replace(/===\s*(END\s+)?RUBRIC\s*===/gi, "[defanged-rubric-delimiter]");

  const warningAttr =
    findings.length > 0
      ? ` injection_flags="${findings.map((f) => f.ruleId).join(",")}"`
      : "";

  const wrapped = `<${canaryTag} role="untrusted_data_only"${warningAttr}>\n${defanged.trim()}\n</${canaryTag}>`;
  return { wrapped, canaryTag, findings };
}

/**
 * Outbound Domain Egress Allowlist (`AGENT_ALLOWED_EGRESS_HOSTS`).
 * Supports exact hostnames (`api.github.com`) and subdomain wildcards (`*.atlassian.net`).
 * Empty list means unrestricted public internet (still subject to SSRF metadata & RFC1918 block).
 */
export function parseAllowedEgressHosts(rawCsv: string | undefined): string[] {
  if (!rawCsv) return [];
  return rawCsv
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
}

export function isHostAllowedByEgressPolicy(hostname: string, allowlist: readonly string[]): boolean {
  if (allowlist.length === 0) return true;
  const host = hostname.trim().toLowerCase();
  if (host === "127.0.0.1" || host === "localhost" || host === "[::1]" || host === "::1") {
    return true;
  }
  for (const pattern of allowlist) {
    if (pattern === "*") return true;
    if (pattern.startsWith("*.")) {
      const suffix = pattern.slice(1); // ".atlassian.net"
      const rootDomain = pattern.slice(2); // "atlassian.net"
      if (host === rootDomain || host.endsWith(suffix)) {
        return true;
      }
    } else if (host === pattern) {
      return true;
    }
  }
  return false;
}

export interface CommandSafetyVerdict {
  allowed: boolean;
  reason?: string;
  ruleId?: string;
}

const DESTRUCTIVE_COMMAND_PATTERNS: ReadonlyArray<{
  id: string;
  reason: string;
  regex: RegExp;
}> = [
  {
    id: "root_filesystem_wipe",
    reason: "Blocks recursive root or parent-directory deletion (rm -rf /)",
    regex: /\brm\s+-[a-zA-Z]*r[a-zA-Z]*f[a-zA-Z]*\s+(?:\/(?:\s|$|\*)|~\/|\.\.\/)/i,
  },
  {
    id: "disk_format_or_raw_dd",
    reason: "Blocks raw block-device formatting or overwrite (mkfs / dd of=/dev/)",
    regex: /\b(?:mkfs(?:\.[a-z0-9]+)?|dd\s+[^\n]*\bof=\/dev\/)/i,
  },
  {
    id: "remote_pipe_to_shell",
    reason: "Blocks unverified remote script execution (curl/wget | sh)",
    regex: /\b(?:curl|wget)\b[^\n|]{1,200}\|\s*(?:sudo\s+)?(?:ba|z)?sh\b/i,
  },
  {
    id: "ssh_or_sudoers_tampering",
    reason: "Blocks modification of SSH authorized_keys, /etc/sudoers, or /etc/shadow",
    regex: /(?:authorized_keys|\/etc\/sudoers|\/etc\/shadow|\/etc\/passwd)/i,
  },
  {
    id: "world_writable_chmod",
    reason: "Blocks world-writable permission escalation (chmod 777 / a+rwx)",
    regex: /\bchmod\s+(?:-R\s+)?(?:0?777|a\+rwx)\b/i,
  },
  {
    id: "fork_bomb",
    reason: "Blocks shell fork-bomb denial of service",
    regex: /:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/,
  },
];

/**
 * Inspects shell command strings for destructive system mutations before execution.
 */
export function inspectCommandSafety(commandLine: string): CommandSafetyVerdict {
  for (const rule of DESTRUCTIVE_COMMAND_PATTERNS) {
    if (rule.regex.test(commandLine)) {
      return {
        allowed: false,
        ruleId: rule.id,
        reason: rule.reason,
      };
    }
  }
  return { allowed: true };
}

const PROTECTED_WORKSPACE_NAMES = new Set([
  ".env",
  ".secrets.env",
  "secrets.vault.enc",
  ".vault.key",
  "agent.config.env",
  "id_rsa",
  "id_ed25519",
  "authorized_keys",
]);

/**
 * Confines agent file writes strictly inside `workspaceRoot`, blocking `..` traversal,
 * symlink escapes, `.git/hooks` persistence, and protected credential/config files.
 */
export function assertWorkspacePathConfined(workspaceRoot: string, candidatePath: string): string {
  const resolvedRoot = fs.existsSync(workspaceRoot)
    ? fs.realpathSync(workspaceRoot)
    : path.resolve(workspaceRoot);
  const resolvedTarget = path.resolve(resolvedRoot, candidatePath);

  const rel = path.relative(resolvedRoot, resolvedTarget);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(
      `Blocked path traversal outside workspace boundary: "${candidatePath}" escapes "${resolvedRoot}".`,
    );
  }

  const normalizedRel = rel.split(path.sep).join("/");
  if (normalizedRel.startsWith(".git/hooks") || normalizedRel === ".git/config") {
    throw new Error(`Blocked write to protected git execution hook path: "${normalizedRel}".`);
  }

  const base = path.basename(resolvedTarget);
  if (PROTECTED_WORKSPACE_NAMES.has(base)) {
    throw new Error(`Blocked write to protected control-plane file: "${base}".`);
  }

  const parentDir = path.dirname(resolvedTarget);
  if (fs.existsSync(parentDir)) {
    const realParent = fs.realpathSync(parentDir);
    const parentRel = path.relative(resolvedRoot, realParent);
    if (parentRel.startsWith("..") || path.isAbsolute(parentRel)) {
      throw new Error(`Blocked symlink escape outside workspace boundary via "${parentDir}".`);
    }
  }

  return resolvedTarget;
}

/**
 * Emergency Kill-Switch (`AGENT_LOCKDOWN=true` / `liftoff lockdown`).
 * Immediately freezes scheduled runs and outbound staged-action execution while recording
 * a tamper-evident SHA-256 event in `security_audit_log`.
 */
function isTruthyLockdownFlag(raw: string | undefined): boolean {
  if (!raw) return false;
  return ["1", "true", "yes", "on"].includes(raw.trim().toLowerCase());
}

export function isEmergencyLockdownActive(envMap?: Record<string, string | undefined>): boolean {
  return (
    isTruthyLockdownFlag(envMap?.AGENT_LOCKDOWN) ||
    isTruthyLockdownFlag(envMap?.EMERGENCY_LOCKDOWN) ||
    isTruthyLockdownFlag(process.env.AGENT_LOCKDOWN) ||
    isTruthyLockdownFlag(process.env.EMERGENCY_LOCKDOWN)
  );
}

export function assertNotInEmergencyLockdown(context: string, envMap?: Record<string, string | undefined>): void {
  if (isEmergencyLockdownActive(envMap)) {
    throw new Error(
      `Emergency Lockdown is active (AGENT_LOCKDOWN=true): blocked ${context}. Run 'liftoff unlock' after reviewing 'liftoff security-audit'.`,
    );
  }
}

export function setEmergencyLockdownState(opts: {
  repoDir: string;
  engaged: boolean;
  actor: string;
  reason?: string;
}): { engaged: boolean; configPath: string; auditRecorded: boolean } {
  const repoDir = path.resolve(opts.repoDir);
  const cfgPath = path.join(repoDir, "agent.config.env");
  const exPath = path.join(repoDir, "agent.config.env.example");
  let content = fs.existsSync(cfgPath)
    ? fs.readFileSync(cfgPath, "utf8")
    : fs.existsSync(exPath)
      ? fs.readFileSync(exPath, "utf8")
      : "";

  const upsertKey = (key: string, val: string) => {
    const re = new RegExp(`^${key}=.*$`, "m");
    if (re.test(content)) {
      content = content.replace(re, `${key}="${val}"`);
    } else {
      content = `${content ? `${content.trimEnd()}\n` : ""}${key}="${val}"\n`;
    }
  };

  upsertKey("AGENT_LOCKDOWN", opts.engaged ? "true" : "false");
  if (!opts.engaged && /^EMERGENCY_LOCKDOWN=/m.test(content)) {
    upsertKey("EMERGENCY_LOCKDOWN", "false");
  }
  if (opts.engaged) {
    upsertKey("AGENT_PAUSED", "true");
  }
  fs.writeFileSync(cfgPath, content, "utf8");

  let auditRecorded = false;
  const dataDir = path.join(repoDir, ".agent-data");
  const dbPath = path.join(dataDir, "agent.db");
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    const db = new AgentDatabase(dbPath);
    try {
      db.appendSecurityAuditEvent({
        eventType: opts.engaged ? "lockdown_engaged" : "lockdown_cleared",
        actor: opts.actor,
        summary: opts.engaged
          ? `Emergency lockdown engaged: ${opts.reason ?? "operator kill-switch"}`
          : `Emergency lockdown cleared by ${opts.actor}`,
        metadata: {
          engaged: opts.engaged,
          reason: opts.reason ?? "",
        },
      });
      auditRecorded = true;
    } finally {
      db.close();
    }
  } catch {
    // Non-fatal if read-only filesystem
  }

  return { engaged: opts.engaged, configPath: cfgPath, auditRecorded };
}

/**
 * Hardened HTTP response headers protecting Console & `/actions` approval buttons
 * against clickjacking, MIME sniffing, and cross-origin leaks.
 */
export function buildHardenedSecurityHeaders(opts?: {
  allowFraming?: boolean;
  referrerPolicy?: string;
}): Record<string, string> {
  const baseCsp = [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline'",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com data:",
    "img-src 'self' https: data:",
    "connect-src 'self' https:",
    "frame-src 'self' blob: data:",
    ...(opts?.allowFraming ? [] : ["frame-ancestors 'none'"]),
    "object-src 'none'",
    "base-uri 'self'",
  ].join("; ");

  const headers: Record<string, string> = {
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": opts?.referrerPolicy ?? "strict-origin-when-cross-origin",
    "Cross-Origin-Opener-Policy": "same-origin",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=()",
    "Content-Security-Policy": baseCsp,
  };
  if (!opts?.allowFraming) {
    headers["X-Frame-Options"] = "DENY";
  }
  return headers;
}

/**
 * Zero-dependency sliding-window brute-force rate limiter for failed authentication attempts.
 */
export class AuthFailureRateLimiter {
  public readonly maxTrackedIps: number;
  private readonly maxFailures: number;
  private readonly windowMs: number;
  private readonly buckets = new Map<string, number[]>();

  constructor(opts?: { maxFailures?: number; windowMs?: number; maxTrackedIps?: number }) {
    this.maxFailures = opts?.maxFailures ?? 12;
    this.windowMs = opts?.windowMs ?? 60_000;
    this.maxTrackedIps = Math.max(1, opts?.maxTrackedIps ?? 10_000);
  }

  get size(): number {
    return this.buckets.size;
  }

  isBlocked(clientKey: string, nowMs = Date.now()): boolean {
    return this.isRateLimited(clientKey, nowMs).limited;
  }

  isRateLimited(clientKey: string, nowMs = Date.now()): { limited: boolean; retryAfterSecs: number } {
    const hits = this.buckets.get(clientKey);
    if (!hits || hits.length === 0) {
      return { limited: false, retryAfterSecs: 0 };
    }
    const cutoff = nowMs - this.windowMs;
    const recent = hits.filter((ts) => ts > cutoff);
    if (recent.length !== hits.length) {
      if (recent.length === 0) {
        this.buckets.delete(clientKey);
      } else {
        this.buckets.set(clientKey, recent);
      }
    }
    if (recent.length >= this.maxFailures) {
      const oldest = recent[0] ?? nowMs;
      const retryAfterSecs = Math.max(1, Math.ceil((oldest + this.windowMs - nowMs) / 1000));
      return { limited: true, retryAfterSecs };
    }
    return { limited: false, retryAfterSecs: 0 };
  }

  recordFailure(clientKey: string, nowMs = Date.now()): void {
    const cutoff = nowMs - this.windowMs;
    if (this.buckets.has(clientKey)) {
      const existing = (this.buckets.get(clientKey) ?? []).filter((ts) => ts > cutoff);
      existing.push(nowMs);
      this.buckets.set(clientKey, existing);
      return;
    }

    if (this.buckets.size >= this.maxTrackedIps) {
      for (const [key, timestamps] of this.buckets.entries()) {
        const valid = timestamps.filter((ts) => ts > cutoff);
        if (valid.length === 0) {
          this.buckets.delete(key);
        } else if (valid.length !== timestamps.length) {
          this.buckets.set(key, valid);
        }
      }
      while (this.buckets.size >= this.maxTrackedIps) {
        const oldestKey = this.buckets.keys().next().value;
        if (oldestKey === undefined) break;
        this.buckets.delete(oldestKey);
      }
    }

    this.buckets.set(clientKey, [nowMs]);
  }

  clear(clientKey: string): void {
    this.buckets.delete(clientKey);
  }
}
