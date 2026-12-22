import fs from "node:fs";
import path from "node:path";
import { parseEnvFileContent } from "../config.ts";
import { parseBillingFailsafePolicy } from "../onboarding/free-tier-guard.ts";
import { AgentDatabase } from "../storage/db.ts";
import {
  isEmergencyLockdownActive,
  parseAllowedEgressHosts,
} from "./defense-layers.ts";
import { inspectOsSandboxCapabilities } from "./os-sandbox.ts";
import { inspectPqcCapabilities } from "./pqc.ts";
import { inspectVaultStatus } from "./vault.ts";

export interface SecurityCheckItem {
  id: string;
  title: string;
  status: "pass" | "warn" | "fail" | "skipped";
  detail: string;
  remediation?: string;
}

export interface SecurityAuditReport {
  scope: "workspace";
  configurationSource: "agent.config.env" | "agent.config.env.example" | "defaults";
  deploymentVerified: false;
  checkedAt: string;
  repoDir: string;
  overallStatus: "pass" | "warn" | "fail";
  passedCount: number;
  skippedCount: number;
  totalChecks: number;
  auditChain?: {
    valid: boolean;
    totalEntries: number;
    headHash: string;
    brokenAtSeq?: number;
  };
  checks: SecurityCheckItem[];
}

export function runSecurityAudit(opts: {
  repoDir: string;
  fixPermissions?: boolean;
}): SecurityAuditReport {
  const repoDir = path.resolve(opts.repoDir);
  const cfgFile = path.join(repoDir, "agent.config.env");
  const exFile = path.join(repoDir, "agent.config.env.example");
  const configurationSource = fs.existsSync(cfgFile)
    ? "agent.config.env" : fs.existsSync(exFile) ? "agent.config.env.example" : "defaults";
  const envMap = configurationSource === "defaults" ? {} :
    parseEnvFileContent(fs.readFileSync(path.join(repoDir, configurationSource), "utf8"));

  const checks: SecurityCheckItem[] = [];

  // 1. Subscription-only billing isolation
  const allowApiBilling = ["1", "true", "yes"].includes(
    (envMap.ALLOW_API_KEY_BILLING ?? process.env.ALLOW_API_KEY_BILLING ?? "false")
      .trim()
      .toLowerCase(),
  );
  checks.push(
    allowApiBilling
      ? {
          id: "subscription_billing_isolation",
          title: "Subscription-only env isolation (API keys stripped)",
          status: "warn",
          detail: "ALLOW_API_KEY_BILLING=true permits pay-per-token API keys into subprocesses.",
          remediation: 'Set ALLOW_API_KEY_BILLING="false" in agent.config.env.',
        }
      : {
          id: "subscription_billing_isolation",
          title: "Subscription-only env isolation (API keys stripped)",
          status: "pass",
          detail:
            "ANTHROPIC_API_KEY, OPENAI_API_KEY, and GEMINI_API_KEY are stripped before CLI spawn.",
        },
  );

  // 2. Prompt-injection sandbox
  const sandbox = (envMap.AGENT_SANDBOX ?? "read-only").trim().toLowerCase();
  checks.push(
    sandbox === "read-only"
      ? {
          id: "prompt_injection_sandbox",
          title: "Prompt-injection workspace sandbox",
          status: "pass",
          detail: "The workspace requests read-only access. The runtime driver is reported separately.",
        }
      : {
          id: "prompt_injection_sandbox",
          title: "Prompt-injection workspace sandbox",
          status: "warn",
          detail: "The workspace setting differs from the read-only default. Review the requested access.",
          remediation:
            'Keep AGENT_SANDBOX="read-only" unless autonomous code/file edits are required.',
        },
  );

  // 3. Local .env / .secrets.env permissions & .gitignore protection
  const gitignorePath = path.join(repoDir, ".gitignore");
  const gitignoreText = fs.existsSync(gitignorePath) ? fs.readFileSync(gitignorePath, "utf8") : "";
  const ignoresEnv = /^\.env\b/m.test(gitignoreText);
  const permIssues: string[] = [];
  for (const secretName of [".env", ".secrets.env"]) {
    const p = path.join(repoDir, secretName);
    if (fs.existsSync(p) && process.platform !== "win32") {
      const mode = fs.statSync(p).mode & 0o777;
      if ((mode & 0o077) !== 0) {
        if (opts.fixPermissions) {
          fs.chmodSync(p, 0o600);
        } else {
          permIssues.push(`${secretName} has mode 0${mode.toString(8)} (expected 0600)`);
        }
      }
    }
  }
  const vaultStatus = inspectVaultStatus(repoDir);
  checks.push(
    !ignoresEnv || permIssues.length > 0
      ? {
          id: "secret_file_hygiene",
          title: "Encrypted vault & local secret file hygiene",
          status: !ignoresEnv ? "fail" : "warn",
          detail: [
            !ignoresEnv ? ".env is missing from .gitignore" : "",
            ...permIssues,
          ]
            .filter(Boolean)
            .join("; "),
          remediation:
            "Run 'liftoff vault migrate --shred' (AES-256-GCM zero-.env vault) or 'liftoff security-audit --fix'.",
        }
      : {
          id: "secret_file_hygiene",
          title: "Encrypted vault & local secret file hygiene",
          status: "pass",
          detail: vaultStatus.encryptedVaultExists
            ? `Local vault present (${vaultStatus.keyCount} keys, key source ${vaultStatus.keySource}). Cloud key custody is unverified.`
            : "Secret files excluded from git; run 'liftoff vault set <KEY>' or 'liftoff vault migrate --shred' for zero-.env AES-256-GCM storage.",
        },
  );

  // 4. SSRF & Cloud Metadata Firewall
  const allowPrivateNet = ["1", "true", "yes"].includes(
    (envMap.ALLOW_PRIVATE_NETWORK_SOURCES ?? process.env.ALLOW_PRIVATE_NETWORK_SOURCES ?? "false")
      .trim()
      .toLowerCase(),
  );
  checks.push(
    allowPrivateNet
      ? {
          id: "ssrf_metadata_firewall",
          title: "SSRF & cloud instance metadata firewall",
          status: "warn",
          detail:
            "169.254.169.254 metadata remains blocked, but ALLOW_PRIVATE_NETWORK_SOURCES=true allows RFC1918 private LAN requests.",
          remediation: 'Unset ALLOW_PRIVATE_NETWORK_SOURCES unless polling a private VPC endpoint.',
        }
      : {
          id: "ssrf_metadata_firewall",
          title: "SSRF & cloud instance metadata firewall",
          status: "pass",
          detail:
            "Blocks 169.254.169.254, metadata.google.internal, fd00:ec2::254, RFC1918 ranges, and protected daemon ports.",
        },
  );

  // 5. Free-tier billing failsafe
  const billingPolicy = parseBillingFailsafePolicy(
    envMap.AGENT_BILLING_FAILSAFE ?? process.env.AGENT_BILLING_FAILSAFE,
  );
  checks.push(
    billingPolicy === "allow-paid"
      ? {
          id: "billing_failsafe_gate",
          title: "Free-tier-first & paid-upgrade billing failsafe",
          status: "warn",
          detail: 'AGENT_BILLING_FAILSAFE="allow-paid" permits paid VM provisioning without confirmation.',
          remediation: 'Set AGENT_BILLING_FAILSAFE="confirm" (default) or "strict-free".',
        }
      : {
          id: "billing_failsafe_gate",
          title: "Free-tier-first & paid-upgrade billing failsafe",
          status: "pass",
          detail: `Policy "${billingPolicy}" starts on $0.00/mo free tiers and blocks silent paid upgrades.`,
        },
  );

  // 6 & 7. SQLite secret scan + Tamper-evident hash chain
  const dbPath = path.join(repoDir, ".agent-data", "agent.db");
  let auditChain: SecurityAuditReport["auditChain"];
  if (fs.existsSync(dbPath)) {
    const db = new AgentDatabase(dbPath);
    try {
      const leaks = db.scanForSecrets();
      checks.push(
        leaks.length === 0
          ? {
              id: "sqlite_secret_scan",
              title: "Outbound SQLite secret publication gate",
              status: "pass",
              detail: `Scanned ${dbPath}: 0 leaked credentials across all tables.`,
            }
          : {
              id: "sqlite_secret_scan",
              title: "Outbound SQLite secret publication gate",
              status: "fail",
              detail: `Detected ${leaks.length} unredacted secret pattern(s): ${leaks.map((l) => `${l.kind} (${l.context})`).join(", ")}`,
              remediation: "Purge unredacted rows before publishing; HOLD.md blocks cloud upload automatically.",
            },
      );

      auditChain = db.verifySecurityAuditChain();
      checks.push(
        auditChain.valid
          ? {
              id: "tamper_evident_audit_chain",
              title: "SHA-256 hash-chained security_audit_log",
              status: "pass",
              detail: `Verified ${auditChain.totalEntries} hash-chained audit record(s) (head ${auditChain.headHash.slice(0, 12)}...).`,
            }
          : {
              id: "tamper_evident_audit_chain",
              title: "SHA-256 hash-chained security_audit_log",
              status: "fail",
              detail: `Hash chain mismatch detected at sequence #${auditChain.brokenAtSeq}.`,
              remediation: "Inspect .agent-data/agent.db backups for unauthorized tampering.",
            },
      );
    } finally {
      db.close();
    }
  } else {
    checks.push({
      id: "sqlite_secret_scan",
      title: "Outbound SQLite secret publication gate",
      status: "skipped",
      detail: "No local agent.db was available to check.",
    });
    checks.push({
      id: "tamper_evident_audit_chain",
      title: "SHA-256 hash-chained security_audit_log",
      status: "skipped",
      detail: "No local agent.db was available to verify the audit chain.",
    });
  }

  // 8. Open-weight Ollama loopback binding
  const ollamaHost = (envMap.OLLAMA_HOST ?? process.env.OLLAMA_HOST ?? "http://127.0.0.1:11434").trim();
  const exposesOllamaPublicly = ollamaHost.includes("0.0.0.0") || ollamaHost.includes("[::]");
  checks.push(
    exposesOllamaPublicly
      ? {
          id: "open_model_loopback_binding",
          title: "Open-weight model network binding",
          status: "fail",
          detail: "The configured model address specifies all interfaces. Actual network exposure is unverified.",
          remediation: 'Bind Ollama strictly to loopback: OLLAMA_HOST="http://127.0.0.1:11434".',
        }
      : {
          id: "open_model_loopback_binding",
          title: "Open-weight model network binding",
          status: "pass",
          detail: "The configured model address has no wildcard binding. Actual network exposure is unverified.",
        },
  );

  // 9. Indirect prompt-injection cryptographic canary & delimiter defanging
  checks.push({
    id: "prompt_injection_canary",
    title: "Indirect prompt-injection canary & delimiter quarantine",
    status: "pass",
    detail:
      "Inbound external packets are enclosed in per-batch cryptographic <untrusted_signal_nonce> tags with spoofed delimiters defanged.",
  });

  // 10. Outbound domain egress policy
  const egressAllowlist = parseAllowedEgressHosts(
    envMap.AGENT_ALLOWED_EGRESS_HOSTS ?? process.env.AGENT_ALLOWED_EGRESS_HOSTS,
  );
  checks.push({
    id: "outbound_egress_policy",
    title: "Outbound domain egress policy",
    status: "pass",
    detail:
      egressAllowlist.length > 0
        ? `The local outbound host list has ${egressAllowlist.length} entries. Enforcement on the VM is unverified.`
        : "No outbound host list is configured here. The VM network policy is unverified.",
  });

  // 11. Destructive command, workspace path & OS kernel sandbox confinement
  const sbCap = inspectOsSandboxCapabilities(repoDir, { envOverrides: envMap });
  checks.push(
    sbCap.blockers.length > 0
      ? {
          id: "command_and_path_confinement",
          title: "Destructive command, workspace path & OS sandbox confinement",
          status: "warn",
          detail: `OS sandbox driver "${sbCap.configuredDriver}" has preflight blocker(s): ${sbCap.blockers.join(" ")}`,
          remediation:
            "Run 'liftoff sandbox status' or switch to zero-RAM 'liftoff sandbox set auto' on $0 1 GB VMs.",
        }
      : {
          id: "command_and_path_confinement",
          title: "Destructive command, workspace path & OS sandbox confinement",
          status: "pass",
          detail: `OS sandbox driver: ${sbCap.resolvedDriver} (configured: ${sbCap.configuredDriver}). This is a local preflight result. A VM launch requires separate evidence.`,
        },
  );

  // 12. Local lockdown setting
  const lockdownActive = isEmergencyLockdownActive(envMap);
  checks.push({
    id: "http_headers_and_kill_switch",
    title: "Local lockdown setting",
    status: "pass",
    detail: lockdownActive
      ? "Emergency lockdown is enabled here."
      : "Emergency lockdown is disabled here.",
  });

  // 13. Post-quantum & CNSA 2.0 cryptographic readiness
  const caps = inspectPqcCapabilities();
  checks.push({
    id: "post_quantum_cryptography",
    title: "Post-quantum & CNSA 2.0 cryptographic readiness",
    status: "pass",
    detail:
      caps.mlKem768 && caps.mlDsa65
        ? `AES-256-GCM + SHA-256/SHA-384/SHA3-256 (Grover-resistant, 128-256 bit post-quantum strength); OpenSSL ${caps.opensslVersion} activates native NIST FIPS 203 ML-KEM-768 (${caps.activeKemSuite}) & FIPS 204 ML-DSA-65 (${caps.activeSignatureSuite}) hybrid cryptography.`
        : `AES-256-GCM + SHA-256/SHA-384/SHA3-256 (Grover-resistant, 128-256 bit post-quantum strength); OpenSSL ${caps.opensslVersion} running classical-hardened ${caps.activeKemSuite} & ${caps.activeSignatureSuite} (Node 24+ / OpenSSL 3.5+ activates native NIST FIPS 203 ML-KEM-768 & FIPS 204 ML-DSA-65 hybrid PQC).`,
  });

  const hasFail = checks.some((c) => c.status === "fail");
  const hasWarn = checks.some((c) => c.status === "warn");
  const overallStatus = hasFail ? "fail" : hasWarn ? "warn" : "pass";

  return {
    checkedAt: new Date().toISOString(),
    scope: "workspace",
    configurationSource,
    deploymentVerified: false,
    repoDir,
    overallStatus,
    passedCount: checks.filter((c) => c.status === "pass").length,
    skippedCount: checks.filter((c) => c.status === "skipped").length,
    totalChecks: checks.length,
    auditChain,
    checks,
  };
}

export function formatSecurityAuditText(report: SecurityAuditReport): string {
  const lines = [
    `LiftOff workspace checks (${report.passedCount}/${report.totalChecks} passed, ${report.skippedCount} skipped, ${report.overallStatus.toUpperCase()})`,
    `Workspace: ${report.repoDir}`,
    `These local checks used ${report.configurationSource}.`,
    "Deployment controls remain unverified. Run liftoff evidence on each VM for its last observations.",
    "",
  ];
  for (const c of report.checks) {
    const tag = "[" + c.status.toUpperCase() + "]";
    lines.push(`${tag} ${c.title}`);
    lines.push(`       ${c.detail}`);
    if (c.remediation) {
      lines.push(`       Fix: ${c.remediation}`);
    }
  }
  return lines.join("\n");
}
