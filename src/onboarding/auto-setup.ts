import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { parseEnvFileContent } from "../config.ts";
import { scrubSecrets } from "../security/redact.ts";

export type SetupTargetId =
  | "cloudflare"
  | "gcp"
  | "aws"
  | "azure"
  | "digitalocean"
  | "linode"
  | "fly"
  | "hetzner"
  | "docker"
  | "ollama"
  | "claude"
  | "codex"
  | "gemini";

export interface AutoInstallPlan {
  supported: boolean;
  manager: "npx-zero-install" | "brew" | "winget" | "apt" | "curl-official" | "npm" | "pip" | "browser-download";
  cmd?: string;
  args?: string[];
  displayCommand?: string;
  downloadUrl: string;
  plainEnglishStep: string;
}

export interface BrowserSignInPlan {
  mode: "oauth-browser" | "token-webpage" | "local-ready";
  cmd?: string;
  args?: string[];
  url: string;
  requiredSecretEnvVar?: string;
  plainEnglishStep: string;
}

export interface TargetReadinessStatus {
  target: SetupTargetId;
  label: string;
  category: "cloud" | "ai";
  installed: boolean;
  authenticated: boolean;
  zeroInstallAvailable: boolean;
  freeTierSummary: string;
  kidFriendlyExplanation: string;
  installPlan: AutoInstallPlan;
  signInPlan: BrowserSignInPlan;
}

export interface ComputerReadinessSummary {
  platform: NodeJS.Platform;
  githubAccountRequired: false;
  githubCliRequired: false;
  gitRequired: false;
  easiestZeroInstallCloud: "cloudflare";
  plainEnglishOverview: string;
  targets: TargetReadinessStatus[];
}

export class MissingPrerequisiteGuidedError extends Error {
  public readonly readiness: TargetReadinessStatus;
  constructor(readiness: TargetReadinessStatus) {
    const step = !readiness.installed
      ? readiness.installPlan.plainEnglishStep
      : readiness.signInPlan.plainEnglishStep;
    super(`${readiness.kidFriendlyExplanation} Next step: ${step}`);
    this.name = "MissingPrerequisiteGuidedError";
    this.readiness = readiness;
  }
}

const TARGET_ALIASES: Record<string, SetupTargetId> = {
  cf: "cloudflare",
  cloudflare: "cloudflare",
  gcp: "gcp",
  google: "gcp",
  "google-cloud": "gcp",
  aws: "aws",
  lightsail: "aws",
  azure: "azure",
  az: "azure",
  do: "digitalocean",
  digitalocean: "digitalocean",
  linode: "linode",
  akamai: "linode",
  fly: "fly",
  "fly.io": "fly",
  flyio: "fly",
  hetzner: "hetzner",
  docker: "docker",
  ollama: "ollama",
  claude: "claude",
  codex: "codex",
  openai: "codex",
  gemini: "gemini",
};

export function normalizeSetupTarget(raw: string): SetupTargetId {
  const key = raw.trim().toLowerCase();
  const mapped = TARGET_ALIASES[key];
  if (!mapped) {
    throw new Error(
      `Unknown setup target "${raw}". Supported: cloudflare, gcp, aws, azure, digitalocean, linode, fly, hetzner, docker, ollama, claude, codex, gemini.`,
    );
  }
  return mapped;
}

function tryExecQuiet(
  cmd: string,
  args: string[],
  timeoutMs = 6_000,
): { ok: boolean; stdout: string; stderr: string } {
  try {
    const stdout = execFileSync(cmd, args, {
      encoding: "utf8",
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

export function isBinaryAvailable(bin: string, platform: NodeJS.Platform = process.platform): boolean {
  const finder = platform === "win32" ? "where" : "which";
  return tryExecQuiet(finder, [bin], 2_500).ok;
}

export function openBrowserUrlBestEffort(url: string, platform: NodeJS.Platform = process.platform): boolean {
  try {
    if (platform === "darwin") {
      const child = spawn("open", [url], { detached: true, stdio: "ignore" });
      child.unref();
      return true;
    }
    if (platform === "win32") {
      const child = spawn("cmd", ["/c", "start", "", url], { detached: true, stdio: "ignore" });
      child.unref();
      return true;
    }
    if (isBinaryAvailable("xdg-open", platform)) {
      const child = spawn("xdg-open", [url], { detached: true, stdio: "ignore" });
      child.unref();
      return true;
    }
  } catch {
    // Non-GUI / headless session; caller also receives the clickable URL.
  }
  return false;
}

function loadCombinedEnvKeys(repoDir?: string): Record<string, string | undefined> {
  const merged: Record<string, string | undefined> = { ...process.env };
  if (!repoDir) return merged;
  for (const fileName of ["agent.config.env", ".env", ".secrets.env"]) {
    const p = path.join(repoDir, fileName);
    if (fs.existsSync(p)) {
      Object.assign(merged, parseEnvFileContent(fs.readFileSync(p, "utf8")));
    }
  }
  return merged;
}

export function resolveInstallPlan(
  target: SetupTargetId,
  opts?: {
    platform?: NodeJS.Platform;
    hasBrew?: boolean;
    hasWinget?: boolean;
    hasApt?: boolean;
    hasNpm?: boolean;
    hasNpx?: boolean;
    hasPipx?: boolean;
  },
): AutoInstallPlan {
  const platform = opts?.platform ?? process.platform;
  const hasBrew = opts?.hasBrew ?? (platform === "darwin" && isBinaryAvailable("brew", platform));
  const hasWinget = opts?.hasWinget ?? (platform === "win32" && isBinaryAvailable("winget", platform));
  const hasApt = opts?.hasApt ?? (platform === "linux" && isBinaryAvailable("apt-get", platform));
  const hasNpm = opts?.hasNpm ?? isBinaryAvailable("npm", platform);
  const hasNpx = opts?.hasNpx ?? isBinaryAvailable("npx", platform);
  const hasPipx = opts?.hasPipx ?? isBinaryAvailable("pipx", platform);

  if (target === "cloudflare" && hasNpx) {
    return {
      supported: true,
      manager: "npx-zero-install",
      cmd: "npx",
      args: ["--yes", "wrangler@latest", "--version"],
      displayCommand: "npx --yes wrangler@latest --version",
      downloadUrl: "https://dash.cloudflare.com/sign-up",
      plainEnglishStep:
        "Nothing to install on your computer. Cloudflare works right away and opens a browser button to connect your free account.",
    };
  }

  const catalog: Record<
    SetupTargetId,
    {
      brewFormula?: [string, ...string[]];
      wingetId?: string;
      npmPkg?: string;
      pipPkg?: string;
      downloadUrl: string;
      friendlyName: string;
    }
  > = {
    cloudflare: {
      npmPkg: "wrangler",
      downloadUrl: "https://developers.cloudflare.com/workers/wrangler/install-and-update/",
      friendlyName: "Cloudflare helper",
    },
    gcp: {
      brewFormula: ["install", "--cask", "google-cloud-sdk"],
      wingetId: "Google.CloudSDK",
      downloadUrl: "https://cloud.google.com/sdk/docs/install",
      friendlyName: "Google Cloud helper",
    },
    aws: {
      brewFormula: ["install", "awscli"],
      wingetId: "Amazon.AWSCLI",
      downloadUrl: "https://aws.amazon.com/cli/",
      friendlyName: "AWS helper",
    },
    azure: {
      brewFormula: ["install", "azure-cli"],
      wingetId: "Microsoft.AzureCLI",
      downloadUrl: "https://learn.microsoft.com/en-us/cli/azure/install-azure-cli",
      friendlyName: "Microsoft Azure helper",
    },
    digitalocean: {
      brewFormula: ["install", "doctl"],
      wingetId: "DigitalOcean.Doctl",
      downloadUrl: "https://docs.digitalocean.com/reference/doctl/how-to/install/",
      friendlyName: "DigitalOcean helper",
    },
    linode: {
      brewFormula: ["install", "linode-cli"],
      pipPkg: "linode-cli",
      downloadUrl: "https://techdocs.akamai.com/cloud-computing/docs/install-and-configure-the-cli",
      friendlyName: "Linode helper",
    },
    fly: {
      brewFormula: ["install", "flyctl"],
      wingetId: "Fly.Flyctl",
      downloadUrl: "https://fly.io/docs/flyctl/install/",
      friendlyName: "Fly.io helper",
    },
    hetzner: {
      brewFormula: ["install", "hcloud"],
      wingetId: "HetznerCloud.CLI",
      downloadUrl: "https://github.com/hetznercloud/cli/releases",
      friendlyName: "Hetzner Cloud helper",
    },
    docker: {
      brewFormula: ["install", "--cask", "docker"],
      wingetId: "Docker.DockerDesktop",
      downloadUrl: "https://www.docker.com/products/docker-desktop/",
      friendlyName: "Docker Desktop",
    },
    ollama: {
      brewFormula: ["install", "ollama"],
      wingetId: "Ollama.Ollama",
      downloadUrl: "https://ollama.com/download",
      friendlyName: "Ollama free local AI model runner",
    },
    claude: {
      npmPkg: "@anthropic-ai/claude-code",
      downloadUrl: "https://claude.ai/download",
      friendlyName: "Claude helper",
    },
    codex: {
      npmPkg: "@openai/codex",
      downloadUrl: "https://chatgpt.com/codex",
      friendlyName: "ChatGPT Codex helper",
    },
    gemini: {
      npmPkg: "@google/gemini-cli",
      downloadUrl: "https://github.com/google-gemini/gemini-cli",
      friendlyName: "Google Gemini helper",
    },
  };

  const spec = catalog[target];

  if (spec.npmPkg && hasNpm) {
    return {
      supported: true,
      manager: "npm",
      cmd: "npm",
      args: ["install", "-g", spec.npmPkg],
      displayCommand: `npm install -g ${spec.npmPkg}`,
      downloadUrl: spec.downloadUrl,
      plainEnglishStep: `I can install the official ${spec.friendlyName} for you automatically in about 15 seconds.`,
    };
  }

  if (platform === "darwin" && hasBrew && spec.brewFormula) {
    return {
      supported: true,
      manager: "brew",
      cmd: "brew",
      args: spec.brewFormula,
      displayCommand: `brew ${spec.brewFormula.join(" ")}`,
      downloadUrl: spec.downloadUrl,
      plainEnglishStep: `I can install the official ${spec.friendlyName} on your Mac automatically.`,
    };
  }

  if (platform === "win32" && hasWinget && spec.wingetId) {
    return {
      supported: true,
      manager: "winget",
      cmd: "winget",
      args: [
        "install",
        "-e",
        "--id",
        spec.wingetId,
        "--accept-package-agreements",
        "--accept-source-agreements",
      ],
      displayCommand: `winget install -e --id ${spec.wingetId}`,
      downloadUrl: spec.downloadUrl,
      plainEnglishStep: `I can install the official ${spec.friendlyName} on Windows automatically.`,
    };
  }

  if (spec.pipPkg && hasPipx) {
    return {
      supported: true,
      manager: "pip",
      cmd: "pipx",
      args: ["install", spec.pipPkg],
      displayCommand: `pipx install ${spec.pipPkg}`,
      downloadUrl: spec.downloadUrl,
      plainEnglishStep: `I can install the official ${spec.friendlyName} automatically.`,
    };
  }

  if (platform === "linux" && hasApt && (target === "aws" || target === "docker")) {
    const pkg = target === "aws" ? "awscli" : "docker.io";
    return {
      supported: false,
      manager: "apt",
      displayCommand: `sudo apt-get update && sudo apt-get install -y ${pkg}`,
      downloadUrl: spec.downloadUrl,
      plainEnglishStep: `Open the official ${spec.friendlyName} installer link (${spec.downloadUrl}), or pick Cloudflare so nothing needs to be installed on your computer.`,
    };
  }

  return {
    supported: false,
    manager: "browser-download",
    downloadUrl: spec.downloadUrl,
    plainEnglishStep: `I can open the 1-click ${spec.friendlyName} installer in your web browser (${spec.downloadUrl}), or we can use Cloudflare for $0/mo with zero software to install.`,
  };
}

export function resolveSignInPlan(target: SetupTargetId): BrowserSignInPlan {
  switch (target) {
    case "cloudflare":
      return {
        mode: "oauth-browser",
        cmd: "npx",
        args: ["--yes", "wrangler@latest", "login"],
        url: "https://dash.cloudflare.com/",
        plainEnglishStep:
          "Your web browser will open to Cloudflare. Click 'Allow' once and your free cloud storage and dashboard are connected.",
      };
    case "gcp":
      return {
        mode: "oauth-browser",
        cmd: "gcloud",
        args: ["auth", "login", "--brief"],
        url: "https://console.cloud.google.com/",
        plainEnglishStep:
          "Your web browser will open to Google. Pick your Google account and click 'Allow' so LiftOff can set up your $0 free-tier cloud computer.",
      };
    case "azure":
      return {
        mode: "oauth-browser",
        cmd: "az",
        args: ["login"],
        url: "https://portal.azure.com/",
        plainEnglishStep:
          "Your web browser will open to Microsoft. Sign in once to connect your free 12-month Azure server.",
      };
    case "fly":
      return {
        mode: "oauth-browser",
        cmd: "flyctl",
        args: ["auth", "login"],
        url: "https://fly.io/dashboard",
        plainEnglishStep:
          "Your web browser will open to Fly.io. Sign in once and click 'Authorize'.",
      };
    case "aws":
      return {
        mode: "token-webpage",
        url: "https://lightsail.aws.amazon.com/",
        requiredSecretEnvVar: "AWS_ACCESS_KEY_ID",
        plainEnglishStep:
          "I will open AWS Lightsail in your browser so you can sign in, or switch to Cloudflare / Google Cloud for a 1-click 'Sign in with Google' browser button.",
      };
    case "digitalocean":
      return {
        mode: "token-webpage",
        url: "https://cloud.digitalocean.com/account/api/tokens",
        requiredSecretEnvVar: "DIGITALOCEAN_ACCESS_TOKEN",
        plainEnglishStep:
          "I will open DigitalOcean's token page in your browser. Click 'Generate New Token', copy it, and paste it into chat so I can save it privately.",
      };
    case "linode":
      return {
        mode: "token-webpage",
        url: "https://cloud.linode.com/profile/tokens",
        requiredSecretEnvVar: "LINODE_CLI_TOKEN",
        plainEnglishStep:
          "I will open Linode's token page in your browser. Click 'Create a Personal Access Token', copy it, and paste it here.",
      };
    case "hetzner":
      return {
        mode: "token-webpage",
        url: "https://console.hetzner.cloud/",
        requiredSecretEnvVar: "HCLOUD_TOKEN",
        plainEnglishStep:
          "I will open Hetzner Cloud in your browser. Open Security -> API Tokens -> Generate API Token, copy it, and paste it here.",
      };
    case "docker":
      return {
        mode: "local-ready",
        url: "https://www.docker.com/products/docker-desktop/",
        plainEnglishStep: "Open the Docker Desktop app on your computer so the little whale icon is running.",
      };
    case "ollama":
      return {
        mode: "local-ready",
        url: "https://ollama.com/",
        plainEnglishStep:
          "No account or sign-in needed! Ollama runs free open-source AI models right on your machine or cloud server.",
      };
    case "claude":
      return {
        mode: "oauth-browser",
        cmd: "claude",
        args: ["auth", "login"],
        url: "https://claude.ai/",
        plainEnglishStep:
          "Your browser will open to Claude. Sign in with your normal Claude account (no API key needed).",
      };
    case "codex":
      return {
        mode: "oauth-browser",
        cmd: "codex",
        args: ["login"],
        url: "https://chatgpt.com/",
        plainEnglishStep:
          "Your browser will open to ChatGPT. Sign in with your normal ChatGPT Plus/Pro/Team account (no API key needed).",
      };
    case "gemini":
      return {
        mode: "oauth-browser",
        cmd: "gemini",
        args: [],
        url: "https://gemini.google.com/",
        plainEnglishStep:
          "Sign in with your Google account when Gemini opens in your browser (no API key needed).",
      };
  }
}

export function inspectTargetReadiness(
  target: SetupTargetId,
  opts?: { repoDir?: string; platform?: NodeJS.Platform },
): TargetReadinessStatus {
  const platform = opts?.platform ?? process.platform;
  const envVars = loadCombinedEnvKeys(opts?.repoDir);
  const installPlan = resolveInstallPlan(target, { platform });
  const signInPlan = resolveSignInPlan(target);

  const meta: Record<
    SetupTargetId,
    {
      label: string;
      category: "cloud" | "ai";
      bin: string;
      freeTierSummary: string;
      kidFriendlyExplanation: string;
      checkAuth: () => boolean;
    }
  > = {
    cloudflare: {
      label: "Cloudflare ($0 Free Tier, Zero Install)",
      category: "cloud",
      bin: "wrangler",
      freeTierSummary: "$0.00/mo Free Tier (R2 storage + Zero-Trust login for up to 50 teammates)",
      kidFriendlyExplanation:
        "Cloudflare gives your agent a free $0 home on the internet with zero software to install on your computer.",
      checkAuth: () =>
        Boolean(envVars.CLOUDFLARE_API_TOKEN) ||
        (isBinaryAvailable("wrangler", platform) && tryExecQuiet("wrangler", ["whoami"]).ok),
    },
    gcp: {
      label: "Google Cloud ($0 Always-Free VM)",
      category: "cloud",
      bin: "gcloud",
      freeTierSummary: "$0.00/mo Always-Free e2-micro computer in us-east1",
      kidFriendlyExplanation:
        "Google Cloud gives your agent a tiny $0 computer that stays awake 24/7 even when your laptop is closed.",
      checkAuth: () => {
        if (!isBinaryAvailable("gcloud", platform)) return false;
        const r = tryExecQuiet("gcloud", ["auth", "list", "--filter=status:ACTIVE", "--format=value(account)"]);
        return r.ok && Boolean(r.stdout);
      },
    },
    aws: {
      label: "AWS Lightsail ($0 First 90 Days)",
      category: "cloud",
      bin: "aws",
      freeTierSummary: "$0.00/mo for 90 days on micro_3_0 ($5.00/mo after)",
      kidFriendlyExplanation:
        "AWS Lightsail runs your agent on an Amazon cloud computer that is free for the first 3 months.",
      checkAuth: () =>
        Boolean(envVars.AWS_ACCESS_KEY_ID && envVars.AWS_SECRET_ACCESS_KEY) ||
        (isBinaryAvailable("aws", platform) && tryExecQuiet("aws", ["sts", "get-caller-identity"]).ok),
    },
    azure: {
      label: "Microsoft Azure ($0 12-Month Free VM)",
      category: "cloud",
      bin: "az",
      freeTierSummary: "$0.00/mo for 12 months on Standard_B1s",
      kidFriendlyExplanation:
        "Microsoft Azure runs your agent on a Microsoft cloud computer using your Microsoft sign-in.",
      checkAuth: () => isBinaryAvailable("az", platform) && tryExecQuiet("az", ["account", "show"]).ok,
    },
    digitalocean: {
      label: "DigitalOcean ($6/mo Droplet)",
      category: "cloud",
      bin: "doctl",
      freeTierSummary: "$6.00/mo server (can hold 3 to 5 agents at $0 extra each)",
      kidFriendlyExplanation:
        "DigitalOcean gives you a simple $6/month cloud computer that can run several agents together.",
      checkAuth: () =>
        Boolean(envVars.DIGITALOCEAN_ACCESS_TOKEN || envVars.DO_API_TOKEN) ||
        (isBinaryAvailable("doctl", platform) && tryExecQuiet("doctl", ["account", "get"]).ok),
    },
    linode: {
      label: "Linode / Akamai ($5/mo Nanode)",
      category: "cloud",
      bin: "linode-cli",
      freeTierSummary: "$5.00/mo server ($0 extra for additional co-hosted agents)",
      kidFriendlyExplanation: "Linode runs your agent 24/7 on a simple $5/month cloud server.",
      checkAuth: () => Boolean(envVars.LINODE_CLI_TOKEN || envVars.LINODE_TOKEN),
    },
    fly: {
      label: "Fly.io (~$3.19/mo Machine)",
      category: "cloud",
      bin: "flyctl",
      freeTierSummary: "~$3.19/mo lightweight cloud container",
      kidFriendlyExplanation: "Fly.io runs your agent inside a tiny ~$3/month cloud box.",
      checkAuth: () =>
        Boolean(envVars.FLY_API_TOKEN) ||
        (isBinaryAvailable("flyctl", platform) && tryExecQuiet("flyctl", ["auth", "whoami"]).ok),
    },
    hetzner: {
      label: "Hetzner Cloud (~$4.50/mo 4 GB VM)",
      category: "cloud",
      bin: "hcloud",
      freeTierSummary: "~$4.50/mo 4 GB RAM server (fits free open-weight AI models)",
      kidFriendlyExplanation:
        "Hetzner gives you a roomy 4 GB cloud server that can even run free open-source AI models by itself.",
      checkAuth: () => Boolean(envVars.HCLOUD_TOKEN),
    },
    docker: {
      label: "Docker (Run on Any Existing Computer)",
      category: "cloud",
      bin: "docker",
      freeTierSummary: "$0.00/mo on your own computer, home server, Railway, or Coolify",
      kidFriendlyExplanation: "Docker runs your agent inside a neat isolated box on any computer you already own.",
      checkAuth: () => isBinaryAvailable("docker", platform) && tryExecQuiet("docker", ["info"], 4_000).ok,
    },
    ollama: {
      label: "Ollama (Free Open-Source AI Models)",
      category: "ai",
      bin: "ollama",
      freeTierSummary: "$0.00/mo AI models with no subscription or login needed",
      kidFriendlyExplanation:
        "Ollama lets your agent think using free open-source AI brains with zero monthly AI subscription.",
      checkAuth: () => isBinaryAvailable("ollama", platform),
    },
    claude: {
      label: "Claude Subscription",
      category: "ai",
      bin: "claude",
      freeTierSummary: "$0.00 extra token bills (uses your normal Claude login)",
      kidFriendlyExplanation:
        "Connects the Claude account you already use in your browser so you never pay extra API token bills.",
      checkAuth: () => {
        if (!isBinaryAvailable("claude", platform)) return false;
        const r = tryExecQuiet("claude", ["auth", "status"]);
        return r.ok && !/not logged in|unauthenticated|loggedIn":\s*false/i.test(`${r.stdout} ${r.stderr}`);
      },
    },
    codex: {
      label: "ChatGPT Codex Subscription",
      category: "ai",
      bin: "codex",
      freeTierSummary: "$0.00 extra token bills (uses your normal ChatGPT login)",
      kidFriendlyExplanation:
        "Connects the ChatGPT account you already pay for so your cloud agent never charges per-token API fees.",
      checkAuth: () => {
        const authJson = path.join(process.env.HOME ?? "", ".codex", "auth.json");
        return isBinaryAvailable("codex", platform) && fs.existsSync(authJson);
      },
    },
    gemini: {
      label: "Google Gemini Subscription",
      category: "ai",
      bin: "gemini",
      freeTierSummary: "$0.00 extra token bills (uses your Google account)",
      kidFriendlyExplanation: "Connects your Google Gemini account via regular Google sign-in.",
      checkAuth: () => {
        const creds = path.join(process.env.HOME ?? "", ".gemini", "oauth_creds.json");
        return isBinaryAvailable("gemini", platform) && fs.existsSync(creds);
      },
    },
  };

  const entry = meta[target];
  const zeroInstall = target === "cloudflare" && isBinaryAvailable("npx", platform);
  const installed = zeroInstall || isBinaryAvailable(entry.bin, platform);
  const authenticated = entry.checkAuth();

  return {
    target,
    label: entry.label,
    category: entry.category,
    installed,
    authenticated,
    zeroInstallAvailable: zeroInstall,
    freeTierSummary: entry.freeTierSummary,
    kidFriendlyExplanation: entry.kidFriendlyExplanation,
    installPlan,
    signInPlan,
  };
}

export function inspectComputerReadiness(opts?: {
  repoDir?: string;
  platform?: NodeJS.Platform;
}): ComputerReadinessSummary {
  const allTargets: SetupTargetId[] = [
    "cloudflare",
    "gcp",
    "aws",
    "azure",
    "digitalocean",
    "linode",
    "fly",
    "hetzner",
    "docker",
    "claude",
    "codex",
    "gemini",
    "ollama",
  ];
  const targets = allTargets.map((t) => inspectTargetReadiness(t, opts));
  const signedInAi = targets.filter((t) => t.category === "ai" && t.authenticated).map((t) => t.target);
  const readyClouds = targets.filter((t) => t.category === "cloud" && t.authenticated).map((t) => t.target);

  const aiPart =
    signedInAi.length > 0
      ? `Your AI account (${signedInAi.join(", ")}) is already signed in.`
      : "No AI account is signed in yet, or I can install free Ollama models for $0.";
  const cloudPart =
    readyClouds.length > 0
      ? `Your cloud account (${readyClouds.join(", ")}) is ready.`
      : "You don't need GitHub or any developer tools: I can connect Cloudflare ($0, nothing to install) or install Google Cloud / Azure / AWS for you and open a browser sign-in button.";

  return {
    platform: opts?.platform ?? process.platform,
    githubAccountRequired: false,
    githubCliRequired: false,
    gitRequired: false,
    easiestZeroInstallCloud: "cloudflare",
    plainEnglishOverview: `${aiPart} ${cloudPart}`,
    targets,
  };
}

function savePrivateTokenToSecretsEnv(repoDir: string, envKey: string, tokenValue: string): string {
  const secretsPath = path.join(repoDir, ".secrets.env");
  const existing = fs.existsSync(secretsPath) ? fs.readFileSync(secretsPath, "utf8") : "";
  const cleanVal = tokenValue.trim().replace(/[\r\n"]/g, "");
  const line = `${envKey}="${cleanVal}"`;
  const re = new RegExp(`^#?\\s*${envKey}=.*$`, "m");
  const updated = re.test(existing)
    ? existing.replace(re, line)
    : `${existing.trimEnd()}\n${line}\n`.trimStart();
  fs.writeFileSync(secretsPath, updated, { encoding: "utf8", mode: 0o600 });
  try {
    fs.chmodSync(secretsPath, 0o600);
  } catch {
    // Ignore on filesystems without POSIX chmod
  }
  return secretsPath;
}

export interface PrepareComputerResult {
  status: "ready" | "installed" | "browser_opened" | "token_saved" | "manual_download_opened";
  target: SetupTargetId;
  installed: boolean;
  authenticated: boolean;
  plainEnglishMessage: string;
  browserUrlOpened?: string;
}

/**
 * Performs 1-step automatic tool installation, browser OAuth sign-in launch, or private token saving
 * so non-technical users never have to run terminal commands or install `gh` / cloud CLIs manually.
 */
export function runGuidedSetupAction(opts: {
  targetRaw: string;
  action: "check" | "install" | "sign_in" | "install_and_sign_in" | "save_token";
  repoDir?: string;
  tokenValue?: string;
  dryRun?: boolean;
}): PrepareComputerResult {
  const target = normalizeSetupTarget(opts.targetRaw);
  const current = inspectTargetReadiness(target, { repoDir: opts.repoDir });

  if (opts.action === "check") {
    const nextHint = current.authenticated
      ? `${current.label} is already installed and signed in!`
      : !current.installed
        ? `${current.kidFriendlyExplanation} ${current.installPlan.plainEnglishStep}`
        : `${current.kidFriendlyExplanation} ${current.signInPlan.plainEnglishStep}`;
    return {
      status: "ready",
      target,
      installed: current.installed,
      authenticated: current.authenticated,
      plainEnglishMessage: nextHint,
    };
  }

  if (opts.action === "save_token") {
    const envVar = current.signInPlan.requiredSecretEnvVar;
    if (!envVar || !opts.tokenValue?.trim()) {
      throw new Error(`Provide a non-empty token to save for ${current.label}.`);
    }
    const baseDir = opts.repoDir ?? process.cwd();
    if (!opts.dryRun) {
      savePrivateTokenToSecretsEnv(baseDir, envVar, opts.tokenValue);
    }
    return {
      status: "token_saved",
      target,
      installed: current.installed,
      authenticated: true,
      plainEnglishMessage: `Saved your ${current.label} key privately in .secrets.env (locked to your user account and never shown in logs).`,
    };
  }

  let installedNow = current.installed;
  if ((opts.action === "install" || opts.action === "install_and_sign_in") && !installedNow) {
    if (current.installPlan.supported && current.installPlan.cmd && current.installPlan.args) {
      if (!opts.dryRun) {
        try {
          execFileSync(current.installPlan.cmd, current.installPlan.args, {
            stdio: ["ignore", "pipe", "pipe"],
            timeout: 180_000,
          });
          installedNow = true;
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          openBrowserUrlBestEffort(current.installPlan.downloadUrl);
          return {
            status: "manual_download_opened",
            target,
            installed: false,
            authenticated: false,
            browserUrlOpened: current.installPlan.downloadUrl,
            plainEnglishMessage: `Automatic install hit a permission prompt (${scrubSecrets(msg).slice(0, 120)}), so I opened the official 1-click installer in your browser: ${current.installPlan.downloadUrl} (or pick Cloudflare for $0 with zero install).`,
          };
        }
      } else {
        installedNow = true;
      }
    } else {
      if (!opts.dryRun) {
        openBrowserUrlBestEffort(current.installPlan.downloadUrl);
      }
      return {
        status: "manual_download_opened",
        target,
        installed: false,
        authenticated: false,
        browserUrlOpened: current.installPlan.downloadUrl,
        plainEnglishMessage: current.installPlan.plainEnglishStep,
      };
    }

    if (opts.action === "install") {
      return {
        status: "installed",
        target,
        installed: installedNow,
        authenticated: current.authenticated,
        plainEnglishMessage: `Installed ${current.label}! Next: ${current.signInPlan.plainEnglishStep}`,
      };
    }
  }

  // Launch non-blocking browser OAuth flow or open the exact token page in the user's browser
  if (opts.action === "sign_in" || opts.action === "install_and_sign_in") {
    if (!opts.dryRun) {
      if (current.signInPlan.mode === "oauth-browser" && current.signInPlan.cmd) {
        try {
          const child = spawn(current.signInPlan.cmd, current.signInPlan.args ?? [], {
            detached: true,
            stdio: "ignore",
          });
          child.unref();
        } catch {
          openBrowserUrlBestEffort(current.signInPlan.url);
        }
      } else {
        openBrowserUrlBestEffort(current.signInPlan.url);
      }
    }
    return {
      status: "browser_opened",
      target,
      installed: installedNow,
      authenticated: current.authenticated,
      browserUrlOpened: current.signInPlan.url,
      plainEnglishMessage: current.signInPlan.plainEnglishStep,
    };
  }

  return {
    status: "ready",
    target,
    installed: installedNow,
    authenticated: current.authenticated,
    plainEnglishMessage: current.signInPlan.plainEnglishStep,
  };
}
