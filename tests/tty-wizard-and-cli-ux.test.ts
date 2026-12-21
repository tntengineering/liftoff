import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { executeLiftoffMcpTool } from "../src/mcp/server.ts";
import { getCloudBrowserLauncher } from "../src/onboarding/browser-launch.ts";
import { runUnifiedCloudDeploy } from "../src/onboarding/deployer.ts";
import {
  collectInteractiveWizardAnswers,
  formatHumanBootstrapCard,
  formatUnknownCommandMessage,
  normalizeCliInvocation,
  type SelectOption,
  shouldLaunchInteractiveWizard,
  suggestClosestCliCommands,
  type WizardPromptDriver,
} from "../src/onboarding/tty-wizard.ts";

function createScriptedWizardDriver(script: {
  selects?: string[];
  multiSelects?: string[][];
  texts?: string[];
  confirms?: boolean[];
}): WizardPromptDriver {
  let selIdx = 0;
  let multiIdx = 0;
  let txtIdx = 0;
  let confIdx = 0;

  return {
    async select<T extends string>(
      _message: string,
      options: readonly SelectOption<T>[],
      initialIndex = 0,
    ): Promise<T> {
      const wanted = script.selects?.[selIdx++];
      if (wanted !== undefined) {
        const hit = options.find((o) => o.value === wanted);
        if (hit) return hit.value;
      }
      return options[initialIndex]!.value;
    },
    async multiSelect<T extends string>(
      _message: string,
      _options: readonly SelectOption<T>[],
      initialSelected: readonly T[] = [],
    ): Promise<T[]> {
      const next = script.multiSelects?.[multiIdx++];
      if (next !== undefined) return next as T[];
      return [...initialSelected];
    },
    async text(_message: string, opts?: { defaultValue?: string }): Promise<string> {
      const next = script.texts?.[txtIdx++];
      return next && next.trim() ? next.trim() : (opts?.defaultValue ?? "");
    },
    async confirm(_message: string, initialValue = true): Promise<boolean> {
      const next = script.confirms?.[confIdx++];
      return next !== undefined ? next : initialValue;
    },
  };
}

describe("Zero-dependency Interactive TTY Wizard, CLI Shortcuts & Public Cloud Templates", () => {
  it("gates bare auto-wizard strictly on human TTYs and never blocks AI agent harnesses or CI", () => {
    assert.equal(
      shouldLaunchInteractiveWizard({ stdinIsTty: true, stdoutIsTty: true, env: {} }),
      true,
    );
    assert.equal(
      shouldLaunchInteractiveWizard({ stdinIsTty: false, stdoutIsTty: true, env: {} }),
      false,
    );
    assert.equal(
      shouldLaunchInteractiveWizard({ stdinIsTty: true, stdoutIsTty: false, env: {} }),
      false,
    );
    assert.equal(
      shouldLaunchInteractiveWizard({ stdinIsTty: true, stdoutIsTty: true, env: { CI: "true" } }),
      false,
    );
    assert.equal(
      shouldLaunchInteractiveWizard({ stdinIsTty: true, stdoutIsTty: true, env: { CLAUDE_CODE: "1" } }),
      false,
    );
    assert.equal(
      shouldLaunchInteractiveWizard({ stdinIsTty: true, stdoutIsTty: true, env: { CODEX_SANDBOX: "1" } }),
      false,
    );
    assert.equal(
      shouldLaunchInteractiveWizard({ stdinIsTty: true, stdoutIsTty: true, env: { ANTIGRAVITY_CLI: "1" } }),
      false,
    );
    assert.equal(
      shouldLaunchInteractiveWizard({ stdinIsTty: true, stdoutIsTty: true, env: { LIFTOFF_NO_TUI: "1" } }),
      false,
    );
    // Explicit `liftoff wizard` runs in interactive terminals even if an agent env marker is present
    assert.equal(
      shouldLaunchInteractiveWizard({
        explicitWizardCommand: true,
        stdinIsTty: true,
        stdoutIsTty: true,
        env: { CLAUDE_CODE: "1" },
      }),
      true,
    );
  });

  it("drives standalone subscription VM, open-weight VM, blueprint, and recipe tracks through the wizard", async () => {
    const subPlan = await collectInteractiveWizardAnswers({
      cwd: "/tmp/nonexistent-dir",
      homeDir: "/Users/alice",
      detectGcpProject: () => "casper-428915",
      driver: createScriptedWizardDriver({
        selects: ["standalone-vm", "claude", "subscription", "gcp"],
        multiSelects: [["github", "devtools"]],
        texts: ["pr-reviewer", ""],
        confirms: [true, false], // connectSubscription=true, executeNow=false -> dryRun=true
      }),
    });
    assert.equal(subPlan.goal, "standalone-vm");
    assert.equal(subPlan.answers.projectDir, "/Users/alice/CloudAgents/pr-reviewer");
    assert.equal(subPlan.answers.gcpProject, "casper-428915");
    assert.equal(subPlan.answers.connectSubscription, true);
    assert.equal(subPlan.answers.dryRun, true);
    assert.match(subPlan.cliEquivalent, /deploy -c gcp --project casper-428915/);
    assert.match(subPlan.cliEquivalent, /--harness claude/);
    assert.match(subPlan.cliEquivalent, /--tools github,devtools/);
    assert.match(subPlan.cliEquivalent, /--strict-free/);
    assert.match(subPlan.cliEquivalent, /--connect-subscription/);

    const openPlan = await collectInteractiveWizardAnswers({
      cwd: "/tmp/nonexistent-dir",
      homeDir: "/Users/alice",
      detectGcpProject: () => "casper-428915",
      driver: createScriptedWizardDriver({
        selects: ["standalone-vm", "opencode", "qwen2.5-coder:7b", "hetzner"],
        multiSelects: [["github"]],
        texts: ["self-hosted-reviewer"],
        confirms: [true, true], // allowPaid=true, executeNow=true -> dryRun=false
      }),
    });
    assert.equal(openPlan.answers.harness, "opencode");
    assert.equal(openPlan.answers.model, "qwen2.5-coder:7b");
    assert.equal(openPlan.answers.allowPaid, true);
    assert.equal(openPlan.answers.connectSubscription, false);
    assert.match(openPlan.cliEquivalent, /deploy -c hetzner --harness opencode --model qwen2\.5-coder:7b --tools github --always-on --no-sources --no-alerts --allow-paid/);

    const bpPlan = await collectInteractiveWizardAnswers({
      cwd: "/tmp/nonexistent-dir",
      homeDir: "/Users/alice",
      driver: createScriptedWizardDriver({
        selects: ["blueprint", "paid-media-command-desk"],
      }),
    });
    assert.equal(bpPlan.goal, "blueprint");
    assert.match(bpPlan.cliEquivalent, /blueprint import paid-media-command-desk/);
  });

  it("normalizes top-level CLI shortcuts, plurals, typo suggestions, and TTY bootstrap cards", () => {
    assert.deepEqual(normalizeCliInvocation(["status"]), {
      command: "cloud",
      positionals: ["cloud", "status"],
    });
    assert.deepEqual(normalizeCliInvocation(["logs"]), {
      command: "cloud",
      positionals: ["cloud", "logs"],
    });
    assert.deepEqual(normalizeCliInvocation(["run-now"]), {
      command: "cloud",
      positionals: ["cloud", "run-now"],
    });
    assert.deepEqual(normalizeCliInvocation(["blueprints", "list"]), {
      command: "blueprint",
      positionals: ["blueprint", "list"],
    });
    assert.deepEqual(normalizeCliInvocation(["connectors", "bigquery"]), {
      command: "connect",
      positionals: ["connect", "bigquery"],
    });
    assert.deepEqual(normalizeCliInvocation(["tui"]), {
      command: "wizard",
      positionals: ["wizard"],
    });

    assert.ok(suggestClosestCliCommands("statis").includes("status"));
    assert.ok(suggestClosestCliCommands("bluprint").includes("blueprint"));
    assert.ok(suggestClosestCliCommands("conenct").includes("connect"));
    const unknownMsg = formatUnknownCommandMessage("statis");
    assert.match(unknownMsg, /Unknown command "statis"\./);
    assert.match(unknownMsg, /liftoff status/);
    assert.ok(!unknownMsg.includes("resolve-schedule"), "Typo error must not dump full 115-line help wall");

    const card = formatHumanBootstrapCard({
      agentName: "PR Guard",
      agentSlug: "pr-guard",
      projectDir: "/Users/alice/CloudAgents/pr-guard",
      persistenceBackend: "sqlite",
      connectedMcpClients: ["claude-code", "codex"],
    });
    assert.match(card, /LiftOff Agent Ready: PR Guard/);
    assert.match(card, /--connect-subscription/);
  });

  it("chains --connect-subscription on liftoff deploy and serves public Pages cloud templates", async () => {
    const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-connect-sub-chain-"));
    try {
      fs.copyFileSync(
        path.join(process.cwd(), "agent.config.env.example"),
        path.join(tmpRepo, "agent.config.env"),
      );
      const dryRes = runUnifiedCloudDeploy({
        repoDir: tmpRepo,
        cloudRaw: "gcp",
        project: "casper-428915",
        harness: "claude",
        toolpacks: "github,devtools",
        alwaysOn: true,
        noSources: true,
        noAlerts: true,
        strictFree: true,
        connectSubscription: true,
        dryRun: true,
      });
      assert.equal(dryRes.status, "dry_run");
      assert.equal(dryRes.connectSubscriptionPlanned, true);
      assert.match(dryRes.command, /liftoff connect-subscription --cli claude/);

      const mcpRes = await executeLiftoffMcpTool(
        "liftoff_deploy_cloud",
        {
          cloud: "gcp",
          project: "casper-428915",
          harness: "claude",
          tools: "github",
          always_on: true,
          no_sources: true,
          no_alerts: true,
          connect_subscription: true,
          dry_run: true,
        },
        { cwd: tmpRepo },
      );
      const parsedMcp = JSON.parse(mcpRes.content[0]!.text) as {
        connectSubscriptionPlanned?: boolean;
        command: string;
      };
      assert.equal(parsedMcp.connectSubscriptionPlanned, true);
      assert.match(parsedMcp.command, /connect-subscription --cli claude/);
    } finally {
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }

    // Verify AWS & Azure 1-click browser launchers use public GitHub Pages URLs rather than private raw.githubusercontent.com
    const awsLauncher = getCloudBrowserLauncher("aws");
    const azureLauncher = getCloudBrowserLauncher("azure");
    assert.ok(awsLauncher?.launchUrl.includes("tntengineering.github.io%2Fliftoff%2Fdeploy%2Faws-lightsail.cfn.yaml"));
    assert.ok(azureLauncher?.launchUrl.includes("tntengineering.github.io%2Fliftoff%2Fdeploy%2Fazuredeploy.json"));
    assert.ok(
      fs.existsSync(path.join(process.cwd(), "website", "public", "deploy", "aws-lightsail.cfn.yaml")),
    );
    assert.ok(
      fs.existsSync(path.join(process.cwd(), "website", "public", "deploy", "azuredeploy.json")),
    );
    const installSh = fs.readFileSync(path.join(process.cwd(), "install.sh"), "utf8");
    assert.match(installSh, /npm pack "\$\{NPM_PKG\}"/);
  });
});
