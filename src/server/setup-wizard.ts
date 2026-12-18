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
  <title>LiftOff Setup Studio</title>
  <script>
    (function () {
      try {
        var saved = localStorage.getItem("liftoff-theme");
        if (saved === "dark" || saved === "light") {
          document.documentElement.setAttribute("data-theme", saved);
        }
      } catch (e) {}
    })();
  </script>
  <style>
    :root {
      --bg-canvas: #F8F8F6;
      --bg-surface: #FFFFFF;
      --bg-subtle: #EFEFEC;
      --bg-inverse: #111110;
      --text-primary: #111110;
      --text-secondary: #444440;
      --text-inverse: #F5F5F3;
      --accent: #E32A01;
      --accent-hover: #BF2400;
      --accent-text: #C22500;
      --on-accent: #FFFFFF;
      --outline: #E2E1DC;
      --outline-strong: #73726D;
      --focus-ring: #C22500;
      --ok-bg: #DCFCE7;
      --ok-fg: #14532D;
      --ok-border: #15803D;
      --warn-bg: #FFEDD5;
      --warn-fg: #7C2D12;
      --warn-border: #C2410C;
      --err-bg: #FEE2E2;
      --err-fg: #991B1B;
      --err-border: #B91C1C;
      --font-sans: "IBM Plex Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      --font-mono: "Commit Mono", ui-monospace, "SFMono-Regular", Menlo, Monaco, Consolas, monospace;
      --radius-sm: 2px;
      --radius-md: 4px;
    }

    [data-theme="dark"] {
      --bg-canvas: #0E0E0E;
      --bg-surface: #161616;
      --bg-subtle: #202020;
      --bg-inverse: #F5F5F3;
      --text-primary: #F5F5F3;
      --text-secondary: #B8B8B2;
      --text-inverse: #0E0E0E;
      --accent: #E32A01;
      --accent-hover: #FF471A;
      --accent-text: #FF784F;
      --on-accent: #FFFFFF;
      --outline: #282828;
      --outline-strong: #8A8A84;
      --focus-ring: #FF784F;
      --ok-bg: #14261C;
      --ok-fg: #86EFAC;
      --ok-border: #22C55E;
      --warn-bg: #291811;
      --warn-fg: #FDBA74;
      --warn-border: #F97316;
      --err-bg: #2B1414;
      --err-fg: #FCA5A5;
      --err-border: #EF4444;
    }

    *, *::before, *::after { box-sizing: border-box; }

    body {
      margin: 0;
      font-family: var(--font-sans);
      background: var(--bg-canvas);
      color: var(--text-primary);
      line-height: 1.55;
      font-size: 0.96rem;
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

    code, pre {
      font-family: var(--font-mono);
    }

    .skip-link {
      position: absolute;
      left: -9999px;
      top: 8px;
      z-index: 100;
      background: var(--accent);
      color: var(--on-accent);
      padding: 10px 16px;
      border-radius: var(--radius-sm);
      font-weight: 600;
      text-decoration: none;
    }
    .skip-link:focus { left: 12px; }

    header.site-header {
      background: var(--bg-surface);
      border-bottom: 1px solid var(--outline);
    }
    .header-inner {
      max-width: 1240px;
      margin: 0 auto;
      padding: 10px 16px;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
    }
    @media (min-width: 640px) {
      .header-inner { padding: 10px 24px; }
    }
    .brand {
      display: flex;
      align-items: baseline;
      gap: 12px;
    }
    .brand-mark {
      font-size: 1.15rem;
      font-weight: 600;
      letter-spacing: -0.02em;
      color: var(--text-primary);
    }
    .brand-path {
      font-family: var(--font-mono);
      font-size: 0.8rem;
      color: var(--text-secondary);
    }
    .header-actions {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
    }
    .header-link {
      color: var(--text-primary);
      text-decoration: underline;
      text-underline-offset: 3px;
      font-size: 0.88rem;
      font-weight: 500;
      min-height: 44px;
      display: inline-flex;
      align-items: center;
      padding: 0 10px;
    }
    .header-link:hover { color: var(--accent-text); }

    .theme-btn {
      min-height: 44px;
      padding: 8px 14px;
      border-radius: var(--radius-sm);
      border: 1px solid var(--outline-strong);
      background: var(--bg-surface);
      color: var(--text-primary);
      font: inherit;
      font-size: 0.85rem;
      font-weight: 500;
    }
    .theme-btn:hover { background: var(--bg-subtle); border-color: var(--text-primary); }
    .theme-btn:active { transform: translateY(1px); }

    nav.section-nav {
      background: var(--bg-canvas);
      border-bottom: 1px solid var(--outline);
    }
    .section-nav-inner {
      max-width: 1240px;
      margin: 0 auto;
      padding: 4px 16px;
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
    }
    @media (min-width: 640px) {
      .section-nav-inner { padding: 4px 24px; }
    }
    .section-nav a {
      min-height: 44px;
      padding: 8px 10px;
      display: inline-flex;
      align-items: center;
      color: var(--text-secondary);
      text-decoration: none;
      font-size: 0.86rem;
      font-weight: 500;
      border-radius: var(--radius-sm);
    }
    .section-nav a:hover { color: var(--text-primary); background: var(--bg-subtle); }

    .shell {
      max-width: 1240px;
      margin: 0 auto;
      border-left: 1px solid var(--outline);
      border-right: 1px solid var(--outline);
      display: grid;
      grid-template-columns: 1fr;
    }
    @media (min-width: 980px) {
      .shell {
        grid-template-columns: 320px minmax(0, 1fr);
        align-items: stretch;
      }
      .rail {
        border-right: 1px solid var(--outline);
      }
    }

    .rail {
      background: var(--bg-surface);
      border-bottom: 1px solid var(--outline);
      padding: 24px 16px;
      min-width: 0;
    }
    @media (min-width: 640px) {
      .rail { padding: 28px 24px; }
    }

    .workspace-col {
      min-width: 0;
      display: flex;
      flex-direction: column;
    }

    .hero-cell {
      background: var(--bg-surface);
      border-bottom: 1px solid var(--outline);
      padding: 24px 16px;
    }
    @media (min-width: 640px) {
      .hero-cell { padding: 32px 28px; }
    }

    h1 {
      font-size: clamp(1.7rem, 3vw, 2.35rem);
      font-weight: 300;
      line-height: 1.1;
      letter-spacing: -0.025em;
      margin: 0;
      color: var(--text-primary);
    }
    .hero-note {
      margin: 10px 0 0;
      font-size: 0.9rem;
      color: var(--text-secondary);
    }

    .grid-section {
      background: var(--bg-surface);
      border-bottom: 1px solid var(--outline);
      padding: 24px 16px;
      min-width: 0;
    }
    @media (min-width: 640px) {
      .grid-section { padding: 28px; }
    }

    h2 {
      margin: 0 0 18px;
      font-size: 1.15rem;
      font-weight: 500;
      letter-spacing: -0.015em;
      line-height: 1.25;
      color: var(--text-primary);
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
      border-bottom: 1px solid var(--outline);
      font-size: 0.88rem;
    }
    .check-row:last-child { border-bottom: none; }

    .badge {
      display: inline-block;
      padding: 3px 8px;
      border-radius: var(--radius-sm);
      font-family: var(--font-mono);
      font-size: 0.74rem;
      font-weight: 600;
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
      border-top: 1px solid var(--outline);
      font-family: var(--font-mono);
      font-size: 0.8rem;
      color: var(--text-secondary);
      display: grid;
      gap: 6px;
    }
    .cost-strip strong { color: var(--text-primary); font-weight: 600; }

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
      min-width: 0;
    }
    .field label {
      font-size: 0.86rem;
      font-weight: 500;
      color: var(--text-primary);
    }
    .field-meta {
      font-family: var(--font-mono);
      font-size: 0.76rem;
      color: var(--text-secondary);
    }

    input[type="text"], input[type="email"], input[type="url"], select, textarea {
      font: inherit;
      font-size: 0.92rem;
      min-height: 44px;
      padding: 10px 12px;
      border: 1px solid var(--outline-strong);
      border-radius: var(--radius-sm);
      background: var(--bg-canvas);
      color: var(--text-primary);
      width: 100%;
    }
    textarea { min-height: 128px; resize: vertical; }
    input:hover, select:hover, textarea:hover { border-color: var(--text-primary); }

    .inline-form {
      display: grid;
      grid-template-columns: 1fr;
      gap: 12px;
      align-items: end;
    }
    @media (min-width: 640px) {
      .inline-form { grid-template-columns: minmax(0, 1fr) auto; }
    }
    @media (min-width: 900px) {
      .inline-form-3 { grid-template-columns: minmax(0, 1.2fr) minmax(0, 1fr) auto; }
    }
    .inline-form .field { margin-bottom: 0; }

    .btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-height: 44px;
      padding: 10px 18px;
      border-radius: var(--radius-sm);
      font: inherit;
      font-size: 0.88rem;
      font-weight: 600;
      text-decoration: none;
      border: 1px solid transparent;
      white-space: nowrap;
      transition: transform 200ms cubic-bezier(0.23, 1, 0.32, 1), background-color 200ms cubic-bezier(0.4, 0, 0, 1), border-color 200ms cubic-bezier(0.4, 0, 0, 1);
    }
    .btn-accent {
      background: var(--accent);
      color: var(--on-accent);
      border-color: var(--accent);
    }
    .btn-accent:hover { background: var(--accent-hover); border-color: var(--accent-hover); }
    .btn-accent:active { transform: scale(0.97); }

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
      border-color: var(--outline-strong);
    }
    .btn-outline:hover { background: var(--bg-subtle); border-color: var(--text-primary); }
    .btn-outline:active { transform: translateY(1px); }

    .checkbox-row {
      display: flex;
      align-items: flex-start;
      gap: 10px;
      min-height: 44px;
      padding: 8px 0;
      margin-bottom: 12px;
      font-size: 0.9rem;
      font-weight: 500;
    }
    .checkbox-row input[type="checkbox"] {
      width: 18px;
      height: 18px;
      margin-top: 3px;
      accent-color: var(--accent);
      flex-shrink: 0;
    }

    .status-banner {
      padding: 14px 20px;
      border-bottom: 1px solid var(--outline);
      font-size: 0.9rem;
      font-weight: 500;
    }
    .status-ok {
      background: var(--ok-bg);
      color: var(--ok-fg);
    }
    .status-err {
      background: var(--err-bg);
      color: var(--err-fg);
    }
    .status-ok a { color: inherit; font-weight: 600; margin-left: 8px; }

    .empty-note, .active-list {
      padding: 10px 14px;
      border-radius: var(--radius-sm);
      background: var(--bg-canvas);
      border: 1px solid var(--outline);
      font-family: var(--font-mono);
      font-size: 0.82rem;
      color: var(--text-secondary);
      margin-bottom: 16px;
    }
    .active-list strong { color: var(--text-primary); }

    details.fallback-box {
      margin-top: 12px;
      border-top: 1px solid var(--outline);
      padding-top: 8px;
    }
    details.fallback-box summary {
      min-height: 44px;
      display: inline-flex;
      align-items: center;
      font-size: 0.86rem;
      font-weight: 500;
      color: var(--text-primary);
    }

    pre.code-block {
      background: #101010;
      color: #F4F3F0;
      border: 1px solid #2C2C2C;
      padding: 12px 16px;
      border-radius: var(--radius-md);
      font-family: var(--font-mono);
      font-size: 0.84rem;
      overflow-x: auto;
      margin: 12px 0 0;
    }

    .action-bar {
      display: flex;
      flex-wrap: wrap;
      gap: 10px;
      align-items: center;
    }

    .live-region {
      margin-top: 10px;
      font-family: var(--font-mono);
      font-size: 0.82rem;
      color: var(--accent-text);
      min-height: 1.4em;
    }

    footer.site-footer {
      max-width: 1240px;
      margin: 0 auto;
      padding: 18px 24px 32px;
      font-family: var(--font-mono);
      font-size: 0.78rem;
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
        <span class="brand-path">127.0.0.1 / setup</span>
      </div>
      <div class="header-actions">
        <a class="header-link" href="/">Dashboard</a>
        <a class="header-link" href="/agents">Agents &amp; cost</a>
        <button type="button" class="theme-btn" id="theme-toggle" aria-pressed="false">Dark theme</button>
      </div>
    </div>
  </header>

  <nav class="section-nav" aria-label="Setup sections">
    <div class="section-nav-inner">
      <a href="#step-readiness">Readiness</a>
      <a href="#step-settings">Schedule &amp; failover</a>
      <a href="#step-import">Import or replicate</a>
      <a href="#step-connectors">Connectors</a>
      <a href="#step-launch">Test &amp; deploy</a>
    </div>
  </nav>

  <main id="main-content" class="shell">
    <aside class="rail" id="step-readiness" aria-labelledby="heading-readiness">
      <h2 id="heading-readiness">Readiness</h2>
      <ul class="check-list">
        <li class="check-row">
          <span><strong>Claude</strong> (<code>claude</code>)</span>
          ${statusBadge(preflight.claudeAuthenticated, "Signed in", "Not signed in")}
        </li>
        <li class="check-row">
          <span><strong>Codex</strong> (<code>codex</code>)</span>
          ${statusBadge(preflight.codexAuthenticated, "Signed in", "Not signed in")}
        </li>
        <li class="check-row">
          <span><strong>Gemini</strong> (<code>gemini</code>)</span>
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
            preflight.gcloudInstalled ? "Run gcloud auth login" : "Optional",
          )}
        </li>
      </ul>
      <div class="cost-strip">
        <div><strong>Host (${escapeHtml(costPreview.platformLabel)}):</strong> $${costPreview.standaloneMonthlyUsd.toFixed(2)}/mo</div>
        <div><strong>Token billing:</strong> $0.00/mo</div>
      </div>
    </aside>

    <div class="workspace-col">
      <div class="hero-cell">
        <h1>Move Your Agent to the Cloud</h1>
        <p class="hero-note">Optional browser studio. Every setting here can also be configured directly in Claude Desktop, Claude Code, or Codex.</p>
      </div>

      ${
        flashMessage
          ? `<div class="status-banner status-ok" role="status">${escapeHtml(flashMessage)} <a href="/">Open dashboard</a></div>`
          : ""
      }
      ${
        errorMessage
          ? `<div class="status-banner status-err" role="alert">${escapeHtml(errorMessage)}</div>`
          : ""
      }

      <section class="grid-section" id="step-settings" aria-labelledby="heading-settings">
        <h2 id="heading-settings">Schedule, model &amp; multi-account failover</h2>

        <form method="POST" action="/setup/save" data-busy-label="Saving agent settings...">
          <div class="grid-2">
            <div class="field">
              <label for="agent-name-input">Agent name</label>
              <input id="agent-name-input" type="text" name="agent_name" value="${escapeHtml(currentName)}" required />
            </div>

            <div class="field">
              <label for="cli-select">Primary engine</label>
              <select id="cli-select" name="cli">
                <option value="claude" ${currentCli === "claude" ? "selected" : ""}>Claude subscription (Pro / Max / Team)</option>
                <option value="codex" ${currentCli === "codex" ? "selected" : ""}>ChatGPT Codex subscription (Plus / Pro / Team)</option>
                <option value="gemini" ${currentCli === "gemini" ? "selected" : ""}>Google Gemini subscription (Workspace / AI Pro)</option>
                <option value="ollama" ${currentCli === "ollama" ? "selected" : ""}>Ollama open-source (Llama, Qwen, DeepSeek, Mistral)</option>
                <option value="openai-compat" ${currentCli === "openai-compat" ? "selected" : ""}>OpenAI-compatible server (vLLM, LM Studio, llama.cpp)</option>
                <option value="opencode" ${currentCli === "opencode" ? "selected" : ""}>OpenCode CLI</option>
                <option value="mock" ${currentCli === "mock" ? "selected" : ""}>Offline practice mock</option>
              </select>
            </div>
          </div>

          <div class="grid-2">
            <div class="field">
              <label for="schedule-preset-select">Schedule preset</label>
              <select id="schedule-preset-select" onchange="if(this.value) document.getElementById('schedule-input').value = this.value;">
                <option value="">Select preset (optional)</option>
                ${SCHEDULE_PRESETS.map(
                  (p) => `<option value="${escapeHtml(p.expression)}">${escapeHtml(p.label)}</option>`,
                ).join("")}
              </select>
            </div>

            <div class="field">
              <label for="schedule-input">Run schedule <span class="field-meta">(${escapeHtml(schedulePreview)})</span></label>
              <input id="schedule-input" type="text" name="schedule" value="${escapeHtml(currentSchedule)}" placeholder="Weekdays at 8:30am, Every hour" required />
            </div>
          </div>

          <div class="grid-2">
            <div class="field">
              <label for="mode-select">Execution mode</label>
              <select id="mode-select" name="mode">
                <option value="hybrid" ${currentMode === "hybrid" ? "selected" : ""}>Hybrid: item scoring + executive briefing</option>
                <option value="team" ${currentMode === "team" ? "selected" : ""}>Multi-agent team: orchestrator, implementers, QA</option>
                <option value="workspace" ${currentMode === "workspace" ? "selected" : ""}>Workspace folder: run agent/workspace/ directly</option>
                <option value="pipeline" ${currentMode === "pipeline" ? "selected" : ""}>Pipeline: structured JSON evaluation only</option>
              </select>
            </div>

            <div class="field">
              <label for="timezone-select">Timezone</label>
              <select id="timezone-select" name="timezone">
                ${COMMON_TIMEZONES.map(
                  (tz) => `<option value="${tz}" ${tz === currentTimezone ? "selected" : ""}>${tz}</option>`,
                ).join("")}
              </select>
            </div>
          </div>

          <div class="grid-2">
            <div class="field">
              <label for="quota-policy-select">Quota exhaustion policy</label>
              <select id="quota-policy-select" name="quota_policy">
                <option value="automatic" ${currentQuotaPolicy === "automatic" ? "selected" : ""}>Automatic cascade through backup chain + alert</option>
                <option value="pause" ${currentQuotaPolicy === "pause" ? "selected" : ""}>Pause &amp; advise (save checkpoint and alert first)</option>
              </select>
            </div>

            <div class="field">
              <label for="fallback-chain-input">Backup chain (optional)</label>
              <input id="fallback-chain-input" type="text" name="fallback_chain" value="${escapeHtml(currentFallbackChain)}" placeholder="codex:seat2, codex:seat3, claude, ollama" />
            </div>
          </div>

          <div class="grid-2">
            <div class="field">
              <label for="gcp-project-field">GCP project ID (GCP deployments only)</label>
              ${
                preflight.gcpProjects.length > 0
                  ? `<select id="gcp-project-field" name="gcp_project_id">${projectOptions}</select>`
                  : `<input id="gcp-project-field" type="text" name="gcp_project_id" value="${escapeHtml(currentProject)}" placeholder="your-gcp-project-id" />`
              }
            </div>

            <div class="field">
              <label for="admin-emails-input">Dashboard admin emails</label>
              <input id="admin-emails-input" type="text" name="admin_emails" value="${escapeHtml(currentEmails)}" placeholder="name@company.com" />
            </div>
          </div>

          <div class="field">
            <label for="self-improve-select">Override learning</label>
            <select id="self-improve-select" name="self_improve_mode">
              <option value="propose" ${currentSelfImprove === "propose" ? "selected" : ""}>Propose rules for 1-click approval</option>
              <option value="autonomous" ${currentSelfImprove === "autonomous" ? "selected" : ""}>Activate validated learned rules automatically</option>
              <option value="off" ${currentSelfImprove === "off" ? "selected" : ""}>Compact run history without proposing rules</option>
            </select>
          </div>

          <label class="checkbox-row" for="ui-enabled-checkbox">
            <input id="ui-enabled-checkbox" type="checkbox" name="ui_enabled" value="true" ${currentUiEnabled ? "checked" : ""} />
            <span>Enable authenticated team web dashboard (uncheck for headless runner)</span>
          </label>

          <div class="field">
            <label for="rubric-textarea">Playbook &amp; prioritization rules (<code>agent/RUBRIC.md</code>)</label>
            <textarea id="rubric-textarea" name="rubric_content" rows="7">${escapeHtml(rubricText)}</textarea>
          </div>

          <div class="action-bar">
            <button type="submit" class="btn btn-accent">Save settings</button>
          </div>
        </form>
      </section>

      <section class="grid-section" id="step-import" aria-labelledby="heading-import">
        <h2 id="heading-import">Import folder or replicate Artifact URL${
          customArtifact ? ` (${escapeHtml(path.basename(customArtifact.filePath))})` : ""
        }</h2>

        <form method="POST" action="/setup/import" class="inline-form" style="margin-bottom:16px;" data-busy-label="Importing local folder...">
          <div class="field">
            <label for="source-dir-input">Local agent folder path</label>
            <input id="source-dir-input" type="text" name="source_dir" placeholder="~/Desktop/my-local-agent" required />
          </div>
          <button type="submit" class="btn btn-outline">Import folder</button>
        </form>

        <form method="POST" action="/setup/save-artifact" data-busy-label="Replicating Artifact...">
          <div class="inline-form">
            <div class="field">
              <label for="artifact-url-input">Artifact, GitHub Gist, or prototype URL</label>
              <input id="artifact-url-input" type="url" name="artifact_url" placeholder="https://gist.github.com/..." />
            </div>
            <button type="submit" class="btn btn-primary">Replicate URL</button>
          </div>

          <details class="fallback-box">
            <summary>URL behind sign-in? Paste Artifact source code</summary>
            <div class="field" style="margin-top:10px;max-width:320px;">
              <label for="artifact-kind-select">Artifact format</label>
              <select id="artifact-kind-select" name="artifact_kind">
                <option value="react" ${customArtifact?.kind === "react" ? "selected" : ""}>React component (.jsx / .tsx)</option>
                <option value="html" ${customArtifact?.kind === "html" ? "selected" : ""}>HTML document (.html)</option>
              </select>
            </div>
            <div class="field">
              <label for="artifact-code-textarea">Source code</label>
              <textarea id="artifact-code-textarea" name="artifact_code" rows="4" placeholder="Paste HTML or React source code...">${escapeHtml(
                customArtifact?.sourceCode ?? "",
              )}</textarea>
            </div>
            <button type="submit" class="btn btn-outline">Save pasted Artifact</button>
          </details>
        </form>
      </section>

      <section class="grid-section" id="step-connectors" aria-labelledby="heading-connectors">
        <h2 id="heading-connectors">Connectors &amp; local MCP sync</h2>

        ${
          activeConnectorBadges.length > 0
            ? `<div class="active-list"><strong>Active (${activeConnectorBadges.length}):</strong> ${escapeHtml(activeConnectorBadges.join(", "))}</div>`
            : `<div class="empty-note">No external connectors configured yet. Import local MCPs or add a source below.</div>`
        }

        <form method="POST" action="/setup/sync-local-mcps" style="margin-bottom:16px;" data-busy-label="Syncing local MCP configs...">
          <button type="submit" class="btn btn-primary">Import Claude &amp; Codex MCPs</button>
        </form>

        <form method="POST" action="/setup/add-connector" class="inline-form inline-form-3" data-busy-label="Adding connector...">
          <div class="field">
            <label for="connector-kind-select">Source, alert sink, or MCP preset</label>
            <select id="connector-kind-select" name="connector_kind">
              <optgroup label="Inbound Data Sources">
                <option value="clay">Clay enriched webhook (INBOUND_WEBHOOK_SECRET)</option>
                <option value="gmail">Gmail unread threads (GMAIL_ACCESS_TOKEN)</option>
                <option value="outlook">Outlook unread mail (MS_GRAPH_ACCESS_TOKEN)</option>
                <option value="zendesk">Zendesk tickets (ZENDESK_API_TOKEN)</option>
                <option value="servicenow">ServiceNow incidents (SERVICENOW_TOKEN)</option>
                <option value="github">GitHub issues &amp; PRs (GITHUB_TOKEN)</option>
                <option value="jira">Jira issues via JQL (JIRA_API_TOKEN)</option>
                <option value="linear">Linear active issues (LINEAR_API_KEY)</option>
                <option value="slack">Slack channel reader (SLACK_READ_TOKEN)</option>
                <option value="clickup">ClickUp list tasks (CLICKUP_API_TOKEN)</option>
                <option value="hubspot">HubSpot CRM tickets/deals (HUBSPOT_ACCESS_TOKEN)</option>
                <option value="sql-postgres">Read-only PostgreSQL poller (POSTGRES_READONLY_URL)</option>
                <option value="sql-mysql">Read-only MySQL poller (MYSQL_READONLY_URL)</option>
                <option value="sql-sqlite">Read-only SQLite poller (SQLITE_READONLY_PATH)</option>
                <option value="inbound-webhook">Signed inbound webhook (HMAC-SHA256)</option>
                <option value="http-json">REST JSON feed URL</option>
              </optgroup>
              <optgroup label="Outbound Alerts &amp; Digests">
                <option value="slack-digest">Slack digest webhook (SLACK_WEBHOOK_URL)</option>
                <option value="teams-digest">Microsoft Teams digest (TEAMS_WEBHOOK_URL)</option>
                <option value="webhook-out">Outbound webhook URL</option>
              </optgroup>
              <optgroup label="Workspace MCP Presets">
                <option value="mcp:clay">Clay MCP</option>
                <option value="mcp:postgres">PostgreSQL read-only MCP</option>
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
            <label for="connector-target-input">Channel ID, JQL, repo, or URL</label>
            <input id="connector-target-input" type="text" name="connector_target" placeholder="owner/repo, C012345, SELECT ..." />
          </div>
          <button type="submit" class="btn btn-outline">Add connector</button>
        </form>
      </section>

      <section class="grid-section" id="step-launch" aria-labelledby="heading-launch">
        <h2 id="heading-launch">Practice test &amp; cloud deploy</h2>

        <div class="action-bar">
          <form method="POST" action="/setup/test-run" style="margin:0;" data-busy-label="Running local practice evaluation...">
            <button type="submit" class="btn btn-accent">Run practice test</button>
          </form>
          <form method="POST" action="/setup/install-mcp" style="margin:0;" data-busy-label="Connecting Claude Desktop, Codex &amp; Gemini...">
            <button type="submit" class="btn btn-primary">Connect local AI (MCP)</button>
          </form>
          <a href="/" class="btn btn-outline">Open dashboard</a>
        </div>

        <div id="form-live-status" class="live-region" aria-live="polite"></div>

        <pre class="code-block"># Provision GCP, DigitalOcean, Cloudflare, Fly.io, Lightsail, or SSH VPS:
/launch</pre>
      </section>
    </div>
  </main>

  <footer class="site-footer">
    <span>LiftOff Setup Studio / Local-only server on 127.0.0.1</span>
    <span>Node.js &gt;= 22.13 (node:sqlite) / Zero runtime npm dependencies</span>
  </footer>

  <script>
    (function () {
      var btn = document.getElementById("theme-toggle");
      function syncThemeButton() {
        var isDark = document.documentElement.getAttribute("data-theme") === "dark";
        if (btn) {
          btn.setAttribute("aria-pressed", isDark ? "true" : "false");
          btn.textContent = isDark ? "Light theme" : "Dark theme";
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
