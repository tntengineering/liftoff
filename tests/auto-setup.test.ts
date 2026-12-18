import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { executeLiftoffMcpTool } from "../src/mcp/server.ts";
import {
  inspectComputerReadiness,
  resolveInstallPlan,
  resolveSignInPlan,
  runGuidedSetupAction,
} from "../src/onboarding/auto-setup.ts";

describe("Zero-prerequisite guided computer setup (no gh or manual cloud CLIs required)", () => {
  it("never requires GitHub or gh CLI, supports zero-install Cloudflare, and resolves OS installers", () => {
    const summary = inspectComputerReadiness({ platform: "darwin" });
    assert.equal(summary.githubAccountRequired, false);
    assert.equal(summary.githubCliRequired, false);
    assert.equal(summary.gitRequired, false);
    assert.equal(summary.easiestZeroInstallCloud, "cloudflare");
    assert.ok(summary.targets.length >= 12);

    // Cloudflare with npx needs zero global CLI installation
    const cfPlan = resolveInstallPlan("cloudflare", {
      platform: "darwin",
      hasNpx: true,
    });
    assert.equal(cfPlan.manager, "npx-zero-install");
    assert.equal(cfPlan.supported, true);

    // macOS with Homebrew resolves official Google Cloud cask automatically
    const gcpMac = resolveInstallPlan("gcp", {
      platform: "darwin",
      hasBrew: true,
      hasNpm: false,
      hasNpx: false,
    });
    assert.equal(gcpMac.manager, "brew");
    assert.equal(gcpMac.supported, true);
    assert.match(gcpMac.displayCommand ?? "", /google-cloud-sdk/);

    // Windows with winget resolves official Azure CLI package automatically
    const azWin = resolveInstallPlan("azure", {
      platform: "win32",
      hasWinget: true,
      hasNpm: false,
      hasNpx: false,
    });
    assert.equal(azWin.manager, "winget");
    assert.equal(azWin.supported, true);
    assert.match(azWin.displayCommand ?? "", /Microsoft\.AzureCLI/);

    // Browser OAuth vs token webpage sign-in plans stay jargon-free
    assert.equal(resolveSignInPlan("cloudflare").mode, "oauth-browser");
    assert.equal(resolveSignInPlan("gcp").mode, "oauth-browser");
    assert.equal(resolveSignInPlan("digitalocean").mode, "token-webpage");
  });

  it("saves pasted cloud tokens to 0600 .secrets.env and exposes liftoff_prepare_computer via MCP", async () => {
    const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-auto-setup-"));
    try {
      const saved = runGuidedSetupAction({
        targetRaw: "digitalocean",
        action: "save_token",
        repoDir: tmpRepo,
        tokenValue: "dop_v1_test_token_example_12345",
      });
      assert.equal(saved.status, "token_saved");
      assert.equal(saved.authenticated, true);

      const secretsFile = path.join(tmpRepo, ".secrets.env");
      assert.ok(fs.existsSync(secretsFile));
      const raw = fs.readFileSync(secretsFile, "utf8");
      assert.match(raw, /DIGITALOCEAN_ACCESS_TOKEN="dop_v1_test_token_example_12345"/);
      if (process.platform !== "win32") {
        const mode = fs.statSync(secretsFile).mode & 0o777;
        assert.equal(mode, 0o600);
      }

      const dryPrep = await executeLiftoffMcpTool(
        "liftoff_prepare_computer",
        { action: "install_and_sign_in", target: "gcp", dry_run: true },
        { cwd: tmpRepo },
      );
      const parsed = JSON.parse(dryPrep.content[0]!.text) as { status: string; target: string };
      assert.equal(parsed.target, "gcp");
      assert.equal(parsed.status, "browser_opened");
    } finally {
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  });
});
