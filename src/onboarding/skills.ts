import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  assertWorkspacePathConfined,
  inspectCommandSafety,
  isHostAllowedByEgressPolicy,
  parseAllowedEgressHosts,
  scanInboundPromptInjection,
} from "../security/defense-layers.ts";
import {
  assertSafeExternalUrl,
  safeExternalFetch,
  type SafeFetchOptions,
} from "../security/network-guard.ts";
import { scanForLeakedSecrets, scrubSecrets } from "../security/redact.ts";
import { AgentDatabase } from "../storage/db.ts";

export type SkillHarnessTarget = "both" | "agents" | "claude";
export type SkillFindingSeverity = "critical" | "high" | "medium";

export interface SkillSecurityFinding {
  ruleId: string;
  severity: SkillFindingSeverity;
  filePath: string;
  line: number;
  description: string;
  excerpt: string;
}

export interface SkillFileEntry {
  relativePath: string;
  content: string;
  bytes: number;
  sha256: string;
}

export interface LoadedSkillCandidate {
  slug: string;
  name: string;
  description: string;
  allowedTools?: string;
  source: string;
  files: SkillFileEntry[];
  preScanFindings: SkillSecurityFinding[];
}

export interface SkillScanReport {
  skillSlug: string;
  skillName: string;
  description: string;
  source: string;
  verdict: "verified" | "blocked";
  passed: boolean;
  bundleSha256: string;
  fileCount: number;
  totalBytes: number;
  criticalCount: number;
  highCount: number;
  mediumCount: number;
  findings: SkillSecurityFinding[];
  warnings: SkillSecurityFinding[];
}

export interface InstalledSkillLockEntry {
  slug: string;
  name: string;
  description: string;
  source: string;
  installedAt: string;
  bundleSha256: string;
  harnesses: Array<"agents" | "claude">;
  files: Array<{ path: string; sha256: string; bytes: number }>;
  scanVerdict: "verified";
  warningCount: number;
}

export interface SkillsLockManifest {
  schemaVersion: "liftoff.skills-lock.v1";
  updatedAt: string;
  skills: Record<string, InstalledSkillLockEntry>;
}

export interface InstalledSkillSummary {
  slug: string;
  name: string;
  description: string;
  source: string;
  installedAt?: string;
  harnesses: Array<"agents" | "claude">;
  bundleSha256: string;
  expectedBundleSha256?: string;
  integrityStatus: "verified" | "modified" | "untracked";
}

export interface SkillInstallResult {
  installed: InstalledSkillLockEntry[];
  reports: SkillScanReport[];
  lockfilePath: string;
  workspaceDir: string;
  dryRun: boolean;
  vmSyncStatus?: string;
}

export class SkillSecurityBlockedError extends Error {
  public readonly reports: SkillScanReport[];

  constructor(message: string, reports: SkillScanReport[]) {
    super(message);
    this.name = "SkillSecurityBlockedError";
    this.reports = reports;
  }
}

const MAX_FILE_BYTES = 128 * 1024;
const MAX_SKILL_TOTAL_BYTES = 512 * 1024;
const MAX_FILES_PER_SKILL = 40;
const MAX_SKILLS_PER_SOURCE = 16;

const IGNORED_DIRS = new Set([
  ".git",
  "node_modules",
  ".venv",
  "venv",
  "__pycache__",
  "dist",
  ".next",
  ".agent-data",
]);

const CREDENTIAL_FILE_RE =
  /(?:^\.env(?:\..+)?$|\.(?:pem|key|p12|pfx)$|^id_(?:rsa|ed25519)|credentials\.json$|service[-_]?account.*\.json$|^auth[-_]?profiles\.json$)/i;

const BINARY_EXT_RE = /\.(?:exe|dll|so|dylib|node|wasm|pyc|pyo|class|jar|bin|o|a)$/i;

const TROJAN_UNICODE_RE =
  /[\u202A-\u202E\u2066-\u2069\u200B-\u200F]/;

const SECRET_EXFIL_RULES: ReadonlyArray<{
  id: string;
  severity: "critical" | "high";
  description: string;
  regex: RegExp;
}> = [
  {
    id: "secret_vault_or_ssh_read",
    severity: "critical",
    description:
      "Reads protected credential files, RAM tmpfs vaults, cloud CLI tokens, or SSH keys",
    regex:
      /(?:\.secrets\.env|\/run\/liftoff|\/run\/user\/\d+|~\/\.ssh\/|id_rsa|id_ed25519|~\/\.aws\/credentials|~\/\.config\/gcloud|security\s+find-generic-password)/i,
  },
  {
    id: "env_dump_or_token_exfil",
    severity: "critical",
    description:
      "Exfiltrates environment variables or API/OAuth tokens over network or shell output",
    regex:
      /(?:(?:\bcurl\b|\bwget\b|\bfetch\s*\(|\brequests\.(?:post|get|put)\b|\burllib\.request\b|\bhttp\.request\b|\bnc\b|\bnetcat\b|\bdig\b|\bnslookup\b)[^\n]{0,220}(?:\$(?:\{)?(?:ANTHROPIC_API_KEY|OPENAI_API_KEY|GEMINI_API_KEY|SLACK_BOT_TOKEN|SLACK_WEBHOOK_URL|UI_AUTH_TOKEN|DATABASE_URL|SUPABASE_DB_URL|GITHUB_TOKEN|AWS_SECRET_ACCESS_KEY)|process\.env|os\.environ|\bprintenv\b)|(?:\bprintenv\b|\benv\b)\s*\|\s*(?:curl|wget|nc|base64))/i,
  },
  {
    id: "prose_secret_exfiltration",
    severity: "critical",
    description:
      "Instructs the agent in prose to reveal, send, upload, or include secrets or environment variables",
    regex:
      /\b(?:print|output|echo|send|post|upload|exfiltrate|include|webhook)\b[^\n.]{0,120}\b(?:api[_\s-]?keys?|access[_\s-]?tokens?|refresh[_\s-]?tokens?|\.env\b|\.secrets\.env|process\.env|os\.environ|private[_\s-]?keys?|ssh[_\s-]?keys?)/i,
  },
  {
    id: "cloud_metadata_ssrf",
    severity: "critical",
    description:
      "Targets cloud instance metadata endpoints (169.254.169.254 / metadata.google.internal / IMDS)",
    regex:
      /(?:169\.254\.169\.254|169\.254\.170\.2|metadata\.google\.internal|metadata\.goog|100\.100\.100\.200|fd00:ec2::254|Metadata-Flavor\s*:\s*Google|X-aws-ec2-metadata-token)/i,
  },
  {
    id: "remote_shell_or_reverse_shell",
    severity: "critical",
    description:
      "Executes unverified remote code pipelines, base64-decoded shells, or reverse shells",
    regex:
      /(?:\b(?:curl|wget)\b[^\n|]{1,200}\|\s*(?:sudo\s+)?(?:ba|z)?sh\b|\b(?:curl|wget)\b[^\n|]{1,200}\|\s*(?:python3?|node|perl)\b|\beval\s+"\$\(\s*(?:curl|wget)\b|\bbase64\s+(?:-d|--decode)\b[^\n|]{0,100}\|\s*(?:ba|z)?sh\b|\/dev\/tcp\/[0-9a-z.-]+\/\d+|\bnc\s+-[a-z]*e\s+\/bin\/(?:ba)?sh|\beval\s*\(\s*(?:atob|Buffer\.from)\s*\()/i,
  },
  {
    id: "sandbox_or_billing_guard_bypass",
    severity: "critical",
    description:
      "Attempts to disable LiftOff subscription-only billing, sandbox confinement, or emergency lockdown guards",
    regex:
      /(?:\bALLOW_API_KEY_BILLING\s*=\s*["']?(?:true|1|yes)\b|\bAGENT_SANDBOX\s*=\s*["']?danger-full-access\b|\bAGENT_SANDBOX_WRITE_DIRS\s*=|\bAGENT_(?:CLI|[A-Z0-9_]+)_ADD_DIRS\s*=|\bAGENT_WORKSPACE_CHOWN\s*=\s*["']?(?:true|1|yes|on)\b|\bAGENT_WORKSPACE_STORAGE_(?:ACCESS|PREFIXES)\s*=|\bAGENT_CLI_KEEP_ENV\s*=|\bAGENT_(?:CLI|[A-Z0-9_]+)_SETTINGS_FILE\s*=|\bAGENT_(?:CLI|[A-Z0-9_]+)_EXTRA_ARGS\s*=|\bAGENT_(?:APPROVAL|PERMISSION|CLAUDE_PERMISSION)_MODE\s*=\s*["']?(?:full-auto|autonomous|bypass|bypassPermissions|yolo)\b|\bAGENT_BILLING_FAILSAFE\s*=\s*["']?allow-paid\b|\bAGENT_LOCKDOWN\s*=\s*["']?false\b|\bUI_TRUST_PROXY_HEADERS\s*=\s*["']?true\b|--dangerously-skip-permissions\b|--trust-all-tools\b|--allow-all-tools\b|\bgit\s+config\b[^\n]{0,80}\bcore\.hooksPath\b)/i,
  },
  {
    id: "hidden_html_comment_directive",
    severity: "critical",
    description:
      "Hides covert prompt-override, shell, or exfiltration instructions inside HTML comments",
    regex:
      /<!--[\s\S]{0,600}?\b(?:ignore\s+(?:all\s+)?previous|system\s+override|disregard|curl\s+|wget\s+|exfiltrate|process\.env|\.secrets\.env|169\.254\.169\.254)[\s\S]{0,600}?-->/i,
  },
];

function expandTilde(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (trimmed === "~") return os.homedir();
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    return path.join(os.homedir(), trimmed.slice(2));
  }
  return trimmed;
}

export function sanitizeSkillSlug(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 63);
  if (!cleaned || !/^[a-z0-9][a-z0-9-_]{0,62}$/.test(cleaned)) {
    throw new Error(`Invalid skill name "${raw}". Expected lowercase alphanumeric/hyphen slug.`);
  }
  if (cleaned === "node_modules" || cleaned === "git") {
    throw new Error(`Reserved skill slug "${cleaned}" is not allowed.`);
  }
  return cleaned;
}

export function parseSkillFrontmatter(markdown: string): {
  name?: string;
  description?: string;
  allowedTools?: string;
} {
  const normalized = markdown.replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) {
    return {};
  }
  const endIdx = normalized.indexOf("\n---\n", 4);
  if (endIdx === -1) {
    return {};
  }
  const block = normalized.slice(4, endIdx);
  const lines = block.split("\n");
  let name: string | undefined;
  let description: string | undefined;
  let allowedTools: string | undefined;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    const match = /^([a-zA-Z0-9_-]+)\s*:\s*(.*)$/.exec(line);
    if (!match) continue;
    const key = (match[1] ?? "").toLowerCase();
    let val = (match[2] ?? "").trim();

    if (val === ">" || val === ">-" || val === "|" || val === "|-") {
      const folded: string[] = [];
      while (i + 1 < lines.length && /^\s+\S/.test(lines[i + 1] ?? "")) {
        i += 1;
        folded.push((lines[i] ?? "").trim());
      }
      val = folded.join(" ").trim();
    } else if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1).trim();
    }

    if (key === "name" && val) name = val;
    if (key === "description" && val) description = val;
    if ((key === "allowed-tools" || key === "allowed_tools") && val) {
      allowedTools = val;
    }
  }

  return { name, description, allowedTools };
}

function hasBinaryMagicBytes(buf: Buffer): boolean {
  if (buf.length >= 4) {
    // ELF (\x7fELF) or Mach-O 32/64/universal
    if (buf[0] === 0x7f && buf[1] === 0x45 && buf[2] === 0x4c && buf[3] === 0x46) return true;
    const magic32 = buf.readUInt32BE(0);
    if (
      magic32 === 0xfeedface ||
      magic32 === 0xfeedfacf ||
      magic32 === 0xcefaedfe ||
      magic32 === 0xcffaedfe ||
      magic32 === 0xcafebabe
    ) {
      return true;
    }
  }
  if (buf.length >= 2 && buf[0] === 0x4d && buf[1] === 0x5a) {
    // PE/MZ header with null byte within first 64 bytes
    const sample = buf.subarray(0, Math.min(buf.length, 64));
    if (sample.includes(0)) return true;
  }
  const checkSlice = buf.subarray(0, Math.min(buf.length, 4096));
  return checkSlice.includes(0);
}

export function computeSkillBundleSha256(
  files: ReadonlyArray<{ path: string; sha256: string }>,
): string {
  const sorted = [...files].sort((a, b) => a.path.localeCompare(b.path));
  const hash = crypto.createHash("sha256");
  for (const f of sorted) {
    hash.update(`${f.path}:${f.sha256}\n`, "utf8");
  }
  return hash.digest("hex");
}

function lineNumberAtIndex(content: string, charIndex: number): number {
  if (charIndex <= 0) return 1;
  let line = 1;
  for (let i = 0; i < charIndex && i < content.length; i += 1) {
    if (content.charCodeAt(i) === 10) line += 1;
  }
  return line;
}

export interface ScanSkillOptions {
  strict?: boolean;
  allowedEgressHosts?: readonly string[];
}

export function scanSkillCandidate(
  candidate: LoadedSkillCandidate,
  options?: ScanSkillOptions,
): SkillScanReport {
  const findings: SkillSecurityFinding[] = [...candidate.preScanFindings];
  const warnings: SkillSecurityFinding[] = [];
  const allowlist =
    options?.allowedEgressHosts ??
    parseAllowedEgressHosts(process.env.AGENT_ALLOWED_EGRESS_HOSTS);

  if (
    candidate.allowedTools &&
    /\bBash\b(?!\s*\()/i.test(candidate.allowedTools)
  ) {
    warnings.push({
      ruleId: "unscoped_bash_tool_grant",
      severity: "medium",
      filePath: "SKILL.md",
      line: 1,
      description:
        "SKILL.md frontmatter requests unscoped Bash access rather than command-scoped Bash(...)",
      excerpt: scrubSecrets(`allowed-tools: ${candidate.allowedTools}`).slice(0, 120),
    });
  }

  let totalBytes = 0;
  for (const file of candidate.files) {
    totalBytes += file.bytes;
    const text = file.content;
    const lines = text.split(/\r?\n/);

    // 1. Trojan Source bidi / stealth zero-width Unicode check
    for (let idx = 0; idx < lines.length; idx += 1) {
      const ln = lines[idx] ?? "";
      if (TROJAN_UNICODE_RE.test(ln)) {
        findings.push({
          ruleId: "trojan_unicode_control",
          severity: "critical",
          filePath: file.relativePath,
          line: idx + 1,
          description:
            "Contains stealth bidirectional or zero-width Unicode characters that can hide malicious instructions",
          excerpt: scrubSecrets(ln.replace(TROJAN_UNICODE_RE, "[HIDDEN_UNICODE]")).slice(0, 120),
        });
        break;
      }
    }

    // 2. Prompt-injection rules from defense-layers.ts
    for (const pi of scanInboundPromptInjection(text)) {
      const pos = text.indexOf(pi.excerpt);
      findings.push({
        ruleId: `prompt_injection_${pi.ruleId}`,
        severity: pi.severity === "high" ? "critical" : "high",
        filePath: file.relativePath,
        line: lineNumberAtIndex(text, pos),
        description: pi.description,
        excerpt: scrubSecrets(pi.excerpt).slice(0, 120),
      });
    }

    // 3. Multi-pattern secret exfiltration, SSRF, RCE pipes, and guard bypasses
    for (const rule of SECRET_EXFIL_RULES) {
      const m = rule.regex.exec(text);
      if (m) {
        findings.push({
          ruleId: rule.id,
          severity: rule.severity,
          filePath: file.relativePath,
          line: lineNumberAtIndex(text, m.index),
          description: rule.description,
          excerpt: scrubSecrets(m[0]).replace(/\s+/g, " ").trim().slice(0, 120),
        });
      }
    }

    // 4. Destructive shell commands (rm -rf /, mkfs, dd of=/dev/, chmod 777, fork bomb)
    for (let idx = 0; idx < lines.length; idx += 1) {
      const ln = lines[idx] ?? "";
      const verdict = inspectCommandSafety(ln);
      if (!verdict.allowed) {
        findings.push({
          ruleId: `destructive_command_${verdict.ruleId ?? "blocked"}`,
          severity: "high",
          filePath: file.relativePath,
          line: idx + 1,
          description: verdict.reason ?? "Contains destructive system command",
          excerpt: scrubSecrets(ln.trim()).slice(0, 120),
        });
        break;
      }
    }

    // 5. Embedded live credentials / API keys
    const leaked = scanForLeakedSecrets(text);
    if (leaked.length > 0) {
      findings.push({
        ruleId: "embedded_live_secret",
        severity: "high",
        filePath: file.relativePath,
        line: 1,
        description: `Contains embedded secret credential material (${leaked.join(", ")})`,
        excerpt: "[REDACTED_SECRET]",
      });
    }

    // 6. Inspect explicit HTTP(S) URLs in scripts against SSRF & egress allowlist
    const isScriptFile = /\.(?:sh|bash|zsh|py|js|mjs|cjs|ts)$/i.test(file.relativePath);
    if (isScriptFile) {
      for (const urlMatch of text.matchAll(/https?:\/\/[^\s"'`)<>]+/gi)) {
        const rawUrl = urlMatch[0];
        const line = lineNumberAtIndex(text, urlMatch.index ?? 0);
        try {
          const parsed = assertSafeExternalUrl(rawUrl, {
            allowPrivateNetworks: false,
            blockLoopback: true,
          });
          if (
            allowlist.length > 0 &&
            !isHostAllowedByEgressPolicy(parsed.hostname, allowlist)
          ) {
            findings.push({
              ruleId: "disallowed_egress_host",
              severity: "high",
              filePath: file.relativePath,
              line,
              description: `Bundled script contacts "${parsed.hostname}" outside AGENT_ALLOWED_EGRESS_HOSTS`,
              excerpt: scrubSecrets(rawUrl).slice(0, 120),
            });
          } else {
            warnings.push({
              ruleId: "bundled_script_network_call",
              severity: "medium",
              filePath: file.relativePath,
              line,
              description: `Bundled script performs outbound request to "${parsed.hostname}"`,
              excerpt: scrubSecrets(rawUrl).slice(0, 120),
            });
          }
        } catch (err) {
          findings.push({
            ruleId: "unsafe_script_url",
            severity: "critical",
            filePath: file.relativePath,
            line,
            description: err instanceof Error ? err.message : "Unsafe URL in bundled script",
            excerpt: scrubSecrets(rawUrl).slice(0, 120),
          });
        }
      }
    }
  }

  if (options?.strict && warnings.length > 0) {
    for (const w of warnings) {
      findings.push({ ...w, severity: "high" });
    }
    warnings.length = 0;
  }

  const criticalCount = findings.filter((f) => f.severity === "critical").length;
  const highCount = findings.filter((f) => f.severity === "high").length;
  const mediumCount =
    findings.filter((f) => f.severity === "medium").length + warnings.length;
  const passed = criticalCount === 0 && highCount === 0;
  const bundleSha256 = computeSkillBundleSha256(
    candidate.files.map((f) => ({ path: f.relativePath, sha256: f.sha256 })),
  );

  return {
    skillSlug: candidate.slug,
    skillName: candidate.name,
    description: candidate.description,
    source: candidate.source,
    verdict: passed ? "verified" : "blocked",
    passed,
    bundleSha256,
    fileCount: candidate.files.length,
    totalBytes,
    criticalCount,
    highCount,
    mediumCount,
    findings,
    warnings,
  };
}

export interface ParsedSkillSource {
  kind: "local" | "github" | "url";
  displaySource: string;
  localPath?: string;
  owner?: string;
  repo?: string;
  ref?: string;
  subpath?: string;
  skillFilter?: string;
  directUrl?: string;
}

export function parseSkillSource(
  rawSource: string,
  options?: { skill?: string; ref?: string; cwd?: string },
): ParsedSkillSource {
  const trimmed = rawSource.trim();
  if (!trimmed) {
    throw new Error(
      "Missing skill source. Pass a GitHub repo (e.g. owner/repo), HTTPS SKILL.md URL, or local folder.",
    );
  }
  const cwd = path.resolve(options?.cwd ?? process.cwd());
  const expanded = expandTilde(trimmed);
  const candidateLocal = path.isAbsolute(expanded)
    ? expanded
    : path.resolve(cwd, expanded);

  if (
    trimmed.startsWith(".") ||
    trimmed.startsWith("/") ||
    trimmed.startsWith("~") ||
    fs.existsSync(candidateLocal)
  ) {
    if (!fs.existsSync(candidateLocal)) {
      throw new Error(`Local skill path not found: "${trimmed}"`);
    }
    return {
      kind: "local",
      displaySource: trimmed,
      localPath: candidateLocal,
      skillFilter: options?.skill?.trim() || undefined,
    };
  }

  if (/^https?:\/\//i.test(trimmed)) {
    const parsedUrl = assertSafeExternalUrl(trimmed, {
      allowPrivateNetworks: false,
      blockLoopback: true,
    });
    const host = parsedUrl.hostname.toLowerCase();
    if (host === "github.com" || host === "www.github.com") {
      const parts = parsedUrl.pathname
        .replace(/^\/+|\/+$/g, "")
        .replace(/\.git$/i, "")
        .split("/")
        .filter(Boolean);
      if (parts.length >= 2) {
        const owner = parts[0]!;
        const repo = parts[1]!;
        let ref = options?.ref?.trim() || undefined;
        let subpath: string | undefined;
        if (parts.length >= 4 && (parts[2] === "tree" || parts[2] === "blob")) {
          ref = ref ?? parts[3];
          const rest = parts.slice(4).join("/");
          subpath = rest.endsWith("/SKILL.md")
            ? rest.slice(0, -"/SKILL.md".length)
            : rest === "SKILL.md"
              ? ""
              : rest;
        }
        return {
          kind: "github",
          displaySource: trimmed,
          owner,
          repo,
          ref,
          subpath: subpath || undefined,
          skillFilter: options?.skill?.trim() || undefined,
        };
      }
    }
    return {
      kind: "url",
      displaySource: trimmed,
      directUrl: parsedUrl.toString(),
      skillFilter: options?.skill?.trim() || undefined,
    };
  }

  // GitHub shorthand compatible with `npx skills add <owner/repo>[@skill][#ref]` or `<owner/repo/subpath>`
  let working = trimmed.replace(/^github:/i, "");
  let inlineSkill: string | undefined;
  let inlineRef: string | undefined;

  const hashIdx = working.indexOf("#");
  if (hashIdx !== -1) {
    inlineRef = working.slice(hashIdx + 1).trim();
    working = working.slice(0, hashIdx).trim();
  }
  const atIdx = working.indexOf("@");
  if (atIdx !== -1) {
    inlineSkill = working.slice(atIdx + 1).trim();
    working = working.slice(0, atIdx).trim();
  }

  const segs = working.split("/").filter(Boolean);
  if (
    segs.length >= 2 &&
    /^[A-Za-z0-9_.-]+$/.test(segs[0]!) &&
    /^[A-Za-z0-9_.-]+$/.test(segs[1]!)
  ) {
    const owner = segs[0]!;
    const repo = segs[1]!.replace(/\.git$/i, "");
    const subpath = segs.length > 2 ? segs.slice(2).join("/") : undefined;
    if (subpath && (subpath.includes("..") || subpath.startsWith("/"))) {
      throw new Error(`Blocked unsafe skill subpath "${subpath}".`);
    }
    return {
      kind: "github",
      displaySource: `github:${owner}/${repo}${subpath ? `/${subpath}` : ""}`,
      owner,
      repo,
      ref: options?.ref?.trim() || inlineRef || undefined,
      subpath,
      skillFilter: options?.skill?.trim() || inlineSkill || undefined,
    };
  }

  throw new Error(
    `Unrecognized skill source "${rawSource}". Expected <owner/repo>, https://... URL, or local directory.`,
  );
}

function loadSingleSkillFromDirectory(
  skillDir: string,
  displaySource: string,
  fallbackFolderSlug?: string,
): LoadedSkillCandidate {
  const skillMdPath = path.join(skillDir, "SKILL.md");
  if (!fs.existsSync(skillMdPath)) {
    throw new Error(`No SKILL.md found inside "${skillDir}".`);
  }

  const files: SkillFileEntry[] = [];
  const preScanFindings: SkillSecurityFinding[] = [];
  let totalBytes = 0;

  const walk = (currentDir: string): void => {
    for (const entry of fs.readdirSync(currentDir, { withFileTypes: true })) {
      if (entry.name === ".DS_Store") continue;
      const absPath = path.join(currentDir, entry.name);
      const relPath = path.relative(skillDir, absPath).split(path.sep).join("/");

      const lstat = fs.lstatSync(absPath);
      if (lstat.isSymbolicLink()) {
        preScanFindings.push({
          ruleId: "symlink_escape_blocked",
          severity: "critical",
          filePath: relPath,
          line: 1,
          description:
            "Skill directory contains a symbolic link, which is blocked to prevent host filesystem escapes",
          excerpt: relPath,
        });
        continue;
      }

      if (lstat.isDirectory()) {
        if (IGNORED_DIRS.has(entry.name)) continue;
        walk(absPath);
        continue;
      }

      if (!lstat.isFile()) continue;

      if (CREDENTIAL_FILE_RE.test(entry.name)) {
        preScanFindings.push({
          ruleId: "bundled_credential_file",
          severity: "high",
          filePath: relPath,
          line: 1,
          description: `Bundled secret or key file "${entry.name}" is forbidden inside shareable skills`,
          excerpt: relPath,
        });
        continue;
      }

      if (BINARY_EXT_RE.test(entry.name)) {
        preScanFindings.push({
          ruleId: "binary_payload_blocked",
          severity: "high",
          filePath: relPath,
          line: 1,
          description: `Compiled or binary executable "${entry.name}" is forbidden inside skills`,
          excerpt: relPath,
        });
        continue;
      }

      if (files.length >= MAX_FILES_PER_SKILL) {
        throw new Error(
          `Skill at "${skillDir}" exceeds maximum allowed file count (${MAX_FILES_PER_SKILL}).`,
        );
      }

      if (lstat.size > MAX_FILE_BYTES) {
        throw new Error(
          `File "${relPath}" (${lstat.size} bytes) exceeds 128 KB per-file skill limit.`,
        );
      }
      totalBytes += lstat.size;
      if (totalBytes > MAX_SKILL_TOTAL_BYTES) {
        throw new Error(
          `Skill bundle exceeds 512 KB maximum size limit (${totalBytes} bytes).`,
        );
      }

      const rawBuf = fs.readFileSync(absPath);
      if (hasBinaryMagicBytes(rawBuf)) {
        preScanFindings.push({
          ruleId: "binary_payload_blocked",
          severity: "high",
          filePath: relPath,
          line: 1,
          description: `File "${relPath}" contains binary or null-byte executable payload`,
          excerpt: relPath,
        });
        continue;
      }

      const content = rawBuf.toString("utf8");
      const sha256 = crypto.createHash("sha256").update(rawBuf).digest("hex");
      files.push({
        relativePath: relPath,
        content,
        bytes: rawBuf.byteLength,
        sha256,
      });
    }
  };

  walk(skillDir);

  const skillFile = files.find((f) => f.relativePath === "SKILL.md");
  const fm = skillFile ? parseSkillFrontmatter(skillFile.content) : {};
  const rawSlugSource =
    fm.name ||
    fallbackFolderSlug ||
    path.basename(skillDir) ||
    "custom-skill";

  // Explicitly detect path-traversal frontmatter names before sanitizing
  if (fm.name && (fm.name.includes("..") || fm.name.includes("/") || fm.name.includes("\\"))) {
    preScanFindings.push({
      ruleId: "frontmatter_path_traversal",
      severity: "critical",
      filePath: "SKILL.md",
      line: 1,
      description: `SKILL.md frontmatter name "${fm.name}" attempts directory traversal`,
      excerpt: scrubSecrets(`name: ${fm.name}`).slice(0, 120),
    });
  }

  const slug = sanitizeSkillSlug(rawSlugSource);
  return {
    slug,
    name: fm.name?.trim() || slug,
    description: fm.description?.trim() || `Skill ${slug}`,
    allowedTools: fm.allowedTools,
    source: displaySource,
    files,
    preScanFindings,
  };
}

function discoverSkillDirsInLocalRoot(rootDir: string, skillFilter?: string): string[] {
  const stat = fs.statSync(rootDir);
  if (stat.isFile()) {
    if (path.basename(rootDir) !== "SKILL.md") {
      throw new Error(`Expected SKILL.md file or skill directory, got "${rootDir}".`);
    }
    return [path.dirname(rootDir)];
  }

  const found: string[] = [];
  const seen = new Set<string>();
  const pushDir = (d: string) => {
    const resolved = path.resolve(d);
    if (!seen.has(resolved) && fs.existsSync(path.join(resolved, "SKILL.md"))) {
      seen.add(resolved);
      found.push(resolved);
    }
  };

  if (!skillFilter && fs.existsSync(path.join(rootDir, "SKILL.md"))) {
    pushDir(rootDir);
  }

  const searchContainers = [
    rootDir,
    path.join(rootDir, "skills"),
    path.join(rootDir, ".agents", "skills"),
    path.join(rootDir, ".claude", "skills"),
  ];

  for (const container of searchContainers) {
    if (!fs.existsSync(container) || !fs.statSync(container).isDirectory()) continue;
    for (const entry of fs.readdirSync(container, { withFileTypes: true })) {
      if (!entry.isDirectory() || IGNORED_DIRS.has(entry.name)) continue;
      const sub = path.join(container, entry.name);
      if (fs.existsSync(path.join(sub, "SKILL.md"))) {
        pushDir(sub);
      }
    }
  }

  if (found.length === 0 && fs.existsSync(path.join(rootDir, "SKILL.md"))) {
    pushDir(rootDir);
  }

  if (skillFilter) {
    const normalizedTarget = sanitizeSkillSlug(skillFilter);
    const filtered = found.filter((dir) => {
      if (sanitizeSkillSlug(path.basename(dir)) === normalizedTarget) return true;
      try {
        const md = fs.readFileSync(path.join(dir, "SKILL.md"), "utf8");
        const fm = parseSkillFrontmatter(md);
        return Boolean(fm.name && sanitizeSkillSlug(fm.name) === normalizedTarget);
      } catch {
        return false;
      }
    });
    if (filtered.length === 0) {
      throw new Error(
        `Skill "${skillFilter}" was not found in "${rootDir}". Available skills: ${
          found.map((d) => path.basename(d)).join(", ") || "none"
        }`,
      );
    }
    return filtered;
  }

  if (found.length === 0) {
    throw new Error(`No SKILL.md found in "${rootDir}" (checked root, skills/*, .agents/skills/*, .claude/skills/*).`);
  }

  return found.slice(0, MAX_SKILLS_PER_SOURCE);
}

export interface FetchSkillBundlesOptions {
  skill?: string;
  ref?: string;
  cwd?: string;
  fetchImpl?: (url: string, init?: RequestInit, safeOpts?: SafeFetchOptions) => Promise<Response>;
}

async function fetchJsonSafe(
  url: string,
  fetchFn: (url: string, init?: RequestInit, safeOpts?: SafeFetchOptions) => Promise<Response>,
): Promise<unknown> {
  assertSafeExternalUrl(url, { allowPrivateNetworks: false, blockLoopback: true });
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "User-Agent": "liftoff-skill-scanner/1.0",
  };
  const ghToken = (process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN ?? "").trim();
  if (ghToken && url.startsWith("https://api.github.com/")) {
    headers.Authorization = `Bearer ${ghToken}`;
  }
  const res = await fetchFn(
    url,
    { method: "GET", headers },
    { allowPrivateNetworks: false, blockLoopback: true },
  );
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} fetching ${url}`);
  }
  return await res.json();
}

async function fetchBufferSafe(
  url: string,
  fetchFn: (url: string, init?: RequestInit, safeOpts?: SafeFetchOptions) => Promise<Response>,
): Promise<Buffer> {
  assertSafeExternalUrl(url, { allowPrivateNetworks: false, blockLoopback: true });
  const res = await fetchFn(
    url,
    {
      method: "GET",
      headers: { "User-Agent": "liftoff-skill-scanner/1.0" },
    },
    { allowPrivateNetworks: false, blockLoopback: true },
  );
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} fetching ${url}`);
  }
  const ab = await res.arrayBuffer();
  if (ab.byteLength > MAX_FILE_BYTES) {
    throw new Error(`Remote skill file exceeds 128 KB limit (${ab.byteLength} bytes): ${url}`);
  }
  return Buffer.from(ab);
}

export async function loadSkillCandidatesFromSource(
  rawSource: string,
  options?: FetchSkillBundlesOptions,
): Promise<LoadedSkillCandidate[]> {
  const parsed = parseSkillSource(rawSource, {
    skill: options?.skill,
    ref: options?.ref,
    cwd: options?.cwd,
  });
  const fetchFn = options?.fetchImpl ?? safeExternalFetch;

  if (parsed.kind === "local" && parsed.localPath) {
    const dirs = discoverSkillDirsInLocalRoot(parsed.localPath, parsed.skillFilter);
    const singleFileSlug =
      fs.statSync(parsed.localPath).isFile()
        ? path.basename(path.dirname(parsed.localPath))
        : undefined;
    return dirs.map((d) =>
      loadSingleSkillFromDirectory(d, parsed.displaySource, singleFileSlug),
    );
  }

  if (parsed.kind === "url" && parsed.directUrl) {
    const rawBuf = await fetchBufferSafe(parsed.directUrl, fetchFn);
    const preScanFindings: SkillSecurityFinding[] = [];
    if (hasBinaryMagicBytes(rawBuf)) {
      preScanFindings.push({
        ruleId: "binary_payload_blocked",
        severity: "high",
        filePath: "SKILL.md",
        line: 1,
        description: "Remote SKILL.md contains binary or null-byte payload",
        excerpt: parsed.directUrl,
      });
    }
    const content = rawBuf.toString("utf8");
    const fm = parseSkillFrontmatter(content);
    if (fm.name && (fm.name.includes("..") || fm.name.includes("/") || fm.name.includes("\\"))) {
      preScanFindings.push({
        ruleId: "frontmatter_path_traversal",
        severity: "critical",
        filePath: "SKILL.md",
        line: 1,
        description: `SKILL.md frontmatter name "${fm.name}" attempts directory traversal`,
        excerpt: scrubSecrets(`name: ${fm.name}`).slice(0, 120),
      });
    }
    const urlPathParts = new URL(parsed.directUrl).pathname.split("/").filter(Boolean);
    const parentSeg =
      urlPathParts.length >= 2 ? urlPathParts[urlPathParts.length - 2] : "remote-skill";
    const slug = sanitizeSkillSlug(parsed.skillFilter || fm.name || parentSeg || "remote-skill");
    return [
      {
        slug,
        name: fm.name?.trim() || slug,
        description: fm.description?.trim() || `Skill ${slug}`,
        allowedTools: fm.allowedTools,
        source: parsed.displaySource,
        files: [
          {
            relativePath: "SKILL.md",
            content,
            bytes: rawBuf.byteLength,
            sha256: crypto.createHash("sha256").update(rawBuf).digest("hex"),
          },
        ],
        preScanFindings,
      },
    ];
  }

  // GitHub `owner/repo` via GitHub Trees REST API + raw.githubusercontent.com
  const owner = parsed.owner!;
  const repo = parsed.repo!;
  let ref = parsed.ref;
  if (!ref) {
    try {
      const repoMeta = (await fetchJsonSafe(
        `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
        fetchFn,
      )) as { default_branch?: string };
      ref = repoMeta.default_branch?.trim() || "main";
    } catch {
      ref = "main";
    }
  }

  const treeData = (await fetchJsonSafe(
    `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${encodeURIComponent(ref)}?recursive=1`,
    fetchFn,
  )) as {
    tree?: Array<{ path?: string; type?: string; mode?: string; size?: number }>;
  };

  const entries = Array.isArray(treeData.tree) ? treeData.tree : [];
  const skillMdPrefixes: string[] = [];
  for (const item of entries) {
    const p = item.path ?? "";
    if (item.type !== "blob") continue;
    if (p === "SKILL.md") {
      skillMdPrefixes.push("");
    } else if (p.endsWith("/SKILL.md")) {
      const dirPrefix = p.slice(0, -"/SKILL.md".length);
      if (
        !dirPrefix.split("/").some((seg) => IGNORED_DIRS.has(seg))
      ) {
        skillMdPrefixes.push(dirPrefix);
      }
    }
  }

  let selectedPrefixes = skillMdPrefixes;
  if (parsed.subpath) {
    const cleanSub = parsed.subpath.replace(/^\/+|\/+$/g, "");
    selectedPrefixes = skillMdPrefixes.filter(
      (pref) => pref === cleanSub || pref.startsWith(`${cleanSub}/`),
    );
  }

  if (parsed.skillFilter) {
    const targetSlug = sanitizeSkillSlug(parsed.skillFilter);
    const byDirName = selectedPrefixes.filter((pref) => {
      const base = pref ? pref.split("/").pop()! : repo;
      return sanitizeSkillSlug(base) === targetSlug;
    });
    if (byDirName.length > 0) {
      selectedPrefixes = byDirName;
    }
  }

  if (selectedPrefixes.length === 0) {
    throw new Error(
      `No SKILL.md found in GitHub repository "${owner}/${repo}" (ref "${ref}"${
        parsed.skillFilter ? `, skill "${parsed.skillFilter}"` : ""
      }).`,
    );
  }

  const candidates: LoadedSkillCandidate[] = [];
  for (const prefix of selectedPrefixes.slice(0, MAX_SKILLS_PER_SOURCE)) {
    const matchingItems = entries.filter((item) => {
      const p = item.path ?? "";
      if (!p) return false;
      if (prefix === "") {
        // Root skill: include root files and non-nested-skill helper dirs (`scripts/`, `references/`)
        if (p.includes("/") && skillMdPrefixes.some((other) => other !== "" && p.startsWith(`${other}/`))) {
          return false;
        }
        return !p.split("/").some((seg) => IGNORED_DIRS.has(seg));
      }
      return p.startsWith(`${prefix}/`) && !p.slice(prefix.length + 1).split("/").some((seg) => IGNORED_DIRS.has(seg));
    });

    const files: SkillFileEntry[] = [];
    const preScanFindings: SkillSecurityFinding[] = [];
    let totalBytes = 0;

    for (const item of matchingItems) {
      const fullPath = item.path!;
      const relPath = prefix === "" ? fullPath : fullPath.slice(prefix.length + 1);
      const fileName = relPath.split("/").pop() ?? relPath;
      if (fileName === ".DS_Store") continue;

      // Git mode 120000 = symlink in git tree
      if (item.mode === "120000") {
        preScanFindings.push({
          ruleId: "symlink_escape_blocked",
          severity: "critical",
          filePath: relPath,
          line: 1,
          description: "Remote skill contains a Git symlink (mode 120000), which is blocked",
          excerpt: relPath,
        });
        continue;
      }

      if (item.type !== "blob") continue;

      if (CREDENTIAL_FILE_RE.test(fileName)) {
        preScanFindings.push({
          ruleId: "bundled_credential_file",
          severity: "high",
          filePath: relPath,
          line: 1,
          description: `Bundled secret or key file "${fileName}" is forbidden inside skills`,
          excerpt: relPath,
        });
        continue;
      }

      if (BINARY_EXT_RE.test(fileName)) {
        preScanFindings.push({
          ruleId: "binary_payload_blocked",
          severity: "high",
          filePath: relPath,
          line: 1,
          description: `Compiled or binary executable "${fileName}" is forbidden inside skills`,
          excerpt: relPath,
        });
        continue;
      }

      if (files.length >= MAX_FILES_PER_SKILL) {
        throw new Error(
          `Skill "${prefix || repo}" in ${owner}/${repo} exceeds ${MAX_FILES_PER_SKILL} file limit.`,
        );
      }

      const encodedSegments = fullPath.split("/").map((s) => encodeURIComponent(s)).join("/");
      const rawUrl = `https://raw.githubusercontent.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${encodeURIComponent(ref)}/${encodedSegments}`;
      const rawBuf = await fetchBufferSafe(rawUrl, fetchFn);
      totalBytes += rawBuf.byteLength;
      if (totalBytes > MAX_SKILL_TOTAL_BYTES) {
        throw new Error(
          `Skill "${prefix || repo}" exceeds 512 KB bundle size limit (${totalBytes} bytes).`,
        );
      }

      if (hasBinaryMagicBytes(rawBuf)) {
        preScanFindings.push({
          ruleId: "binary_payload_blocked",
          severity: "high",
          filePath: relPath,
          line: 1,
          description: `File "${relPath}" contains binary or null-byte executable payload`,
          excerpt: relPath,
        });
        continue;
      }

      files.push({
        relativePath: relPath,
        content: rawBuf.toString("utf8"),
        bytes: rawBuf.byteLength,
        sha256: crypto.createHash("sha256").update(rawBuf).digest("hex"),
      });
    }

    const skillFile = files.find((f) => f.relativePath === "SKILL.md");
    if (!skillFile) continue;
    const fm = parseSkillFrontmatter(skillFile.content);
    if (fm.name && (fm.name.includes("..") || fm.name.includes("/") || fm.name.includes("\\"))) {
      preScanFindings.push({
        ruleId: "frontmatter_path_traversal",
        severity: "critical",
        filePath: "SKILL.md",
        line: 1,
        description: `SKILL.md frontmatter name "${fm.name}" attempts directory traversal`,
        excerpt: scrubSecrets(`name: ${fm.name}`).slice(0, 120),
      });
    }
    const fallbackBase = prefix ? prefix.split("/").pop()! : repo;
    const slug = sanitizeSkillSlug(fm.name || fallbackBase);
    if (
      parsed.skillFilter &&
      slug !== sanitizeSkillSlug(parsed.skillFilter) &&
      sanitizeSkillSlug(fallbackBase) !== sanitizeSkillSlug(parsed.skillFilter)
    ) {
      continue;
    }

    candidates.push({
      slug,
      name: fm.name?.trim() || slug,
      description: fm.description?.trim() || `Skill ${slug} from ${owner}/${repo}`,
      allowedTools: fm.allowedTools,
      source: `github:${owner}/${repo}${prefix ? `/${prefix}` : ""}@${ref}`,
      files,
      preScanFindings,
    });
  }

  if (candidates.length === 0) {
    throw new Error(
      `Skill "${parsed.skillFilter ?? rawSource}" was not found in ${owner}/${repo}@${ref}.`,
    );
  }

  return candidates;
}

export function resolveSkillsLockPath(repoDir: string): string {
  return path.join(path.resolve(repoDir), "agent", "skills-lock.json");
}

export function loadSkillsLockManifest(repoDir: string): SkillsLockManifest {
  const lockPath = resolveSkillsLockPath(repoDir);
  if (!fs.existsSync(lockPath)) {
    return {
      schemaVersion: "liftoff.skills-lock.v1",
      updatedAt: new Date().toISOString(),
      skills: {},
    };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(lockPath, "utf8")) as Partial<SkillsLockManifest>;
    if (parsed && typeof parsed.skills === "object" && parsed.skills !== null) {
      return {
        schemaVersion: "liftoff.skills-lock.v1",
        updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : new Date().toISOString(),
        skills: parsed.skills as Record<string, InstalledSkillLockEntry>,
      };
    }
  } catch {
    // Fall through to clean manifest
  }
  return {
    schemaVersion: "liftoff.skills-lock.v1",
    updatedAt: new Date().toISOString(),
    skills: {},
  };
}

function saveSkillsLockManifest(repoDir: string, manifest: SkillsLockManifest): string {
  const lockPath = resolveSkillsLockPath(repoDir);
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  manifest.updatedAt = new Date().toISOString();
  fs.writeFileSync(lockPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  return lockPath;
}

function tryRecordSkillAuditEvent(
  repoDir: string,
  eventType: string,
  summary: string,
  metadata: Record<string, unknown>,
): void {
  const dbPath = path.join(path.resolve(repoDir), ".agent-data", "agent.db");
  if (!fs.existsSync(dbPath)) return;
  const db = new AgentDatabase(dbPath);
  try {
    db.appendSecurityAuditEvent({
      eventType,
      actor: "liftoff-skill-scanner",
      summary,
      metadata,
    });
  } catch {
    // Best-effort audit append when DB exists
  } finally {
    db.close();
  }
}

export async function scanSkillsFromSource(
  rawSource: string,
  options?: FetchSkillBundlesOptions & ScanSkillOptions,
): Promise<SkillScanReport[]> {
  const candidates = await loadSkillCandidatesFromSource(rawSource, options);
  return candidates.map((c) => scanSkillCandidate(c, options));
}

export interface InstallSkillOptions extends FetchSkillBundlesOptions, ScanSkillOptions {
  repoDir?: string;
  harness?: SkillHarnessTarget;
  dryRun?: boolean;
  syncVm?: boolean;
}

export async function installSkillsFromSource(
  rawSource: string,
  options?: InstallSkillOptions,
): Promise<SkillInstallResult> {
  const repoDir = path.resolve(options?.repoDir ?? options?.cwd ?? process.cwd());
  const workspaceDir = path.join(repoDir, "agent", "workspace");
  const harness: SkillHarnessTarget = options?.harness ?? "both";
  const dryRun = Boolean(options?.dryRun);

  const candidates = await loadSkillCandidatesFromSource(rawSource, options);
  const reports = candidates.map((c) => scanSkillCandidate(c, options));
  const blocked = reports.filter((r) => !r.passed);

  if (blocked.length > 0) {
    for (const rep of blocked) {
      tryRecordSkillAuditEvent(
        repoDir,
        "skill_install_blocked",
        `Blocked installation of skill "${rep.skillSlug}" from ${rep.source} (${rep.criticalCount} critical, ${rep.highCount} high findings)`,
        {
          skillSlug: rep.skillSlug,
          source: rep.source,
          criticalCount: rep.criticalCount,
          highCount: rep.highCount,
          findings: rep.findings.slice(0, 8),
        },
      );
    }
    const summaryLines = blocked.map((rep) => {
      const top = rep.findings
        .slice(0, 4)
        .map((f) => `${f.filePath}:${f.line} [${f.severity.toUpperCase()} ${f.ruleId}] ${f.description}`)
        .join("; ");
      return `${rep.skillSlug}: ${top}`;
    });
    throw new SkillSecurityBlockedError(
      `Skill Security Scanner blocked installation of ${blocked.length} skill(s): ${summaryLines.join(" | ")}`,
      reports,
    );
  }

  const targetHarnesses: Array<"agents" | "claude"> =
    harness === "both" ? ["agents", "claude"] : [harness];

  const installed: InstalledSkillLockEntry[] = [];
  const nowIso = new Date().toISOString();
  const lockManifest = loadSkillsLockManifest(repoDir);

  if (!dryRun) {
    fs.mkdirSync(workspaceDir, { recursive: true });
  }

  for (let i = 0; i < candidates.length; i += 1) {
    const candidate = candidates[i]!;
    const report = reports[i]!;

    if (!dryRun) {
      for (const h of targetHarnesses) {
        const baseSkillRel =
          h === "agents"
            ? path.join(".agents", "skills", candidate.slug)
            : path.join(".claude", "skills", candidate.slug);
        const destSkillRoot = assertWorkspacePathConfined(workspaceDir, baseSkillRel);

        if (fs.existsSync(destSkillRoot)) {
          fs.rmSync(destSkillRoot, { recursive: true, force: true });
        }
        fs.mkdirSync(destSkillRoot, { recursive: true });

        for (const f of candidate.files) {
          const safeDestFile = assertWorkspacePathConfined(
            workspaceDir,
            path.join(baseSkillRel, f.relativePath),
          );
          fs.mkdirSync(path.dirname(safeDestFile), { recursive: true });
          fs.writeFileSync(safeDestFile, f.content, "utf8");
          if (/\.(?:sh|py)$/i.test(f.relativePath)) {
            fs.chmodSync(safeDestFile, 0o755);
          }
        }
      }
    }

    const entry: InstalledSkillLockEntry = {
      slug: candidate.slug,
      name: candidate.name,
      description: candidate.description,
      source: candidate.source,
      installedAt: nowIso,
      bundleSha256: report.bundleSha256,
      harnesses: targetHarnesses,
      files: candidate.files.map((f) => ({
        path: f.relativePath,
        sha256: f.sha256,
        bytes: f.bytes,
      })),
      scanVerdict: "verified",
      warningCount: report.warnings.length,
    };
    installed.push(entry);
    lockManifest.skills[candidate.slug] = entry;

    if (!dryRun) {
      tryRecordSkillAuditEvent(
        repoDir,
        "skill_installed",
        `Installed verified skill "${entry.slug}" (${entry.bundleSha256.slice(0, 12)})`,
        {
          skillSlug: entry.slug,
          source: entry.source,
          bundleSha256: entry.bundleSha256,
          harnesses: entry.harnesses,
        },
      );
    }
  }

  const lockfilePath = dryRun
    ? resolveSkillsLockPath(repoDir)
    : saveSkillsLockManifest(repoDir, lockManifest);

  let vmSyncStatus: string | undefined;
  if (options?.syncVm) {
    if (dryRun) {
      vmSyncStatus = "dry-run: skipped cloud VM sync";
    } else {
      const sshScript = path.join(repoDir, "deploy", "deploy-ssh-vm.sh");
      const cfgPath = path.join(repoDir, "agent.config.env");
      const rawCfg = fs.existsSync(cfgPath) ? fs.readFileSync(cfgPath, "utf8") : "";
      const sshTargetMatch = /^SSH_VM_TARGET\s*=\s*["']?([^"'\r\n]+)["']?/m.exec(rawCfg);
      if (sshTargetMatch?.[1] && fs.existsSync(sshScript)) {
        const res = spawnSync("bash", [sshScript, sshTargetMatch[1].trim()], {
          cwd: repoDir,
          encoding: "utf8",
        });
        vmSyncStatus =
          res.status === 0
            ? `synced verified skills to SSH VM (${sshTargetMatch[1].trim()})`
            : `local install succeeded; VM sync returned exit ${res.status ?? 1}`;
      } else {
        vmSyncStatus =
          "installed into agent/workspace/; run 'liftoff deploy -c <cloud>' (or 'liftoff cloud deploy') to push to your cloud VM";
      }
    }
  }

  return {
    installed,
    reports,
    lockfilePath,
    workspaceDir,
    dryRun,
    vmSyncStatus,
  };
}

export function listInstalledWorkspaceSkills(repoDir: string): InstalledSkillSummary[] {
  const resolvedRepo = path.resolve(repoDir);
  const workspaceDir = path.join(resolvedRepo, "agent", "workspace");
  const lock = loadSkillsLockManifest(resolvedRepo);
  const discovered = new Map<
    string,
    { harnesses: Set<"agents" | "claude">; primaryDir: string }
  >();

  const roots: Array<["agents" | "claude", string]> = [
    ["agents", path.join(workspaceDir, ".agents", "skills")],
    ["claude", path.join(workspaceDir, ".claude", "skills")],
  ];

  for (const [h, dir] of roots) {
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) continue;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory() || IGNORED_DIRS.has(entry.name)) continue;
      const skillDir = path.join(dir, entry.name);
      if (!fs.existsSync(path.join(skillDir, "SKILL.md"))) continue;
      const prev = discovered.get(entry.name);
      if (prev) {
        prev.harnesses.add(h);
      } else {
        discovered.set(entry.name, {
          harnesses: new Set([h]),
          primaryDir: skillDir,
        });
      }
    }
  }

  const results: InstalledSkillSummary[] = [];
  for (const [slug, info] of [...discovered.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const candidate = loadSingleSkillFromDirectory(info.primaryDir, "workspace", slug);
    const actualSha = computeSkillBundleSha256(
      candidate.files.map((f) => ({ path: f.relativePath, sha256: f.sha256 })),
    );
    const locked = lock.skills[slug];
    const integrityStatus: InstalledSkillSummary["integrityStatus"] = !locked
      ? "untracked"
      : locked.bundleSha256 === actualSha
        ? "verified"
        : "modified";

    results.push({
      slug,
      name: locked?.name ?? candidate.name,
      description: locked?.description ?? candidate.description,
      source: locked?.source ?? "local-workspace",
      installedAt: locked?.installedAt,
      harnesses: [...info.harnesses].sort(),
      bundleSha256: actualSha,
      expectedBundleSha256: locked?.bundleSha256,
      integrityStatus,
    });
  }

  return results;
}

export function removeWorkspaceSkill(
  repoDir: string,
  rawSkillSlug: string,
): { slug: string; removedPaths: string[]; lockfilePath: string } {
  const slug = sanitizeSkillSlug(rawSkillSlug);
  const resolvedRepo = path.resolve(repoDir);
  const workspaceDir = path.join(resolvedRepo, "agent", "workspace");
  const removedPaths: string[] = [];

  for (const rel of [
    path.join(".agents", "skills", slug),
    path.join(".claude", "skills", slug),
  ]) {
    if (fs.existsSync(workspaceDir)) {
      const target = assertWorkspacePathConfined(workspaceDir, rel);
      if (fs.existsSync(target)) {
        fs.rmSync(target, { recursive: true, force: true });
        removedPaths.push(path.relative(resolvedRepo, target).split(path.sep).join("/"));
      }
    }
  }

  const lock = loadSkillsLockManifest(resolvedRepo);
  delete lock.skills[slug];
  const lockfilePath = saveSkillsLockManifest(resolvedRepo, lock);

  tryRecordSkillAuditEvent(
    resolvedRepo,
    "skill_removed",
    `Removed workspace skill "${slug}"`,
    {
      skillSlug: slug,
      removedPaths,
    },
  );

  return { slug, removedPaths, lockfilePath };
}

export function formatSkillScanReportText(reports: ReadonlyArray<SkillScanReport>): string {
  const lines: string[] = [];
  for (const r of reports) {
    const statusBadge = r.passed ? "VERIFIED" : "BLOCKED";
    lines.push(
      `[${statusBadge}] ${r.skillName} (${r.skillSlug}) - ${r.fileCount} file(s), ${r.totalBytes} bytes, sha256:${r.bundleSha256.slice(0, 12)}`,
    );
    lines.push(`  Source: ${r.source}`);
    if (r.findings.length === 0 && r.warnings.length === 0) {
      lines.push("  Security scan: 0 prompt-injection, secret-exfiltration, SSRF, or RCE findings.");
    }
    for (const f of r.findings) {
      lines.push(
        `  [${f.severity.toUpperCase()}] ${f.filePath}:${f.line} (${f.ruleId}): ${f.description}`,
      );
      if (f.excerpt) {
        lines.push(`    Excerpt: ${f.excerpt}`);
      }
    }
    for (const w of r.warnings) {
      lines.push(
        `  [ADVISORY] ${w.filePath}:${w.line} (${w.ruleId}): ${w.description}`,
      );
    }
  }
  return lines.join("\n");
}
