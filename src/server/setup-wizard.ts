import fs from "node:fs";
import path from "node:path";
import { loadConnectorsConfig } from "../agent/connectors.ts";
import { escapeHtml } from "../agent/report.ts";
import { parseEnvFileContent } from "../config.ts";
import type { PreflightReport } from "../onboarding/cloud-ops.ts";
import { estimateAgentInfraCost } from "../onboarding/cost.ts";
import { parseHumanSchedule, SCHEDULE_PRESETS } from "../onboarding/schedule.ts";
import { detectCustomArtifact } from "./artifact-host.ts";

const COMMON_TIMEZONES = [
  "America/New_York",
  "America/Chicago",
  "America/Denver",
  "America/Los_Angeles",
  "UTC",
  "Europe/London",
  "Europe/Berlin",
  "Asia/Tokyo",
  "Australia/Sydney",
];

function statusBadge(ok: boolean, yesLabel: string, noLabel: string): string {
  const cls = ok ? "badge badge-ok" : "badge badge-warn";
  const prefix = ok ? "Ready: " : "Action needed: ";
  return `<span class="${cls}">${escapeHtml(prefix + (ok ? yesLabel : noLabel))}</span>`;
}

export function renderSetupWizardPage(opts: {
  repoDir: string;
  preflight: PreflightReport;
  flashMessage?: string;
  errorMessage?: string;
}): string {
  const { repoDir, preflight, flashMessage, errorMessage } = opts;

  const configPath = path.join(repoDir, "agent.config.env");
  const templatePath = path.join(repoDir, "agent.config.env.example");
  const rawConfig = fs.existsSync(configPath)
    ? fs.readFileSync(configPath, "utf8")
    : fs.existsSync(templatePath)
      ? fs.readFileSync(templatePath, "utf8")
      : "";
  const cfg = parseEnvFileContent(rawConfig);

  const rubricPath = path.join(repoDir, "agent", "RUBRIC.md");
  const rubricText = fs.existsSync(rubricPath) ? fs.readFileSync(rubricPath, "utf8") : "";
  const connCfg = loadConnectorsConfig(repoDir);
  const customArtifact = detectCustomArtifact(repoDir);
  const costPreview = estimateAgentInfraCost(repoDir);
  const activeConnectorBadges = [
    ...connCfg.sources.map((s) => `${s.type} (${s.id})`),
    ...connCfg.notifications.map((n) => `notify:${n.type}`),
    ...(connCfg.mcpServers ?? []).map((m) => `mcp:${m}`),
  ];

  const currentName = cfg.AGENT_NAME || "My Autonomous Agent";
  const currentCli =
    cfg.AGENT_CLI ||
    (preflight.claudeAuthenticated
      ? "claude"
      : preflight.codexAuthenticated
        ? "codex"
        : preflight.geminiAuthenticated
          ? "gemini"
          : "mock");
  const currentMode = cfg.AGENT_MODE || "hybrid";
  const currentSelfImprove = cfg.AGENT_SELF_IMPROVE_MODE || "propose";
  const currentFallbackChain = cfg.AGENT_FALLBACK_CLIS || "";
  const currentQuotaPolicy = cfg.AGENT_QUOTA_POLICY === "pause" ? "pause" : "automatic";
  const currentTimezone = cfg.AGENT_TIMEZONE || "America/New_York";
  const currentSchedule = cfg.AGENT_SCHEDULE || "weekdays at 8:00am";
  const currentUiEnabled = (cfg.UI_ENABLED ?? "true").toLowerCase() !== "false";
  const currentEmails =
    cfg.UI_ADMIN_EMAILS && cfg.UI_ADMIN_EMAILS !== "you@example.com"
      ? cfg.UI_ADMIN_EMAILS
      : preflight.gcloudAccount ?? "";
  const currentProject =
    cfg.GCP_PROJECT_ID && cfg.GCP_PROJECT_ID !== "your-gcp-project-id"
      ? cfg.GCP_PROJECT_ID
      : preflight.gcpProjects[0]?.projectId ?? "";

  let schedulePreview = "";
  try {
    schedulePreview = parseHumanSchedule(currentSchedule, currentTimezone).humanSummary;
  } catch {
    schedulePreview = currentSchedule;
  }

  const projectOptions = preflight.gcpProjects
    .map(
      (p) =>
        `<option value="${escapeHtml(p.projectId)}" ${p.projectId === currentProject ? "selected" : ""}>${escapeHtml(
          `${p.name} (${p.projectId})`,
        )}</option>`,
    )
    .join("");

  return `<!doctype html>
<html lang="en" data-theme="light">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Setup Studio: LiftOff by TNT Growth</title>
  <script>
    (function () {
      try {
        var saved = localStorage.getItem("liftoff-theme");
        var prefersDark = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
        var theme = saved === "dark" || saved === "light" ? saved : (prefersDark ? "dark" : "light");
        document.documentElement.setAttribute("data-theme", theme);
      } catch (e) {}
    })();
  </script>
  <style>
    :root {
      --bg-canvas: #f4f3f0;
      --bg-surface: #ffffff;
      --bg-subtle: #ebe9e4;
      --bg-inverse: #0d0d0c;
      --bg-inverse-elevated: #191818;
      --text-primary: #191818;
      --text-secondary: #4a4742;
      --text-inverse: #f4f3f0;
      --text-inverse-muted: #bdb9b1;
      --accent: #ec5327;
      --accent-text: #b83511;
      --on-accent: #0d0d0c;
      --border-subtle: #d8d5ce;
      --border-control: #75716a;
      --focus-ring: #b83511;
      --ok-bg: #dcfce7;
      --ok-fg: #14532d;
      --ok-border: #15803d;
      --warn-bg: #ffedd5;
      --warn-fg: #7c2d12;
      --warn-border: #c2410c;
      --err-bg: #fee2e2;
      --err-fg: #991b1b;
      --err-border: #b91c1c;
      --font-display: "Oswald", "Arial Narrow", "Helvetica Neue", sans-serif;
      --font-sans: "Plus Jakarta Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      --font-mono: ui-monospace, "SFMono-Regular", Menlo, Monaco, Consolas, monospace;
      --radius-input: 4px;
      --radius-button: 6px;
      --radius-card: 8px;
    }

    [data-theme="dark"] {
      --bg-canvas: #0d0d0c;
      --bg-surface: #191818;
      --bg-subtle: #242220;
      --bg-inverse: #f4f3f0;
      --bg-inverse-elevated: #ffffff;
      --text-primary: #f4f3f0;
      --text-secondary: #bdb9b1;
      --text-inverse: #0d0d0c;
      --text-inverse-muted: #4a4742;
      --accent: #ec5327;
      --accent-text: #ff7a52;
      --on-accent: #0d0d0c;
      --border-subtle: #2e2c29;
      --border-control: #8c877e;
      --focus-ring: #ff7a52;
      --ok-bg: #14261c;
      --ok-fg: #86efac;
      --ok-border: #22c55e;
      --warn-bg: #291811;
      --warn-fg: #fdba74;
      --warn-border: #f97316;
      --err-bg: #2b1414;
      --err-fg: #fca5a5;
      --err-border: #ef4444;
    }

    *, *::before, *::after { box-sizing: border-box; }

    body {
      margin: 0;
      font-family: var(--font-sans);
      background: var(--bg-canvas);
      color: var(--text-primary);
      line-height: 1.55;
      font-size: 1rem;
    }

    a[href], button:not(:disabled), summary, select:not(:disabled), input[type="checkbox"]:not(:disabled), label[for] {
      cursor: pointer;
    }
    button:disabled, input:disabled, select:disabled, textarea:disabled {
      cursor: not-allowed;
      opacity: 0.6;
    }

    :focus-visible {
      outline: 2px solid var(--focus-ring);
      outline-offset: 2px;
    }

    .skip-link {
      position: absolute;
      left: -9999px;
      top: 8px;
      z-index: 100;
      background: var(--accent);
      color: var(--on-accent);
      padding: 10px 16px;
      border-radius: var(--radius-button);
      font-weight: 700;
      text-decoration: none;
    }
    .skip-link:focus { left: 12px; }

    header.site-header {
      background: #0d0d0c;
      color: #f4f3f0;
      border-bottom: 2px solid var(--accent);
      padding: 12px 20px;
    }
    .header-inner {
      max-width: 1180px;
      margin: 0 auto;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
    }
    .brand {
      display: flex;
      align-items: baseline;
      gap: 10px;
    }
    .brand-mark {
      font-family: var(--font-display);
      font-size: 1.35rem;
      font-weight: 700;
      letter-spacing: 0.03em;
      text-transform: uppercase;
      color: #f4f3f0;
    }
    .brand-sub {
      font-size: 0.85rem;
      color: #bdb9b1;
    }
    .header-actions {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 10px;
    }
    .header-link {
      color: #f4f3f0;
      text-decoration: underline;
      text-underline-offset: 3px;
      font-size: 0.9rem;
      font-weight: 600;
      min-height: 44px;
      display: inline-flex;
      align-items: center;
      padding: 0 10px;
    }
    .header-link:hover { color: #ff7a52; }

    .theme-btn {
      min-height: 44px;
      padding: 8px 14px;
      border-radius: var(--radius-button);
      border: 1px solid #8c877e;
      background: #191818;
      color: #f4f3f0;
      font: inherit;
      font-size: 0.875rem;
      font-weight: 600;
    }
    .theme-btn:hover { border-color: #f4f3f0; background: #262422; }
    .theme-btn:active { transform: translateY(1px); }

    nav.step-nav {
      background: var(--bg-surface);
      border-bottom: 1px solid var(--border-subtle);
    }
    .step-nav-inner {
      max-width: 1180px;
      margin: 0 auto;
      padding: 6px 20px;
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
    }
    .step-nav a {
      min-height: 44px;
      padding: 8px 12px;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      color: var(--text-primary);
      text-decoration: none;
      font-size: 0.875rem;
      font-weight: 600;
      border-radius: var(--radius-button);
    }
    .step-nav a:hover { background: var(--bg-subtle); }
    .step-num {
      font-family: var(--font-mono);
      font-size: 0.78rem;
      color: var(--accent-text);
      font-weight: 700;
    }

    .shell {
      max-width: 1180px;
      margin: 0 auto;
      padding: 24px 16px 56px;
      display: grid;
      grid-template-columns: 1fr;
      gap: 24px;
    }

    @media (min-width: 960px) {
      .shell {
        padding: 36px 24px 72px;
        grid-template-columns: minmax(280px, 340px) minmax(0, 1fr);
        align-items: start;
      }
      .rail {
        position: sticky;
        top: 16px;
      }
    }

    .intro { margin-bottom: 18px; }
    h1 {
      font-family: var(--font-display);
      font-size: clamp(1.75rem, 3.2vw, 2.5rem);
      line-height: 1.1;
      margin: 0 0 10px;
      letter-spacing: -0.01em;
      text-transform: uppercase;
    }
    .lead {
      margin: 0;
      color: var(--text-secondary);
      font-size: 1rem;
      max-width: 64ch;
    }

    .section-block {
      background: var(--bg-surface);
      border: 1px solid var(--border-subtle);
      border-radius: var(--radius-card);
      padding: 20px;
      margin-bottom: 20px;
    }
    .section-block.focal {
      border-top: 3px solid var(--accent);
    }
    @media (min-width: 640px) {
      .section-block { padding: 26px 28px; }
    }

    .sec-head {
      display: flex;
      align-items: baseline;
      gap: 10px;
      margin: 0 0 8px;
    }
    .sec-idx {
      font-family: var(--font-mono);
      font-size: 0.85rem;
      font-weight: 700;
      color: var(--accent-text);
    }
    h2 {
      margin: 0;
      font-size: clamp(1.15rem, 2vw, 1.35rem);
      line-height: 1.25;
    }
    .sec-desc {
      margin: 0 0 18px;
      color: var(--text-secondary);
      font-size: 0.94rem;
    }

    .check-list {
      list-style: none;
      padding: 0;
      margin: 0;
    }
    .check-row {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: center;
      gap: 8px;
      padding: 10px 0;
      border-bottom: 1px solid var(--border-subtle);
      font-size: 0.9rem;
    }
    .check-row:last-child { border-bottom: none; }

    .badge {
      display: inline-block;
      padding: 4px 10px;
      border-radius: var(--radius-input);
      font-size: 0.8rem;
      font-weight: 700;
      border: 1px solid transparent;
    }
    .badge-ok {
      background: var(--ok-bg);
      color: var(--ok-fg);
      border-color: var(--ok-border);
    }
    .badge-warn {
      background: var(--warn-bg);
      color: var(--warn-fg);
      border-color: var(--warn-border);
    }

    .cost-strip {
      margin-top: 16px;
      padding-top: 14px;
      border-top: 1px solid var(--border-subtle);
      font-size: 0.88rem;
      color: var(--text-secondary);
    }
    .cost-strip strong { color: var(--text-primary); }

    .grid-2 {
      display: grid;
      grid-template-columns: 1fr;
      gap: 16px;
    }
    @media (min-width: 640px) {
      .grid-2 { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    }

    .field {
      display: flex;
      flex-direction: column;
      gap: 6px;
      margin-bottom: 16px;
    }
    .field label {
      font-size: 0.9rem;
      font-weight: 700;
      color: var(--text-primary);
    }
    .hint {
      font-size: 0.82rem;
      color: var(--text-secondary);
    }

    input[type="text"], input[type="email"], input[type="url"], select, textarea {
      font: inherit;
      font-size: 0.95rem;
      min-height: 44px;
      padding: 10px 12px;
      border: 1px solid var(--border-control);
      border-radius: var(--radius-input);
      background: var(--bg-canvas);
      color: var(--text-primary);
      width: 100%;
    }
    textarea { min-height: 132px; resize: vertical; }
    input:hover, select:hover, textarea:hover { border-color: var(--text-primary); }

    .inline-form {
      display: grid;
      grid-template-columns: 1fr;
      gap: 12px;
      align-items: end;
    }
    @media (min-width: 640px) {
      .inline-form { grid-template-columns: minmax(0, 1fr) auto; }
      .inline-form-3 { grid-template-columns: minmax(0, 1.2fr) minmax(0, 1fr) auto; }
    }
    .inline-form .field { margin-bottom: 0; }

    .btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-height: 44px;
      padding: 10px 18px;
      border-radius: var(--radius-button);
      font: inherit;
      font-size: 0.92rem;
      font-weight: 700;
      text-decoration: none;
      border: 1px solid transparent;
      white-space: nowrap;
    }
    .btn-accent {
      background: var(--accent);
      color: var(--on-accent);
      border-color: var(--on-accent);
    }
    .btn-accent:hover { filter: brightness(0.93); }
    .btn-accent:active { transform: translateY(1px); }

    .btn-primary {
      background: var(--bg-inverse);
      color: var(--text-inverse);
      border-color: var(--bg-inverse);
    }
    .btn-primary:hover { opacity: 0.88; }
    .btn-primary:active { transform: translateY(1px); }

    .btn-outline {
      background: var(--bg-surface);
      color: var(--text-primary);
      border-color: var(--border-control);
    }
    .btn-outline:hover { background: var(--bg-subtle); border-color: var(--text-primary); }
    .btn-outline:active { transform: translateY(1px); }

    .checkbox-row {
      display: flex;
      align-items: flex-start;
      gap: 10px;
      min-height: 44px;
      padding: 8px 0;
      font-size: 0.93rem;
      font-weight: 600;
    }
    .checkbox-row input[type="checkbox"] {
      width: 20px;
      height: 20px;
      margin-top: 2px;
      accent-color: var(--accent);
      flex-shrink: 0;
    }

    .status-banner {
      padding: 14px 16px;
      border-radius: var(--radius-card);
      margin-bottom: 20px;
      font-size: 0.93rem;
      font-weight: 600;
      border: 1px solid;
    }
    .status-ok {
      background: var(--ok-bg);
      color: var(--ok-fg);
      border-color: var(--ok-border);
    }
    .status-err {
      background: var(--err-bg);
      color: var(--err-fg);
      border-color: var(--err-border);
    }
    .status-ok a { color: inherit; font-weight: 700; margin-left: 8px; }

    .empty-note, .active-list {
      padding: 12px 14px;
      border-radius: var(--radius-input);
      background: var(--bg-canvas);
      border: 1px solid var(--border-subtle);
      font-size: 0.88rem;
      color: var(--text-secondary);
      margin-bottom: 16px;
    }
    .active-list strong { color: var(--text-primary); }

    details.fallback-box {
      margin-top: 12px;
      border-top: 1px solid var(--border-subtle);
      padding-top: 10px;
    }
    details.fallback-box summary {
      min-height: 44px;
      display: inline-flex;
      align-items: center;
      font-size: 0.88rem;
      font-weight: 700;
      color: var(--text-primary);
    }

    pre.code-block {
      background: #0d0d0c;
      color: #f4f3f0;
      border: 1px solid #2e2c29;
      padding: 14px 16px;
      border-radius: var(--radius-input);
      font-family: var(--font-mono);
      font-size: 0.88rem;
      overflow-x: auto;
      margin: 8px 0 0;
    }

    .action-bar {
      display: flex;
      flex-wrap: wrap;
      gap: 12px;
      align-items: center;
    }

    .live-region {
      margin-top: 10px;
      font-size: 0.88rem;
      font-weight: 600;
      color: var(--accent-text);
      min-height: 1.4em;
    }

    footer.site-footer {
      max-width: 1180px;
      margin: 0 auto;
      padding: 18px 20px 36px;
      border-top: 1px solid var(--border-subtle);
      font-size: 0.85rem;
      color: var(--text-secondary);
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      gap: 10px;
    }

    @media (prefers-reduced-motion: reduce) {
      *, *::before, *::after {
        transition: none !important;
        animation: none !important;
      }
    }
  </style>
</head>
<body>
  <a class="skip-link" href="#main-content">Skip to main content</a>

  <header class="site-header">
    <div class="header-inner">
      <div class="brand">
        <span class="brand-mark">LiftOff</span>
        <span class="brand-sub">by TNT Growth / Local Setup Studio (Optional)</span>
      </div>
      <div class="header-actions">
        <a class="header-link" href="/">Open Dashboard Preview</a>
        <a class="header-link" href="/agents">Agents &amp; Cost</a>
        <button type="button" class="theme-btn" id="theme-toggle" aria-pressed="false">Switch to Dark Theme</button>
      </div>
    </div>
  </header>

  <nav class="step-nav" aria-label="Setup steps">
    <div class="step-nav-inner">
      <a href="#step-readiness"><span class="step-num">01</span> Readiness</a>
      <a href="#step-import"><span class="step-num">02</span> Import or Replicate</a>
      <a href="#step-connectors"><span class="step-num">03</span> Connectors</a>
      <a href="#step-settings"><span class="step-num">04</span> Schedule &amp; Failover</a>
      <a href="#step-launch"><span class="step-num">05</span> Test &amp; Deploy</a>
    </div>
  </nav>

  <main id="main-content" class="shell">
    <aside class="rail" id="step-readiness" aria-labelledby="heading-readiness">
      <section class="section-block">
        <div class="sec-head">
          <span class="sec-idx">01</span>
          <h2 id="heading-readiness">Readiness &amp; Billing</h2>
        </div>
        <p class="sec-desc">Detected local sign-ins on this machine. Per-token API keys stay stripped at runtime unless explicitly enabled.</p>
        <ul class="check-list">
          <li class="check-row">
            <span><strong>Claude</strong> (<code>claude</code>)</span>
            ${statusBadge(preflight.claudeAuthenticated, "Signed in", "Not signed in")}
          </li>
          <li class="check-row">
            <span><strong>ChatGPT Codex</strong> (<code>codex</code>)</span>
            ${statusBadge(preflight.codexAuthenticated, "Signed in", "Not signed in")}
          </li>
          <li class="check-row">
            <span><strong>Google Gemini</strong> (<code>gemini</code>)</span>
            ${statusBadge(preflight.geminiAuthenticated, "Signed in", "Not signed in")}
          </li>
          <li class="check-row">
            <span><strong>GitHub CLI</strong> (<code>gh</code>)</span>
            ${statusBadge(
              preflight.ghAuthenticated,
              preflight.ghAccount ?? "Connected",
              preflight.ghInstalled ? "Run gh auth login" : "Optional",
            )}
          </li>
          <li class="check-row">
            <span><strong>Google Cloud</strong> (<code>gcloud</code>)</span>
            ${statusBadge(
              preflight.gcloudAuthenticated,
              preflight.gcloudAccount ?? "Connected",
              preflight.gcloudInstalled ? "Run gcloud auth login" : "Optional (GCP only)",
            )}
          </li>
        </ul>
        <div class="cost-strip">
          <div><strong>Estimated Server Cost (${escapeHtml(costPreview.platformLabel)}):</strong> $${costPreview.standaloneMonthlyUsd.toFixed(2)}/mo</div>
          <div><strong>AI Token Billing:</strong> $0.00/mo (subscription or open-source model)</div>
        </div>
      </section>
    </aside>

    <div class="workspace-col">
      <div class="intro">
        <h1>Move Your Agent to the Cloud</h1>
        <p class="lead">Configure your agent visually below, or skip this page entirely and ask Claude Desktop, Claude Code, or Codex in plain English.</p>
      </div>

      ${
        flashMessage
          ? `<div class="status-banner status-ok" role="status">${escapeHtml(flashMessage)} <a href="/">Open Dashboard</a></div>`
          : ""
      }
      ${
        errorMessage
          ? `<div class="status-banner status-err" role="alert">${escapeHtml(errorMessage)}</div>`
          : ""
      }

      <section class="section-block focal" id="step-settings" aria-labelledby="heading-settings">
        <div class="sec-head">
          <span class="sec-idx">04</span>
          <h2 id="heading-settings">Schedule, Model &amp; Multi-Account Bounce-Back</h2>
        </div>
        <p class="sec-desc">Writes directly to <code>agent.config.env</code> and <code>agent/RUBRIC.md</code>.</p>

        <form method="POST" action="/setup/save" data-busy-label="Saving agent settings...">
          <div class="grid-2">
            <div class="field">
              <label for="agent-name-input">Agent Name</label>
              <span class="hint">Displayed in your dashboard header and outbound alerts</span>
              <input id="agent-name-input" type="text" name="agent_name" value="${escapeHtml(currentName)}" required />
            </div>

            <div class="field">
              <label for="cli-select">Primary Subscription or Open-Source Engine</label>
              <span class="hint">Flat-rate browser subscription or self-hosted model</span>
              <select id="cli-select" name="cli">
                <option value="claude" ${currentCli === "claude" ? "selected" : ""}>Claude Subscription (Pro / Max / Team)</option>
                <option value="codex" ${currentCli === "codex" ? "selected" : ""}>ChatGPT Codex Subscription (Plus / Pro / Team)</option>
                <option value="gemini" ${currentCli === "gemini" ? "selected" : ""}>Google Gemini Subscription (Workspace / AI Pro)</option>
                <option value="ollama" ${currentCli === "ollama" ? "selected" : ""}>Ollama Open-Source (Llama, Qwen, DeepSeek, Mistral)</option>
                <option value="openai-compat" ${currentCli === "openai-compat" ? "selected" : ""}>OpenAI-Compatible Server (vLLM, LM Studio, llama.cpp)</option>
                <option value="opencode" ${currentCli === "opencode" ? "selected" : ""}>OpenCode CLI</option>
                <option value="mock" ${currentCli === "mock" ? "selected" : ""}>Offline Practice Mock (No login required)</option>
              </select>
            </div>
          </div>

          <div class="grid-2">
            <div class="field">
              <label for="schedule-preset-select">Schedule Preset</label>
              <span class="hint">Fills the schedule field, or type any plain-English schedule</span>
              <select id="schedule-preset-select" onchange="if(this.value) document.getElementById('schedule-input').value = this.value;">
                <option value="">Choose a preset (optional)</option>
                ${SCHEDULE_PRESETS.map(
                  (p) => `<option value="${escapeHtml(p.expression)}">${escapeHtml(p.label)}</option>`,
                ).join("")}
              </select>
            </div>

            <div class="field">
              <label for="schedule-input">Run Schedule (Plain English)</label>
              <span class="hint">Resolved: ${escapeHtml(schedulePreview)}</span>
              <input id="schedule-input" type="text" name="schedule" value="${escapeHtml(currentSchedule)}" placeholder="Weekdays at 8:30am, Every hour" required />
            </div>
          </div>

          <div class="grid-2">
            <div class="field">
              <label for="mode-select">Execution Topology</label>
              <span class="hint">Use Folder / Skills when running an imported workspace</span>
              <select id="mode-select" name="mode">
                <option value="hybrid" ${currentMode === "hybrid" ? "selected" : ""}>Hybrid: Structured item scoring + executive briefing</option>
                <option value="team" ${currentMode === "team" ? "selected" : ""}>Multi-Agent Team: Orchestrator, Implementers, QA Reviewer</option>
                <option value="workspace" ${currentMode === "workspace" ? "selected" : ""}>Folder / Skills: Run agent/workspace/ directly</option>
                <option value="pipeline" ${currentMode === "pipeline" ? "selected" : ""}>Pipeline Only: Structured JSON schema evaluation</option>
              </select>
            </div>

            <div class="field">
              <label for="timezone-select">Timezone</label>
              <span class="hint">IANA timezone applied to your schedule</span>
              <select id="timezone-select" name="timezone">
                ${COMMON_TIMEZONES.map(
                  (tz) => `<option value="${tz}" ${tz === currentTimezone ? "selected" : ""}>${tz}</option>`,
                ).join("")}
              </select>
            </div>
          </div>

          <div class="grid-2">
            <div class="field">
              <label for="quota-policy-select">When Primary Account Hits Usage Limit</label>
              <span class="hint">Mid-task progress is saved in SQLite and CONTINUATION.md</span>
              <select id="quota-policy-select" name="quota_policy">
                <option value="automatic" ${currentQuotaPolicy === "automatic" ? "selected" : ""}>Automatic Cascade: Switch through backup chain and alert</option>
                <option value="pause" ${currentQuotaPolicy === "pause" ? "selected" : ""}>Pause &amp; Advise: Save checkpoint, pause, and alert me first</option>
              </select>
            </div>

            <div class="field">
              <label for="fallback-chain-input">Backup Accounts or Models in Order (Optional)</label>
              <span class="hint">Comma-separated seats or engines</span>
              <input id="fallback-chain-input" type="text" name="fallback_chain" value="${escapeHtml(currentFallbackChain)}" placeholder="codex:seat2, codex:seat3, claude, ollama" />
            </div>
          </div>

          <div class="grid-2">
            <div class="field">
              <label for="gcp-project-field">Google Cloud Project ID (Only if deploying to GCP)</label>
              <span class="hint">Leave blank for DigitalOcean, Cloudflare, Fly.io, Lightsail, or Docker</span>
              ${
                preflight.gcpProjects.length > 0
                  ? `<select id="gcp-project-field" name="gcp_project_id">${projectOptions}</select>`
                  : `<input id="gcp-project-field" type="text" name="gcp_project_id" value="${escapeHtml(currentProject)}" placeholder="your-gcp-project-id" />`
              }
            </div>

            <div class="field">
              <label for="admin-emails-input">Dashboard Admin Emails</label>
              <span class="hint">Comma-separated addresses allowed to manage settings</span>
              <input id="admin-emails-input" type="text" name="admin_emails" value="${escapeHtml(currentEmails)}" placeholder="name@company.com" />
            </div>
          </div>

          <div class="field">
            <label for="self-improve-select">Memory &amp; Override Learning</label>
            <span class="hint">Controls how dashboard edits turn into reusable rules</span>
            <select id="self-improve-select" name="self_improve_mode">
              <option value="propose" ${currentSelfImprove === "propose" ? "selected" : ""}>Guided: Propose learned rules for 1-click approval</option>
              <option value="autonomous" ${currentSelfImprove === "autonomous" ? "selected" : ""}>Autonomous: Activate validated learned rules automatically</option>
              <option value="off" ${currentSelfImprove === "off" ? "selected" : ""}>Memory Only: Compact run history without proposing rules</option>
            </select>
          </div>

          <label class="checkbox-row" for="ui-enabled-checkbox">
            <input id="ui-enabled-checkbox" type="checkbox" name="ui_enabled" value="true" ${currentUiEnabled ? "checked" : ""} />
            <span>Enable the authenticated Team Web Dashboard (uncheck to run headless with Slack, Teams, or webhook alerts only)</span>
          </label>

          <div class="field">
            <label for="rubric-textarea">Agent Playbook &amp; Prioritization Rules (<code>agent/RUBRIC.md</code>)</label>
            <span class="hint">Plain-English criteria used to score items and write executive summaries</span>
            <textarea id="rubric-textarea" name="rubric_content" rows="7">${escapeHtml(rubricText)}</textarea>
          </div>

          <div class="action-bar">
            <button type="submit" class="btn btn-accent">Save Settings</button>
          </div>
        </form>
      </section>

      <section class="section-block" id="step-import" aria-labelledby="heading-import">
        <div class="sec-head">
          <span class="sec-idx">02</span>
          <h2 id="heading-import">Import a Local Folder or Replicate an Artifact URL</h2>
        </div>
        <p class="sec-desc">Bring an existing Claude/Codex project from disk (skipping <code>.env</code> and private keys) or convert a shared Artifact/prototype URL into a hosted team app${
          customArtifact ? ` (active file: <code>${escapeHtml(path.basename(customArtifact.filePath))}</code>)` : ""
        }.</p>

        <form method="POST" action="/setup/import" class="inline-form" style="margin-bottom:18px;" data-busy-label="Importing local folder...">
          <div class="field">
            <label for="source-dir-input">Local Agent Folder Path</label>
            <input id="source-dir-input" type="text" name="source_dir" placeholder="~/Desktop/my-local-agent" required />
          </div>
          <button type="submit" class="btn btn-outline">Import Folder</button>
        </form>

        <form method="POST" action="/setup/save-artifact" data-busy-label="Replicating Artifact...">
          <div class="inline-form">
            <div class="field">
              <label for="artifact-url-input">Public Artifact, GitHub Gist, or Prototype URL</label>
              <input id="artifact-url-input" type="url" name="artifact_url" placeholder="https://gist.github.com/..." />
            </div>
            <button type="submit" class="btn btn-primary">Replicate From URL</button>
          </div>

          <details class="fallback-box">
            <summary>Link behind browser sign-in? Paste Artifact code directly</summary>
            <div class="field" style="margin-top:10px;max-width:320px;">
              <label for="artifact-kind-select">Artifact Format</label>
              <select id="artifact-kind-select" name="artifact_kind">
                <option value="react" ${customArtifact?.kind === "react" ? "selected" : ""}>React Component (.jsx / .tsx)</option>
                <option value="html" ${customArtifact?.kind === "html" ? "selected" : ""}>HTML Document (.html)</option>
              </select>
            </div>
            <div class="field">
              <label for="artifact-code-textarea">Copied Artifact Source Code</label>
              <textarea id="artifact-code-textarea" name="artifact_code" rows="4" placeholder="Paste HTML or React source code here...">${escapeHtml(
                customArtifact?.sourceCode ?? "",
              )}</textarea>
            </div>
            <button type="submit" class="btn btn-outline">Save Pasted Artifact</button>
          </details>
        </form>
      </section>

      <section class="section-block" id="step-connectors" aria-labelledby="heading-connectors">
        <div class="sec-head">
          <span class="sec-idx">03</span>
          <h2 id="heading-connectors">Sync Local MCPs &amp; Add Connectors</h2>
        </div>
        <p class="sec-desc">Copy MCP servers already configured in Claude Desktop, Claude Code, Codex, Gemini, or Cursor (scrubbing tokens into gitignored <code>.secrets.env</code>), or add built-in sources.</p>

        ${
          activeConnectorBadges.length > 0
            ? `<div class="active-list"><strong>Configured (${activeConnectorBadges.length}):</strong> ${escapeHtml(activeConnectorBadges.join(", "))}</div>`
            : `<div class="empty-note">No external connectors configured yet. Import your local MCP servers below or add a source from the selector.</div>`
        }

        <form method="POST" action="/setup/sync-local-mcps" style="margin-bottom:18px;" data-busy-label="Syncing local MCP configs...">
          <button type="submit" class="btn btn-primary">Import Local Claude &amp; Codex Connectors</button>
        </form>

        <form method="POST" action="/setup/add-connector" class="inline-form inline-form-3" data-busy-label="Adding connector...">
          <div class="field">
            <label for="connector-kind-select">Data Source, Alert Sink, or MCP Preset</label>
            <select id="connector-kind-select" name="connector_kind">
              <optgroup label="Inbound Data Sources">
                <option value="clay">Clay Enriched Webhook (INBOUND_WEBHOOK_SECRET)</option>
                <option value="gmail">Gmail Unread Threads (GMAIL_ACCESS_TOKEN)</option>
                <option value="outlook">Outlook Unread Mail (MS_GRAPH_ACCESS_TOKEN)</option>
                <option value="zendesk">Zendesk Tickets (ZENDESK_API_TOKEN)</option>
                <option value="servicenow">ServiceNow Incidents (SERVICENOW_TOKEN)</option>
                <option value="github">GitHub Issues &amp; PRs (GITHUB_TOKEN)</option>
                <option value="jira">Jira Issues via JQL (JIRA_API_TOKEN)</option>
                <option value="linear">Linear Active Issues (LINEAR_API_KEY)</option>
                <option value="slack">Slack Channel Reader (SLACK_READ_TOKEN)</option>
                <option value="clickup">ClickUp List Tasks (CLICKUP_API_TOKEN)</option>
                <option value="hubspot">HubSpot CRM Tickets/Deals (HUBSPOT_ACCESS_TOKEN)</option>
                <option value="sql-postgres">Read-Only PostgreSQL Poller (POSTGRES_READONLY_URL)</option>
                <option value="sql-mysql">Read-Only MySQL Poller (MYSQL_READONLY_URL)</option>
                <option value="sql-sqlite">Read-Only SQLite Poller (SQLITE_READONLY_PATH)</option>
                <option value="inbound-webhook">Signed Inbound Webhook (HMAC-SHA256)</option>
                <option value="http-json">REST JSON Feed URL</option>
              </optgroup>
              <optgroup label="Outbound Alerts &amp; Digests">
                <option value="slack-digest">Slack Digest Webhook (SLACK_WEBHOOK_URL)</option>
                <option value="teams-digest">Microsoft Teams Digest (TEAMS_WEBHOOK_URL)</option>
                <option value="webhook-out">Outbound Webhook URL</option>
              </optgroup>
              <optgroup label="Workspace MCP Presets">
                <option value="mcp:clay">Clay MCP</option>
                <option value="mcp:postgres">PostgreSQL Read-Only MCP</option>
                <option value="mcp:gdrive">Google Drive MCP</option>
                <option value="mcp:stripe">Stripe MCP</option>
                <option value="mcp:slack">Slack MCP</option>
                <option value="mcp:clickup">ClickUp MCP</option>
                <option value="mcp:hubspot">HubSpot MCP</option>
                <option value="mcp:linear">Linear MCP</option>
                <option value="mcp:github">GitHub MCP</option>
                <option value="mcp:notion">Notion MCP</option>
              </optgroup>
            </select>
          </div>
          <div class="field">
            <label for="connector-target-input">Channel ID, JQL, Repo, or URL</label>
            <input id="connector-target-input" type="text" name="connector_target" placeholder="owner/repo, C012345, SELECT ..." />
          </div>
          <button type="submit" class="btn btn-outline">Add Connector</button>
        </form>
      </section>

      <section class="section-block" id="step-launch" aria-labelledby="heading-launch">
        <div class="sec-head">
          <span class="sec-idx">05</span>
          <h2 id="heading-launch">Practice Test, Local AI Bridge &amp; Cloud Launch</h2>
        </div>
        <p class="sec-desc">Run a local evaluation pass, register LiftOff's SQLite MCP server in Claude Desktop and Codex, or deploy to your cloud host.</p>

        <div class="action-bar" style="margin-bottom:14px;">
          <form method="POST" action="/setup/test-run" style="margin:0;" data-busy-label="Running local practice evaluation...">
            <button type="submit" class="btn btn-accent">Run Practice Test</button>
          </form>
          <form method="POST" action="/setup/install-mcp" style="margin:0;" data-busy-label="Connecting Claude Desktop, Codex &amp; Gemini...">
            <button type="submit" class="btn btn-primary">Connect Local Claude &amp; Codex (MCP)</button>
          </form>
          <a href="/" class="btn btn-outline">Open Dashboard Preview</a>
        </div>

        <div id="form-live-status" class="live-region" aria-live="polite"></div>

        <p class="sec-desc" style="margin:10px 0 6px;">To provision your cloud runner (Google Cloud, DigitalOcean, Cloudflare, Fly.io, AWS Lightsail, or SSH VPS), run <code>/launch</code> inside Claude Code or Codex:</p>
        <pre class="code-block">/launch</pre>
      </section>
    </div>
  </main>

  <footer class="site-footer">
    <span>LiftOff by TNT Growth. Local-only setup server bound to <code>127.0.0.1</code> (disabled in production).</span>
    <span>Zero runtime npm dependencies / Node.js &gt;= 22.13 (<code>node:sqlite</code>)</span>
  </footer>

  <script>
    (function () {
      var btn = document.getElementById("theme-toggle");
      function syncThemeButton() {
        var isDark = document.documentElement.getAttribute("data-theme") === "dark";
        if (btn) {
          btn.setAttribute("aria-pressed", isDark ? "true" : "false");
          btn.textContent = isDark ? "Switch to Light Theme" : "Switch to Dark Theme";
        }
      }
      syncThemeButton();
      if (btn) {
        btn.addEventListener("click", function () {
          var next = document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
          document.documentElement.setAttribute("data-theme", next);
          try { localStorage.setItem("liftoff-theme", next); } catch (e) {}
          syncThemeButton();
        });
      }

      var live = document.getElementById("form-live-status");
      var forms = document.querySelectorAll("form[data-busy-label]");
      for (var i = 0; i < forms.length; i++) {
        forms[i].addEventListener("submit", function (ev) {
          var form = ev.currentTarget;
          var label = form.getAttribute("data-busy-label") || "Working...";
          if (live) live.textContent = label;
          var submitBtn = form.querySelector('button[type="submit"]');
          if (submitBtn) {
            submitBtn.disabled = true;
            submitBtn.textContent = label;
          }
        });
      }
    })();
  </script>
</body>
</html>`;
}
