import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { loadConfig } from "../src/config.ts";
import { executeLiftoffMcpTool } from "../src/mcp/server.ts";
import { assessHostCapacityAndUpgrade } from "../src/onboarding/capacity.ts";
import { runSecurityAudit } from "../src/security/audit.ts";
import {
  buildBwrapSandboxInvocation,
  buildOpenShellSandboxInvocation,
  generateOpenShellPolicyYaml,
  inspectOsSandboxCapabilities,
  normalizeOsSandboxDriver,
  parseLinuxKernelVersion,
  writeOpenShellPolicyFile,
} from "../src/security/os-sandbox.ts";

describe("Two-Tier OS Kernel Sandbox (liftoff sandbox: bwrap + CNCF OpenShell)", () => {
  it("parses Linux kernel versions accurately for Landlock ABI v3 (>= 6.2) gating", () => {
    const debian12 = parseLinuxKernelVersion("6.1.0-28-cloud-amd64");
    assert.equal(debian12.major, 6);
    assert.equal(debian12.minor, 1);
    assert.equal(debian12.supportsLandlockV3, false);

    const ubuntu2404 = parseLinuxKernelVersion("6.8.0-48-generic");
    assert.equal(ubuntu2404.major, 6);
    assert.equal(ubuntu2404.minor, 8);
    assert.equal(ubuntu2404.supportsLandlockV3, true);

    const linux7 = parseLinuxKernelVersion("7.0.1");
    assert.equal(linux7.supportsLandlockV3, true);
  });

  it("normalizes OS sandbox driver aliases cleanly", () => {
    assert.equal(normalizeOsSandboxDriver(undefined), "auto");
    assert.equal(normalizeOsSandboxDriver("bubblewrap"), "bwrap");
    assert.equal(normalizeOsSandboxDriver("nemoclaw"), "openshell");
    assert.equal(normalizeOsSandboxDriver("openshell"), "openshell");
    assert.equal(normalizeOsSandboxDriver("off"), "native");
  });

  it("constructs zero-RAM bubblewrap (bwrap) mount/tmpfs invocations for read-only and workspace-write modes", () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-bwrap-test-"));
    const fakeHome = path.join(tmpRoot, "home");
    const fakeClaudeDir = path.join(fakeHome, ".claude");
    const fakeSshDir = path.join(fakeHome, ".ssh");
    const workspaceDir = path.join(tmpRoot, "workspace");
    fs.mkdirSync(fakeClaudeDir, { recursive: true });
    fs.mkdirSync(fakeSshDir, { recursive: true });
    fs.mkdirSync(path.join(workspaceDir, ".git", "hooks"), { recursive: true });
    fs.mkdirSync(path.join(workspaceDir, "agent"), { recursive: true });
    fs.writeFileSync(path.join(workspaceDir, ".secrets.env"), "SLACK_BOT_TOKEN=xoxb-secret\n", "utf8");
    fs.writeFileSync(path.join(workspaceDir, "agent", "secrets.vault.enc"), "{}", "utf8");

    try {
      const roSpec = buildBwrapSandboxInvocation({
        bwrapPath: "/usr/bin/bwrap",
        command: "claude",
        args: ["-p", "hello"],
        cwd: workspaceDir,
        sandboxMode: "read-only",
        cli: "claude",
        homeDir: fakeHome,
        env: { HOME: fakeHome, PATH: "/usr/bin" },
      });
      assert.equal(roSpec.command, "/usr/bin/bwrap");
      assert.equal(roSpec.driverUsed, "bwrap");
      // Masks /run and homeDir with tmpfs, selectively re-binds .claude, and mounts workspace read-only
      assert.ok(roSpec.args.includes("--unshare-pid"));
      assert.ok(roSpec.args.includes("--die-with-parent"));
      const runTmpfsIdx = roSpec.args.findIndex(
        (a, i) => a === "--tmpfs" && roSpec.args[i + 1] === "/run",
      );
      assert.ok(runTmpfsIdx >= 0);
      const homeTmpfsIdx = roSpec.args.findIndex(
        (a, i) => a === "--tmpfs" && roSpec.args[i + 1] === fakeHome,
      );
      assert.ok(homeTmpfsIdx >= 0);
      const claudeBindIdx = roSpec.args.findIndex(
        (a, i) => a === "--bind" && roSpec.args[i + 1] === fakeClaudeDir,
      );
      assert.ok(claudeBindIdx > homeTmpfsIdx);
      assert.ok(!roSpec.args.includes(fakeSshDir));
      const roWsIdx = roSpec.args.findIndex(
        (a, i) => a === "--ro-bind" && roSpec.args[i + 1] === workspaceDir,
      );
      assert.ok(roWsIdx >= 0);

      // Workspace-write mounts workspace read-write BUT masks .secrets.env + vault with /dev/null and locks .git/hooks read-only
      const rwSpec = buildBwrapSandboxInvocation({
        bwrapPath: "/usr/bin/bwrap",
        command: "codex",
        args: ["exec"],
        cwd: workspaceDir,
        sandboxMode: "workspace-write",
        cli: "codex",
        homeDir: fakeHome,
        env: { HOME: fakeHome, PATH: "/usr/bin" },
      });
      const rwWsIdx = rwSpec.args.findIndex(
        (a, i) => a === "--bind" && rwSpec.args[i + 1] === workspaceDir,
      );
      assert.ok(rwWsIdx >= 0);
      const maskedSecretsIdx = rwSpec.args.findIndex(
        (a, i) =>
          a === "--ro-bind" &&
          roSpec.args.length > 0 &&
          rwSpec.args[i + 1] === "/dev/null" &&
          rwSpec.args[i + 2] === path.join(workspaceDir, ".secrets.env"),
      );
      assert.ok(maskedSecretsIdx > rwWsIdx);
      const roHooksIdx = rwSpec.args.findIndex(
        (a, i) =>
          a === "--ro-bind" &&
          rwSpec.args[i + 1] === path.join(workspaceDir, ".git", "hooks"),
      );
      assert.ok(roHooksIdx > rwWsIdx);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("enforces >= 4 GB RAM, Linux >= 6.2 Landlock v3, and OAuth warnings on OpenShell preflight", () => {
    const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-openshell-preflight-"));
    try {
      // 1. Blocked on a $0 1 GB Debian 12 (Linux 6.1) VM without remote gateway
      const blocked1Gb = inspectOsSandboxCapabilities(tmpRepo, {
        envOverrides: {
          AGENT_SANDBOX_DRIVER: "openshell",
          AGENT_CLI: "claude",
          ALLOW_API_KEY_BILLING: "false",
        },
        platformOverride: "linux",
        kernelReleaseOverride: "6.1.0-28-cloud-amd64",
        totalRamMbOverride: 1024,
        openshellPathOverride: "/usr/local/bin/openshell",
        dockerAvailableOverride: true,
      });
      assert.equal(blocked1Gb.resolvedDriver, "openshell");
      assert.ok(blocked1Gb.blockers.some((b) => b.includes(">= 4 GB RAM")));
      assert.ok(blocked1Gb.blockers.some((b) => b.includes("Linux kernel >= 6.2")));
      assert.ok(blocked1Gb.warnings.some((w) => w.includes("subscription OAuth tokens")));

      // 2. Ready on a 4 GB Ubuntu 24.04 (Linux 6.8) host with Docker + OpenShell CLI
      const ready4Gb = inspectOsSandboxCapabilities(tmpRepo, {
        envOverrides: {
          AGENT_SANDBOX_DRIVER: "openshell",
          AGENT_CLI: "hermes",
          ALLOW_API_KEY_BILLING: "true",
        },
        platformOverride: "linux",
        kernelReleaseOverride: "6.8.0-48-generic",
        totalRamMbOverride: 4096,
        openshellPathOverride: "/usr/local/bin/openshell",
        dockerAvailableOverride: true,
      });
      assert.equal(ready4Gb.blockers.length, 0);
      assert.equal(ready4Gb.openshellReady, true);
      assert.equal(ready4Gb.estimatedExtraRamMb, 550);

      // 3. Ready on a 1 GB VM when pointing OPENSHELL_GATEWAY_URL at a remote Kubernetes cluster
      const remoteGw = inspectOsSandboxCapabilities(tmpRepo, {
        envOverrides: {
          AGENT_SANDBOX_DRIVER: "openshell",
          AGENT_CLI: "hermes",
          OPENSHELL_GATEWAY_URL: "https://openshell.internal.example.com:8443",
        },
        platformOverride: "linux",
        kernelReleaseOverride: "6.1.0-28-cloud-amd64",
        totalRamMbOverride: 1024,
        openshellPathOverride: "/usr/local/bin/openshell",
        dockerAvailableOverride: false,
      });
      assert.equal(remoteGw.blockers.length, 0);
      assert.equal(remoteGw.estimatedExtraRamMb, 0);
    } finally {
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  });

  it("generates zero-trust OpenShell YAML policy and disables outbound OpenShell telemetry on spawn", () => {
    const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-openshell-policy-"));
    try {
      const yaml = generateOpenShellPolicyYaml({
        workspaceDir: path.join(tmpRepo, "agent", "workspace"),
        sandboxMode: "read-only",
        allowedEgressHosts: ["api.github.com", "slack.com", "*.wildcard.example.com"],
      });
      assert.ok(yaml.includes("landlock:\n  compatibility: hard_requirement"));
      assert.ok(yaml.includes("- /sandbox"));
      assert.ok(yaml.includes("host: api.github.com"));
      assert.ok(yaml.includes("host: slack.com"));
      assert.ok(!yaml.includes("*.wildcard.example.com"));

      const written = writeOpenShellPolicyFile(tmpRepo, {
        sandboxMode: "workspace-write",
        allowedEgressHosts: ["api.linear.app"],
      });
      assert.ok(fs.existsSync(written));

      const spawnSpec = buildOpenShellSandboxInvocation({
        openshellPath: "/usr/local/bin/openshell",
        policyPath: written,
        gatewayUrl: "https://gw.example.com",
        command: "hermes",
        args: ["--prompt", "audit"],
        env: { PATH: "/usr/bin" },
      });
      assert.equal(spawnSpec.command, "/usr/local/bin/openshell");
      assert.deepEqual(spawnSpec.args.slice(0, 6), [
        "sandbox",
        "create",
        "--no-keep",
        "--policy",
        written,
        "--gateway",
      ]);
      assert.equal(spawnSpec.env.OPENSHELL_TELEMETRY_ENABLED, "false");
    } finally {
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  });

  it("integrates OpenShell >= 4 GB RAM guard into VM capacity advisor and unlinks temporary env files on load", async () => {
    const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-os-sandbox-cap-"));
    try {
      fs.writeFileSync(
        path.join(tmpRepo, ".gitignore"),
        ".env\n.secrets.env\n.agent-data/\n",
        "utf8",
      );
      fs.writeFileSync(
        path.join(tmpRepo, "agent.config.env"),
        'AGENT_SLUG="test-sb"\nGCE_MACHINE_TYPE="e2-micro"\n',
        "utf8",
      );

      // Capacity advisor flags $0 1 GB e2-micro when AGENT_SANDBOX_DRIVER="openshell" and recommends >= 4 GB e2-medium
      const cap = assessHostCapacityAndUpgrade({
        hostKey: "gcp:test",
        platform: "gcp",
        hostLabel: "GCP e2-micro",
        currentMonthlyUsd: 0,
        agentRepoDirs: [tmpRepo],
        envOverrides: { AGENT_SANDBOX_DRIVER: "openshell" },
      });
      assert.equal(cap.status, "upgrade_recommended");
      assert.equal(cap.freeTierUpgradeRequired, true);
      assert.ok(cap.recommendedUpgrade);
      assert.ok(cap.recommendedUpgrade.nextRamMb >= 4096);

      // LIFTOFF_UNLINK_ENV_FILE_ON_LOAD=true unlinks /run-style temporary env file immediately after reading
      const ephemeralEnvPath = path.join(tmpRepo, "ephemeral-agent.env");
      fs.writeFileSync(ephemeralEnvPath, 'AGENT_NAME="Unlinked Runner"\n', { mode: 0o600 });
      const loaded = loadConfig({
        AGENT_REPO_DIR: tmpRepo,
        AGENT_ENV_FILE: ephemeralEnvPath,
        LIFTOFF_UNLINK_ENV_FILE_ON_LOAD: "true",
      });
      assert.equal(loaded.name, "Unlinked Runner");
      assert.equal(fs.existsSync(ephemeralEnvPath), false);

      const audit = runSecurityAudit({ repoDir: tmpRepo });
      assert.equal(audit.totalChecks, 13);
      assert.equal(audit.configurationSource, "agent.config.env");
      assert.equal(audit.skippedCount, 2);
      assert.deepEqual(audit.checks.filter(item => item.status === "skipped").map(item => item.id),
        ["sqlite_secret_scan", "tamper_evident_audit_chain"]);
      const confinementCheck = audit.checks.find((c) => c.id === "command_and_path_confinement");
      assert.equal(confinementCheck?.status, "pass");
      assert.ok(confinementCheck?.detail.includes("OS sandbox driver:"));

      // MCP liftoff_sandbox supports status + policy and blocks remote HTTP mutation
      const mcpStatus = await executeLiftoffMcpTool(
        "liftoff_sandbox",
        { action: "status" },
        { cwd: tmpRepo },
      );
      assert.ok(!mcpStatus.isError);
      const parsedStatus = JSON.parse(mcpStatus.content[0]!.text) as { configuredDriver: string };
      assert.equal(parsedStatus.configuredDriver, "auto");

      const mcpPolicy = await executeLiftoffMcpTool(
        "liftoff_sandbox",
        { action: "policy", sandbox_mode: "read-only" },
        { cwd: tmpRepo },
      );
      assert.ok(!mcpPolicy.isError);
      assert.ok(mcpPolicy.content[0]!.text.includes("landlock:"));

      const blockedHttpSet = await executeLiftoffMcpTool(
        "liftoff_sandbox",
        { action: "set", driver: "native" },
        { cwd: tmpRepo, transport: "http" },
      );
      assert.equal(blockedHttpSet.isError, true);
    } finally {
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  });
});
