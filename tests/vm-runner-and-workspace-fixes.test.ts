import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, type TestContext } from "node:test";
import { writeWorkspaceMemorySnapshot } from "../src/agent/memory.ts";
import { runAgentPipeline } from "../src/agent/pipeline.ts";
import {
  resolveClaudeWorkspaceArgs,
  resolveProviderWorkspaceLaunch,
  resolveWritableCliScratchDir,
  type SubscriptionCliExecutor,
  type WorkspaceExecutionRequest,
  type WorkspaceExecutionResult,
} from "../src/cli-runner/executor.ts";
import { parseCliExtraArgs } from "../src/cli-runner/cli-settings.ts";
import {
  loadConfig,
  parseSandboxWriteDirs,
  parseWorkspaceTimeoutMs,
} from "../src/config.ts";
import { configureStandaloneAgentSettings } from "../src/onboarding/deployer.ts";
import { assertSafeReauthEnvVarName } from "../src/onboarding/reauth-links.ts";
import {
  buildBwrapSandboxInvocation,
  generateOpenShellPolicyYaml,
  resolveBwrapDnsReadOnlyBinds,
} from "../src/security/os-sandbox.ts";

function makeTempDir(t: TestContext, prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

describe("VM Runner, Workspace Permissions, Timeouts, Headless Claude Settings & bwrap DNS/Write Binds", () => {
  it("1. skips .memory creation when AGENT_MEMORY_ENABLED=false and falls back cleanly on read-only workspaces", async (t) => {
    const root = makeTempDir(t, "liftoff-ws-ro-");
    const repoDir = path.join(root, "repo");
    const workspaceDir = path.join(repoDir, "agent", "workspace");
    const dataDir = path.join(root, "data");
    fs.mkdirSync(workspaceDir, { recursive: true });
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(path.join(repoDir, "agent", "RUBRIC.md"), "# Rubric\nCheck status.\n", "utf8");

    // Lock workspace read-only (0o555) to simulate root-owned /opt/<slug>/agent/workspace
    fs.chmodSync(workspaceDir, 0o555);
    t.after(() => {
      try {
        fs.chmodSync(workspaceDir, 0o755);
      } catch {
        // ignore cleanup chmod race
      }
    });

    // (a) With AGENT_MEMORY_ENABLED=false, pipeline never attempts mkdir .memory in workspace
    const cfgNoMem = loadConfig({
      AGENT_REPO_DIR: repoDir,
      AGENT_WORKSPACE_DIR: workspaceDir,
      AGENT_DATA_DIR: dataDir,
      AGENT_CLI: "mock",
      AGENT_MODE: "workspace",
      AGENT_MEMORY_ENABLED: "false",
      STORAGE_BACKEND: "local",
    });
    const resNoMem = await runAgentPipeline({ config: cfgNoMem });
    assert.equal(resNoMem.status, "completed");
    assert.equal(fs.existsSync(path.join(workspaceDir, ".memory")), false);

    // (b) Even with memory enabled on a read-only workspace (when non-root), writeWorkspaceMemorySnapshot
    // and resolveWritableCliScratchDir fall back to dataDir instead of throwing EACCES
    const writtenMemPath = writeWorkspaceMemorySnapshot(workspaceDir, "Prior fact", dataDir);
    assert.ok(fs.existsSync(writtenMemPath));
    const resolvedScratch = resolveWritableCliScratchDir(workspaceDir, { AGENT_DATA_DIR: dataDir });
    assert.ok(fs.existsSync(resolvedScratch));
    if (process.getuid && process.getuid() !== 0) {
      assert.equal(writtenMemPath, path.join(dataDir, ".memory", "MEMORY.md"));
      assert.equal(resolvedScratch, path.join(dataDir, ".cli-scratch"));
    }
  });

  it("2. parses AGENT_WORKSPACE_TIMEOUT_MS (ms, 4h, 90m, 0=unlimited) and forwards it to workspace execution", async (t) => {
    assert.equal(parseWorkspaceTimeoutMs(undefined), 600_000);
    assert.equal(parseWorkspaceTimeoutMs("14400000"), 14_400_000);
    assert.equal(parseWorkspaceTimeoutMs("4h"), 14_400_000);
    assert.equal(parseWorkspaceTimeoutMs("90m"), 5_400_000);
    assert.equal(parseWorkspaceTimeoutMs("45s"), 45_000);
    assert.equal(parseWorkspaceTimeoutMs("0"), 2_147_483_647);
    assert.equal(parseWorkspaceTimeoutMs("unlimited"), 2_147_483_647);
    assert.equal(parseWorkspaceTimeoutMs("99999999999"), 2_147_483_647);
    assert.throws(() => parseWorkspaceTimeoutMs("not-a-duration"), /Invalid AGENT_WORKSPACE_TIMEOUT_MS/);

    const root = makeTempDir(t, "liftoff-ws-timeout-");
    fs.mkdirSync(path.join(root, "agent", "workspace"), { recursive: true });
    fs.writeFileSync(path.join(root, "agent", "RUBRIC.md"), "# Rubric\n", "utf8");

    const cfg = loadConfig({
      AGENT_REPO_DIR: root,
      AGENT_DATA_DIR: path.join(root, "data"),
      AGENT_CLI: "claude",
      AGENT_MODE: "workspace",
      AGENT_WORKSPACE_TIMEOUT_MS: "14400000",
      AGENT_CLAUDE_SETTINGS_FILE: "/etc/liftoff/claude-settings.json",
      STORAGE_BACKEND: "local",
    });
    assert.equal(cfg.workspaceTimeoutMs, 14_400_000);
    assert.equal(cfg.claudeSettingsFile, path.resolve("/etc/liftoff/claude-settings.json"));

    let capturedReq: WorkspaceExecutionRequest | undefined;
    const spyExecutor: SubscriptionCliExecutor = {
      async checkAuthStatus(cli) {
        return { cli, authenticated: true, detail: "ok", loginHint: "" };
      },
      async executeStructured() {
        return {};
      },
      async executeWorkspaceAgent(req): Promise<WorkspaceExecutionResult> {
        capturedReq = req;
        return { summaryText: "Completed multi-hour run.", durationMs: 12 };
      },
    };

    const runRes = await runAgentPipeline({ config: cfg, executor: spyExecutor });
    assert.equal(runRes.status, "completed");
    assert.ok(capturedReq);
    assert.equal(capturedReq.timeoutMs, 14_400_000);
    assert.equal(capturedReq.claudeSettingsFile, path.resolve("/etc/liftoff/claude-settings.json"));
  });

  it("3. passes --settings from AGENT_CLAUDE_SETTINGS_FILE to headless claude and respects defaultMode in settings JSON", (t) => {
    const dir = makeTempDir(t, "liftoff-claude-settings-");
    const settingsPath = path.join(dir, "claude-allow-bash.json");
    fs.writeFileSync(
      settingsPath,
      JSON.stringify({
        permissions: {
          allow: ["Bash(python3 *)", "Bash(git *)", "Edit", "Write", "Read"],
        },
      }),
      "utf8",
    );

    const argsWithAllowList = resolveClaudeWorkspaceArgs(
      {
        cli: "claude",
        prompt: "Run engine",
        workspaceDir: dir,
        sandbox: "workspace-write",
        claudeSettingsFile: settingsPath,
      },
      {},
      "claude-sonnet-4-6",
    );
    const settingsIdx = argsWithAllowList.indexOf("--settings");
    assert.ok(settingsIdx >= 0);
    assert.equal(argsWithAllowList[settingsIdx + 1], settingsPath);
    assert.ok(argsWithAllowList.includes("--permission-mode"));
    assert.equal(
      argsWithAllowList[argsWithAllowList.indexOf("--permission-mode") + 1],
      "acceptEdits",
    );

    // When settings JSON explicitly sets permissions.defaultMode, do not override it with acceptEdits
    const customModePath = path.join(dir, "claude-dont-ask.json");
    fs.writeFileSync(
      customModePath,
      JSON.stringify({
        permissions: {
          defaultMode: "dontAsk",
          allow: ["Bash(*)"],
        },
      }),
      "utf8",
    );
    const argsWithCustomDefault = resolveClaudeWorkspaceArgs(
      {
        cli: "claude",
        prompt: "Run engine",
        workspaceDir: dir,
        sandbox: "workspace-write",
      },
      { AGENT_CLAUDE_SETTINGS_FILE: customModePath },
    );
    assert.ok(argsWithCustomDefault.includes("--settings"));
    assert.equal(
      argsWithCustomDefault[argsWithCustomDefault.indexOf("--settings") + 1],
      customModePath,
    );
    assert.equal(argsWithCustomDefault.includes("--permission-mode"), false);
  });

  it("4 & 5. binds /run/systemd/resolve read-only for DNS in bwrap and binds AGENT_SANDBOX_WRITE_DIRS read-write while rejecting unsafe system paths", (t) => {
    const root = makeTempDir(t, "liftoff-bwrap-dns-write-");
    const fakeHome = path.join(root, "home");
    const fakeClaudeDir = path.join(fakeHome, ".claude");
    const customSettingsInHome = path.join(fakeHome, ".config", "claude-settings.json");
    const fakeSystemdResolve = path.join(root, "fake-run-systemd-resolve");
    const fakeEtcResolv = path.join(root, "resolv.conf");
    const workspaceDir = path.join(root, "workspace");
    const engineStateDir = path.join(root, "var-lib-engine");

    fs.mkdirSync(fakeClaudeDir, { recursive: true });
    fs.mkdirSync(path.dirname(customSettingsInHome), { recursive: true });
    fs.writeFileSync(customSettingsInHome, '{"permissions":{"allow":["Bash(*)"]}}', "utf8");
    fs.mkdirSync(fakeSystemdResolve, { recursive: true });
    fs.writeFileSync(path.join(fakeSystemdResolve, "stub-resolv.conf"), "nameserver 127.0.0.53\n", "utf8");
    fs.symlinkSync(path.join(fakeSystemdResolve, "stub-resolv.conf"), fakeEtcResolv);
    fs.mkdirSync(path.join(workspaceDir, ".cli-scratch"), { recursive: true });

    const dnsBinds = resolveBwrapDnsReadOnlyBinds({
      systemdResolveDir: fakeSystemdResolve,
      resolvConfPath: fakeEtcResolv,
    });
    assert.deepEqual(dnsBinds, [fakeSystemdResolve]);

    const spec = buildBwrapSandboxInvocation({
      bwrapPath: "/usr/bin/bwrap",
      command: "claude",
      args: ["-p", "--settings", customSettingsInHome],
      cwd: workspaceDir,
      sandboxMode: "read-only",
      cli: "claude",
      homeDir: fakeHome,
      dnsProbeOverrides: {
        systemdResolveDir: fakeSystemdResolve,
        resolvConfPath: fakeEtcResolv,
      },
      env: {
        HOME: fakeHome,
        PATH: "/usr/bin",
        AGENT_SANDBOX_WRITE_DIRS: engineStateDir,
        AGENT_CLAUDE_SETTINGS_FILE: customSettingsInHome,
      },
    });

    const runTmpfsIdx = spec.args.findIndex(
      (a, i) => a === "--tmpfs" && spec.args[i + 1] === "/run",
    );
    const dnsRoBindIdx = spec.args.findIndex(
      (a, i) =>
        a === "--ro-bind" &&
        spec.args[i + 1] === fakeSystemdResolve &&
        spec.args[i + 2] === fakeSystemdResolve,
    );
    assert.ok(runTmpfsIdx >= 0);
    assert.ok(dnsRoBindIdx > runTmpfsIdx, "DNS /run/systemd/resolve ro-bind must appear after --tmpfs /run");

    // Engine state dir outside workspace was auto-created and bound read-write
    assert.ok(fs.existsSync(engineStateDir));
    const engineBindIdx = spec.args.findIndex(
      (a, i) =>
        a === "--bind" &&
        spec.args[i + 1] === engineStateDir &&
        spec.args[i + 2] === engineStateDir,
    );
    assert.ok(engineBindIdx >= 0, "Expected --bind for AGENT_SANDBOX_WRITE_DIRS directory");

    // Settings file under masked homeDir is bound read-only so claude can read --settings
    const settingsRoIdx = spec.args.findIndex(
      (a, i) =>
        a === "--ro-bind" &&
        spec.args[i + 1] === customSettingsInHome &&
        spec.args[i + 2] === customSettingsInHome,
    );
    assert.ok(settingsRoIdx >= 0, "Expected --ro-bind for Claude --settings file inside masked homeDir");

    // Dangerous root/system/SSH write dirs are rejected
    for (const unsafe of ["/", "/etc", "/etc/systemd", "/usr/bin", "/root", "/home/agent/.ssh"]) {
      assert.throws(() => parseSandboxWriteDirs(unsafe, workspaceDir), /Refusing unsafe AGENT_SANDBOX_WRITE_DIRS/);
    }

    // OpenShell policy also includes /run/systemd/resolve and extraWriteDirs
    const yaml = generateOpenShellPolicyYaml({
      workspaceDir,
      sandboxMode: "workspace-write",
      extraWriteDirs: [engineStateDir],
    });
    assert.ok(yaml.includes("- /run/systemd/resolve"));
    assert.ok(yaml.includes(`- ${engineStateDir}`));
  });

  it("6. syntax-checks VM runner scripts and verifies workspace dir prep, systemd TimeoutStartSec scaling, and /etc/default passthrough", () => {
    const runVmScript = path.resolve("deploy/run-agent-vm.sh");
    const setupVmScript = path.resolve("deploy/setup-runner-vm.sh");
    if (process.platform !== "win32") {
      execFileSync("bash", ["-n", runVmScript]);
      execFileSync("bash", ["-n", setupVmScript]);
    }

    const runVmText = fs.readFileSync(runVmScript, "utf8");
    const setupVmText = fs.readFileSync(setupVmScript, "utf8");

    assert.ok(runVmText.includes('"${WORKSPACE_ARG}/.memory"'));
    assert.ok(runVmText.includes('"${WORKSPACE_ARG}/.cli-scratch"'));
    assert.ok(runVmText.includes("PASSTHROUGH_ENV"));
    assert.ok(runVmText.includes("AGENT_WORKSPACE_TIMEOUT_MS"));
    assert.ok(runVmText.includes("AGENT_CLI_SETTINGS_FILE"));
    assert.ok(runVmText.includes("AGENT_CLAUDE_SETTINGS_FILE"));
    assert.ok(runVmText.includes("AGENT_SANDBOX_WRITE_DIRS"));

    assert.ok(setupVmText.includes('"${APP_DIR}/agent/workspace/.memory"'));
    assert.ok(setupVmText.includes('"${APP_DIR}/agent/workspace/.cli-scratch"'));
    assert.ok(setupVmText.includes("TimeoutStartSec=${RUN_TIMEOUT_START_SEC}"));
    assert.ok(setupVmText.includes("append_missing_env_lines"));
  });

  it("7. maps agnostic AGENT_CLI_SETTINGS_FILE, AGENT_APPROVAL_MODE, AGENT_ALLOWED_TOOLS, and AGENT_CLI_EXTRA_ARGS across Claude, Gemini, Codex, Copilot, Grok, OpenCode, Qwen, Hermes & Kiro", (t) => {
    const root = makeTempDir(t, "liftoff-agnostic-cli-");
    const wsDir = path.join(root, "workspace");
    const scratchDir = path.join(root, "scratch");
    const fakeHome = path.join(root, "home");
    const extraDataDir = path.join(root, "var-lib-engine");
    fs.mkdirSync(wsDir, { recursive: true });
    fs.mkdirSync(scratchDir, { recursive: true });
    fs.mkdirSync(path.join(fakeHome, ".codex"), { recursive: true });
    fs.mkdirSync(path.join(fakeHome, ".grok"), { recursive: true });
    fs.writeFileSync(path.join(fakeHome, ".codex", "auth.json"), '{"token":"codex-sub"}', "utf8");
    fs.writeFileSync(path.join(fakeHome, ".grok", "auth.json"), '{"token":"grok-sub"}', "utf8");

    assert.deepEqual(parseCliExtraArgs('--subagents --profile "prod ci"'), [
      "--subagents",
      "--profile",
      "prod ci",
    ]);
    assert.deepEqual(parseCliExtraArgs('["--add-dir","/var/lib/engine"]'), [
      "--add-dir",
      "/var/lib/engine",
    ]);

    // Universal multi-CLI JSON envelope works seamlessly across multi-provider failover chains
    const universalEnvelopePath = path.join(fakeHome, ".config", "liftoff-universal.json");
    fs.mkdirSync(path.dirname(universalEnvelopePath), { recursive: true });
    fs.writeFileSync(
      universalEnvelopePath,
      JSON.stringify({
        claude: { permissions: { allow: ["Bash(git *)"] } },
        gemini: { mcpServers: { warehouse: { httpUrl: "https://mcp.internal/sse" } } },
        codex: { model_reasoning_effort: "high", features: { multi_agent: true } },
        copilot: {
          mcpServers: { gh: { command: "npx" } },
          allowedTools: ["shell", "edit"],
        },
        grok: { theme: "headless" },
        opencode: { autoshare: false },
        qwen: { telemetry: false },
        hermes: { provider: "local" },
      }),
      "utf8",
    );

    const sharedEnv: NodeJS.ProcessEnv = {
      HOME: fakeHome,
      AGENT_CLI_SETTINGS_FILE: universalEnvelopePath,
      AGENT_APPROVAL_MODE: "full-auto",
      AGENT_CLI_EXTRA_ARGS: "--verbose-trace",
      AGENT_GEMINI_EXTRA_ARGS: "--include-directories /var/lib/engine",
    };

    // 1) Claude receives sliced JSON via --settings, bypassPermissions for full-auto, and --add-dir
    const claudeLaunch = resolveProviderWorkspaceLaunch(
      {
        cli: "claude",
        prompt: "Audit PR",
        workspaceDir: wsDir,
        sandbox: "workspace-write",
        sandboxWriteDirs: [extraDataDir],
      },
      { baseEnv: sharedEnv, scratchDir },
    );
    assert.equal(claudeLaunch.command, "claude");
    assert.ok(claudeLaunch.args.includes("--settings"));
    assert.match(
      claudeLaunch.args[claudeLaunch.args.indexOf("--settings") + 1] ?? "",
      /Bash\(git \*\)/,
    );
    assert.equal(
      claudeLaunch.args[claudeLaunch.args.indexOf("--permission-mode") + 1],
      "bypassPermissions",
    );
    assert.equal(
      claudeLaunch.args[claudeLaunch.args.indexOf("--add-dir") + 1],
      extraDataDir,
    );
    assert.ok(claudeLaunch.args.includes("--verbose-trace"));

    // 2) Gemini receives GEMINI_CLI_SYSTEM_SETTINGS_PATH, --approval-mode yolo, per-CLI extra args, and bwrap ro-bind
    const geminiLaunch = resolveProviderWorkspaceLaunch(
      {
        cli: "gemini",
        prompt: "Audit PR",
        workspaceDir: wsDir,
        sandbox: "workspace-write",
      },
      { baseEnv: sharedEnv, scratchDir },
    );
    assert.equal(geminiLaunch.command, "gemini");
    assert.ok(geminiLaunch.env.GEMINI_CLI_SYSTEM_SETTINGS_PATH);
    assert.ok(fs.existsSync(geminiLaunch.env.GEMINI_CLI_SYSTEM_SETTINGS_PATH!));
    assert.match(
      fs.readFileSync(geminiLaunch.env.GEMINI_CLI_SYSTEM_SETTINGS_PATH!, "utf8"),
      /mcp\.internal/,
    );
    assert.equal(
      geminiLaunch.args[geminiLaunch.args.indexOf("--approval-mode") + 1],
      "yolo",
    );
    assert.ok(geminiLaunch.args.includes("--include-directories"));

    const geminiBwrap = buildBwrapSandboxInvocation({
      bwrapPath: "/usr/bin/bwrap",
      command: geminiLaunch.command,
      args: geminiLaunch.args,
      cwd: wsDir,
      sandboxMode: "workspace-write",
      cli: "gemini",
      homeDir: fakeHome,
      env: geminiLaunch.env,
      extraReadOnlyBinds: geminiLaunch.stagedPathsToBindReadOnly,
    });
    assert.ok(geminiBwrap.env.GEMINI_CLI_SYSTEM_SETTINGS_PATH);

    // 3) Codex receives staged CODEX_HOME/config.toml (TOML serialized) while preserving auth.json + --add-dir
    const codexLaunch = resolveProviderWorkspaceLaunch(
      {
        cli: "codex",
        prompt: "Audit PR",
        workspaceDir: wsDir,
        sandbox: "workspace-write",
        sandboxWriteDirs: [extraDataDir],
      },
      { baseEnv: sharedEnv, scratchDir, outPath: path.join(scratchDir, "codex-out.txt") },
    );
    assert.equal(codexLaunch.command, "codex");
    assert.ok(codexLaunch.env.CODEX_HOME);
    assert.ok(fs.existsSync(path.join(codexLaunch.env.CODEX_HOME!, "auth.json")));
    const codexToml = fs.readFileSync(path.join(codexLaunch.env.CODEX_HOME!, "config.toml"), "utf8");
    assert.match(codexToml, /model_reasoning_effort = "high"/);
    assert.match(codexToml, /\[features\]/);
    assert.match(codexToml, /multi_agent = true/);
    assert.equal(
      codexLaunch.args[codexLaunch.args.indexOf("--add-dir") + 1],
      extraDataDir,
    );

    // 4) Copilot receives --additional-mcp-config @<file> and --allow-tool entries
    const copilotLaunch = resolveProviderWorkspaceLaunch(
      {
        cli: "copilot",
        prompt: "Audit PR",
        workspaceDir: wsDir,
        sandbox: "workspace-write",
      },
      { baseEnv: sharedEnv, scratchDir },
    );
    assert.equal(copilotLaunch.command, "copilot");
    assert.ok(copilotLaunch.args.includes("--additional-mcp-config"));
    assert.ok(copilotLaunch.args.includes("--allow-tool"));

    // 5) Grok stages GROK_HOME/settings.json while preserving auth.json
    const grokLaunch = resolveProviderWorkspaceLaunch(
      {
        cli: "grok",
        prompt: "Audit PR",
        workspaceDir: wsDir,
        sandbox: "workspace-write",
      },
      { baseEnv: sharedEnv, scratchDir },
    );
    assert.ok(grokLaunch.env.GROK_HOME);
    assert.ok(fs.existsSync(path.join(grokLaunch.env.GROK_HOME!, "auth.json")));
    assert.ok(fs.existsSync(path.join(grokLaunch.env.GROK_HOME!, "settings.json")));
    assert.ok(grokLaunch.args.includes("--always-approve"));

    // 6) OpenCode, Qwen, Hermes & Kiro each receive native config env & approval flags
    const opencodeLaunch = resolveProviderWorkspaceLaunch(
      { cli: "opencode", prompt: "Audit PR", workspaceDir: wsDir, sandbox: "workspace-write" },
      { baseEnv: sharedEnv, scratchDir },
    );
    assert.ok(opencodeLaunch.env.OPENCODE_CONFIG);

    const qwenLaunch = resolveProviderWorkspaceLaunch(
      { cli: "qwen", prompt: "Audit PR", workspaceDir: wsDir, sandbox: "workspace-write" },
      { baseEnv: sharedEnv, scratchDir },
    );
    assert.ok(qwenLaunch.env.QWEN_CODE_SYSTEM_SETTINGS_PATH);
    assert.equal(qwenLaunch.args[qwenLaunch.args.indexOf("--approval-mode") + 1], "yolo");

    const hermesLaunch = resolveProviderWorkspaceLaunch(
      { cli: "hermes", prompt: "Audit PR", workspaceDir: wsDir, sandbox: "workspace-write" },
      { baseEnv: sharedEnv, scratchDir },
    );
    assert.ok(hermesLaunch.env.HERMES_CONFIG);

    const kiroLaunch = resolveProviderWorkspaceLaunch(
      {
        cli: "kiro",
        prompt: "Audit PR",
        workspaceDir: wsDir,
        sandbox: "read-only",
        allowedTools: ["fs_read"],
      },
      { baseEnv: { ...sharedEnv, AGENT_APPROVAL_MODE: "read-only" }, scratchDir },
    );
    assert.equal(kiroLaunch.args[kiroLaunch.args.indexOf("--trust-tools") + 1], "fs_read");
    assert.equal(kiroLaunch.args.includes("--trust-all-tools"), false);

    // 7) set-agent persists agnostic keys and reauth-links blocks tampering with any CLI settings override
    const repoCfgDir = path.join(root, "standalone-repo");
    fs.mkdirSync(repoCfgDir, { recursive: true });
    configureStandaloneAgentSettings({
      repoDir: repoCfgDir,
      cli: "gemini",
      settingsFile: "/etc/liftoff/cli-settings.json",
      approvalMode: "full-auto",
      allowedTools: "run_shell_command,read_file",
      extraArgs: "--subagents",
      timeout: "4h",
      writeDirs: extraDataDir,
    });
    const writtenCfg = fs.readFileSync(path.join(repoCfgDir, "agent.config.env"), "utf8");
    assert.match(writtenCfg, /AGENT_CLI_SETTINGS_FILE="\/etc\/liftoff\/cli-settings\.json"/);
    assert.match(writtenCfg, /AGENT_APPROVAL_MODE="full-auto"/);
    assert.match(writtenCfg, /AGENT_ALLOWED_TOOLS="run_shell_command,read_file"/);
    assert.match(writtenCfg, /AGENT_CLI_EXTRA_ARGS="--subagents"/);
    assert.match(writtenCfg, /AGENT_WORKSPACE_TIMEOUT_MS="4h"/);

    assert.throws(() => assertSafeReauthEnvVarName("AGENT_CLI_SETTINGS_FILE"));
    assert.throws(() => assertSafeReauthEnvVarName("AGENT_GEMINI_SETTINGS_FILE"));
    assert.throws(() => assertSafeReauthEnvVarName("AGENT_CODEX_EXTRA_ARGS"));
    assert.throws(() => assertSafeReauthEnvVarName("AGENT_APPROVAL_MODE"));
  });
});
