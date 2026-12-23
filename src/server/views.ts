import { describeRunStatus } from "../onboarding/run-status.ts";
import type { OrgGuardrailLedgerSummary } from "../security/team-guardrails.ts";
import type { ContinuationCheckpoint } from "../agent/continuation.ts";
import type { PeerAgentSpec } from "../agent/peer-mesh.ts";
import { escapeHtml, renderPriorityBadge } from "../agent/report.ts";
import type { TeamConfigSpec, TeamExecutionTrace } from "../agent/team.ts";
import type { TrustGraduationReadiness } from "../agent/trust-dial.ts";
import type { QuotaExhaustionPolicy } from "../config.ts";
import type { AgentInfraCostReport, FleetInfraCostReport } from "../onboarding/cost.ts";
import type { FleetAgentSummary } from "../onboarding/fleet.ts";
import type {
  AgentItemRecord,
  AnnotationRecord,
  LearnedRuleRecord,
  MemoryEntryRecord,
  PipelineStatus,
  RunRecord,
  StagedActionRecord,
} from "../storage/db.ts";
import type { ViewerContext } from "./auth.ts";
import type { ClientShareLinkRecord } from "./client-share.ts";
import {
  SHARED_VIEW_PRESETS,
  type SharedArtifactState,
  type SharedPlaybookState,
  type TeamActivityEvent,
  type TeamMemberRecord,
} from "./multiplayer.ts";

export function pageShell(opts: {
  title: string;
  agentName: string;
  viewer: ViewerContext;
  activeNav: "overview" | "operations" | "items" | "actions" | "team" | "memory" | "agents";
  flashMessage?: string;
  bodyHtml: string;
}): string {
  return `<!doctype html>
<html lang="en" data-theme="dark">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <link rel="icon" type="image/svg+xml" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect x='0.5' y='0.5' width='31' height='31' rx='4' fill='%23111110' stroke='%23282828'/%3E%3Cpolygon points='16,17.5 26.5,21.5 16,25.5 5.5,21.5' fill='%23F5F5F3'/%3E%3Cpolygon points='16,6.5 26.5,11 16,15.5 5.5,11' fill='%23E32A01'/%3E%3C/svg%3E" />
  <title>${escapeHtml(opts.title)} | ${escapeHtml(opts.agentName)}</title>
  <script>
    (function () {
      try {
        const saved = sessionStorage.getItem("liftoff-session-theme");
        const theme = saved === "light" || saved === "dark" ? saved : "dark";
        document.documentElement.setAttribute("data-theme", theme);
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
      --ok-bg: #DCFCE7;
      --ok-fg: #14532D;
      --font-sans: "IBM Plex Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      --font-mono: "Commit Mono", ui-monospace, "SFMono-Regular", Menlo, Monaco, Consolas, monospace;
    }
    [data-theme="dark"] {
      --bg-canvas: #0E0E0E;
      --bg-surface: #161616;
      --bg-subtle: #202020;
      --bg-inverse: #F5F5F3;
      --text-primary: #F5F5F3;
      --text-secondary: #C4C4BE;
      --text-inverse: #0E0E0E;
      --accent: #E32A01;
      --accent-hover: #FF471A;
      --accent-text: #FF8A65;
      --on-accent: #FFFFFF;
      --outline: #282828;
      --outline-strong: #8A8A84;
      --ok-bg: #14261C;
      --ok-fg: #86EFAC;
    }
    *, *::before, *::after { box-sizing: border-box; }
    body {
      font-family: var(--font-sans);
      background: var(--bg-canvas);
      color: var(--text-primary);
      margin: 0;
      line-height: 1.55;
      font-size: 0.94rem;
    }
    a[href], button:not(:disabled), select:not(:disabled), input[type="checkbox"]:not(:disabled), label {
      cursor: pointer;
    }
    :focus-visible { outline: 2px solid var(--accent-text); outline-offset: 2px; }
    code, pre { font-family: var(--font-mono); }
    .sr-only {
      position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px;
      overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0;
    }
    .skip-link {
      position: absolute; left: -9999px; top: 8px; z-index: 120;
      background: var(--accent); color: var(--on-accent); padding: 10px 16px;
      border-radius: 2px; font-weight: 600; text-decoration: none;
    }
    .skip-link:focus { left: 12px; }

    .console-layout {
      min-height: 100dvh;
      display: grid;
      grid-template-columns: 1fr;
    }
    @media (min-width: 980px) {
      .console-layout { grid-template-columns: 248px minmax(0, 1fr); }
    }
    aside.console-sidebar {
      background: var(--bg-surface);
      border-bottom: 1px solid var(--outline);
      display: none;
      flex-direction: column;
      justify-content: space-between;
      padding: 16px 0;
    }
    aside.console-sidebar.is-open { display: flex; }
    @media (min-width: 980px) {
      aside.console-sidebar {
        display: flex;
        position: sticky;
        top: 0;
        height: 100dvh;
        overflow-y: auto;
        border-bottom: none;
        border-right: 1px solid var(--outline);
      }
    }
    .sidebar-brand {
      padding: 4px 20px 18px;
      border-bottom: 1px solid var(--outline);
      display: flex;
      align-items: center;
      gap: 10px;
    }
    .brand-square { width: 10px; height: 10px; background: var(--accent); flex-shrink: 0; }
    .brand-name { font-size: 1.05rem; font-weight: 600; letter-spacing: -0.02em; color: var(--text-primary); text-decoration: none; }
    .nav-group { padding: 18px 12px 6px; }
    .nav-group-label {
      padding: 0 10px 8px;
      font-family: var(--font-mono);
      font-size: 0.7rem;
      letter-spacing: 0.06em;
      text-transform: uppercase;
      color: var(--text-secondary);
    }
    .nav-list { list-style: none; margin: 0; padding: 0; display: grid; gap: 2px; }
    .nav-link {
      min-height: 44px;
      padding: 8px 12px;
      border-radius: 2px;
      display: flex;
      align-items: center;
      color: var(--text-primary);
      text-decoration: none;
      font-size: 0.88rem;
      font-weight: 500;
    }
    .nav-link:hover { background: var(--bg-subtle); }
    .nav-link.active {
      background: var(--accent);
      color: var(--on-accent);
      font-weight: 600;
    }
    .sidebar-foot {
      padding: 16px 20px 4px;
      border-top: 1px solid var(--outline);
      font-family: var(--font-mono);
      font-size: 0.74rem;
      color: var(--text-secondary);
      display: grid;
      gap: 4px;
    }

    .console-body { min-width: 0; display: flex; flex-direction: column; }
    header.console-topbar {
      position: sticky;
      top: 0;
      z-index: 40;
      background: var(--bg-surface);
      border-bottom: 1px solid var(--outline);
      padding: 10px 16px;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
    }
    @media (min-width: 640px) { header.console-topbar { padding: 10px 32px; } }
    .topbar-left { display: flex; align-items: center; gap: 10px; flex: 1 1 180px; min-width: 0; max-width: 480px; }
    .mobile-menu-btn {
      min-height: 44px; padding: 0 12px; border: 1px solid var(--outline-strong);
      border-radius: 2px; background: var(--bg-surface); color: var(--text-primary);
      font-family: var(--font-mono); font-size: 0.8rem;
    }
    @media (min-width: 980px) { .mobile-menu-btn { display: none; } }
    .topbar-search-form { flex: 1; margin: 0; }
    .topbar-search {
      width: 100%; min-height: 42px; padding: 8px 12px;
      border: 1px solid var(--outline); border-radius: 2px;
      background: var(--bg-canvas); color: var(--text-primary); font: inherit; font-size: 0.86rem;
    }
    .topbar-right { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; font-size: 0.82rem; color: var(--text-secondary); }
    .theme-btn {
      min-height: 44px; padding: 4px; border-radius: 2px;
      border: 1px solid var(--outline-strong); background: var(--bg-surface);
      color: var(--text-primary); display: inline-flex; align-items: center; gap: 3px;
    }
    .theme-btn:hover { background: var(--bg-subtle); border-color: var(--text-primary); }
    .theme-icon-slot {
      width: 34px; height: 34px; border-radius: 2px;
      display: inline-flex; align-items: center; justify-content: center;
      color: var(--text-secondary);
    }
    :root:not([data-theme="dark"]) .theme-btn .theme-slot-sun { background: var(--bg-inverse); color: var(--text-inverse); }
    [data-theme="dark"] .theme-btn .theme-slot-moon { background: var(--bg-inverse); color: var(--text-inverse); }

    .container { width: 100%; max-width: 1140px; margin: 0 auto; padding: 32px 16px 64px; }
    @media (min-width: 640px) { .container { padding: 40px 36px 72px; } }

    h1, h2 { font-weight: 400; letter-spacing: -0.02em; color: var(--text-primary); }
    .cards {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(210px, 1fr));
      background: var(--outline);
      border: 1px solid var(--outline);
      gap: 1px;
      margin: 18px 0 26px;
    }
    .card { background: var(--bg-surface); padding: 18px 20px; border-radius: 0; border: none; }
    .card-label { font-family: var(--font-mono); font-size: 0.73rem; color: var(--text-secondary); text-transform: uppercase; letter-spacing: 0.05em; }
    .card-val { font-size: 1.55rem; font-weight: 500; margin-top: 6px; color: var(--text-primary); letter-spacing: -0.02em; }
    .panel { background: var(--bg-surface); border: 1px solid var(--outline); border-radius: 2px; padding: 24px; margin-bottom: 24px; }
    table { width: 100%; border-collapse: collapse; background: var(--bg-surface); border: 1px solid var(--outline); border-radius: 2px; }
    th, td { text-align: left; padding: 12px 14px; border-bottom: 1px solid var(--outline); vertical-align: top; font-size: 0.88rem; color: var(--text-primary); }
    th { background: var(--bg-subtle); font-family: var(--font-mono); font-size: 0.74rem; text-transform: uppercase; color: var(--text-secondary); letter-spacing: 0.04em; }
    a.link { color: var(--accent-text); text-decoration: underline; text-underline-offset: 3px; font-weight: 500; }
    .btn {
      display: inline-flex; align-items: center; justify-content: center;
      min-height: 40px; background: var(--accent); color: var(--on-accent);
      border: 1px solid var(--accent); border-radius: 2px; padding: 8px 16px;
      font-family: var(--font-mono); font-size: 0.8rem; font-weight: 500; text-decoration: none;
    }
    .btn:hover { background: var(--accent-hover); border-color: var(--accent-hover); }
    .btn-secondary {
      background: var(--bg-surface); color: var(--text-primary); border: 1px solid var(--outline-strong);
    }
    .btn-secondary:hover { background: var(--bg-subtle); border-color: var(--text-primary); }
    input, select, textarea {
      font: inherit; font-size: 0.9rem; min-height: 42px; padding: 8px 12px;
      border: 1px solid var(--outline-strong); border-radius: 2px;
      background: var(--bg-canvas); color: var(--text-primary);
    }
    .banner {
      padding: 12px 16px; border-radius: 2px; margin-bottom: 20px; font-size: 0.88rem;
      background: var(--ok-bg); border: 1px solid var(--outline); color: var(--ok-fg);
    }
    .status-bar {
      padding: 12px 16px; border-radius: 2px; margin-bottom: 18px; font-size: 0.84rem;
      background: var(--bg-surface) !important; border: 1px solid var(--outline) !important;
      color: var(--text-primary) !important; display: flex; justify-content: space-between;
      align-items: center; flex-wrap: wrap; gap: 10px;
    }
    [data-theme="dark"] [style*="color:#0f172a"],
    [data-theme="dark"] [style*="color: #0f172a"],
    [data-theme="dark"] [style*="color:#1e293b"],
    [data-theme="dark"] [style*="color: #1e293b"],
    [data-theme="dark"] [style*="color:#334155"],
    [data-theme="dark"] [style*="color: #334155"] { color: var(--text-primary) !important; }
    [data-theme="dark"] [style*="color:#475569"],
    [data-theme="dark"] [style*="color: #475569"],
    [data-theme="dark"] [style*="color:#64748b"],
    [data-theme="dark"] [style*="color: #64748b"],
    [data-theme="dark"] [style*="color:#94a3b8"],
    [data-theme="dark"] [style*="color: #94a3b8"] { color: var(--text-secondary) !important; }
    [data-theme="dark"] [style*="color:#b45309"],
    [data-theme="dark"] [style*="color: #b45309"] { color: #FDBA74 !important; }
    [data-theme="dark"] [style*="background:#fff"],
    [data-theme="dark"] [style*="background: #fff"],
    [data-theme="dark"] [style*="background:#f8fafc"],
    [data-theme="dark"] [style*="background: #f8fafc"],
    [data-theme="dark"] [style*="background:#eff6ff"],
    [data-theme="dark"] [style*="background: #eff6ff"] {
      background: var(--bg-subtle) !important;
      border-color: var(--outline) !important;
    }
  </style>
</head>
<body>
  <a class="skip-link" href="#main-content">Skip to main content</a>
  <div class="console-layout">
    <aside class="console-sidebar" id="app-sidebar" aria-label="Primary navigation">
      <div>
        <div class="sidebar-brand">
          <span class="brand-square" aria-hidden="true"></span>
          <a class="brand-name" href="/">${escapeHtml(opts.agentName)}</a>
        </div>
        <div class="nav-group">
          <div class="nav-group-label">Workspace</div>
          <ul class="nav-list">
            <li><a href="/" class="nav-link ${opts.activeNav === "overview" ? "active" : ""}" ${opts.activeNav === "overview" ? 'aria-current="page"' : ""}>Overview</a></li>
            <li><a href="/operations" class="nav-link ${opts.activeNav === "operations" ? "active" : ""}" ${opts.activeNav === "operations" ? 'aria-current="page"' : ""}>Operations</a></li>
            <li><a href="/items" class="nav-link ${opts.activeNav === "items" ? "active" : ""}" ${opts.activeNav === "items" ? 'aria-current="page"' : ""}>Items Explorer</a></li>
          </ul>
        </div>
        <div class="nav-group">
          <div class="nav-group-label">Governance</div>
          <ul class="nav-list">
            <li><a href="/actions" class="nav-link ${opts.activeNav === "actions" ? "active" : ""}" ${opts.activeNav === "actions" ? 'aria-current="page"' : ""}>Actions</a></li>
            <li><a href="/team" class="nav-link ${opts.activeNav === "team" ? "active" : ""}" ${opts.activeNav === "team" ? 'aria-current="page"' : ""}>Team &amp; Playbook</a></li>
            <li><a href="/memory" class="nav-link ${opts.activeNav === "memory" ? "active" : ""}" ${opts.activeNav === "memory" ? 'aria-current="page"' : ""}>Memory &amp; Learning</a></li>
          </ul>
        </div>
        <div class="nav-group">
          <div class="nav-group-label">Infrastructure</div>
          <ul class="nav-list">
            <li><a href="/agents" class="nav-link ${opts.activeNav === "agents" ? "active" : ""}" ${opts.activeNav === "agents" ? 'aria-current="page"' : ""}>Agents &amp; Cost</a></li>
          </ul>
        </div>
      </div>
      <div class="sidebar-foot">
        <span>${escapeHtml(opts.viewer.email)}</span>
        <span>Role: ${escapeHtml(opts.viewer.role)}</span>
      </div>
    </aside>

    <div class="console-body">
      <header class="console-topbar">
        <div class="topbar-left">
          <button type="button" class="mobile-menu-btn" id="app-menu-btn" aria-expanded="false" aria-controls="app-sidebar">Menu</button>
          <form class="topbar-search-form" method="GET" action="/items">
            <label for="global-item-search" class="sr-only">Search evaluated items</label>
            <input id="global-item-search" class="topbar-search" type="search" name="q" placeholder="Search items, owners, or sources..." />
          </form>
        </div>
        <div class="topbar-right">
          <a class="btn btn-secondary" href="/?refresh=1">Sync Latest</a>
          <button type="button" class="theme-btn" id="theme-toggle" aria-label="Switch to dark theme" aria-pressed="false" title="Switch light and dark theme">
            <span class="theme-icon-slot theme-slot-sun" aria-hidden="true">
              <svg class="theme-icon theme-icon-sun" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
                <circle cx="12" cy="12" r="4.2" />
                <line x1="12" y1="2.5" x2="12" y2="5" />
                <line x1="12" y1="19" x2="12" y2="21.5" />
                <line x1="2.5" y1="12" x2="5" y2="12" />
                <line x1="19" y1="12" x2="21.5" y2="12" />
                <line x1="5.3" y1="5.3" x2="7.1" y2="7.1" />
                <line x1="16.9" y1="16.9" x2="18.7" y2="18.7" />
                <line x1="18.7" y1="5.3" x2="16.9" y2="7.1" />
                <line x1="7.1" y1="16.9" x2="5.3" y2="18.7" />
              </svg>
            </span>
            <span class="theme-icon-slot theme-slot-moon" aria-hidden="true">
              <svg class="theme-icon theme-icon-moon" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
                <path d="M20.5 14.4A8.5 8.5 0 0 1 9.6 3.5a8.5 8.5 0 1 0 10.9 10.9Z" />
              </svg>
            </span>
          </button>
        </div>
      </header>
      <main id="main-content" class="container">
        ${opts.flashMessage ? `<div class="banner" role="status">${escapeHtml(opts.flashMessage)}</div>` : ""}
        ${opts.bodyHtml}
      </main>
    </div>
  </div>
  <script>
    (function () {
      const btn = document.getElementById("theme-toggle");
      function syncTheme() {
        const isDark = document.documentElement.getAttribute("data-theme") === "dark";
        if (btn) {
          btn.setAttribute("aria-pressed", isDark ? "true" : "false");
          btn.setAttribute("aria-label", isDark ? "Switch to light theme" : "Switch to dark theme");
        }
      }
      syncTheme();
      if (btn) {
        btn.addEventListener("click", function () {
          const next = document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
          document.documentElement.setAttribute("data-theme", next);
          try {
            sessionStorage.setItem("liftoff-session-theme", next);
            localStorage.setItem("liftoff-theme", next);
            localStorage.setItem("starlight-theme", next);
          } catch (e) {}
          syncTheme();
        });
      }
      const mb = document.getElementById("app-menu-btn");
      const sb = document.getElementById("app-sidebar");
      if (mb && sb) {
        mb.addEventListener("click", function () {
          const open = sb.classList.toggle("is-open");
          mb.setAttribute("aria-expanded", open ? "true" : "false");
        });
        document.addEventListener("keydown", function (ev) {
          if (ev.key === "Escape" && sb.classList.contains("is-open")) {
            sb.classList.remove("is-open");
            mb.setAttribute("aria-expanded", "false");
            mb.focus();
          }
        });
      }
    })();
  </script>
</body>
</html>`;
}

export function renderOverviewPage(opts: {
  agentName: string;
  viewer: ViewerContext;
  runs: RunRecord[];
  activeRun?: RunRecord;
  items: AgentItemRecord[];
  annotations: AnnotationRecord[];
  teamActivity?: TeamActivityEvent[];
  paused?: boolean;
  costSummary?: AgentInfraCostReport;
  proposedRulesCount?: number;
  pipelineStatus?: PipelineStatus | null;
  flashMessage?: string;
}): string {
  const {
    agentName,
    viewer,
    runs,
    activeRun,
    items,
    annotations,
    teamActivity = [],
    paused = false,
    costSummary,
    proposedRulesCount = 0,
    pipelineStatus,
    flashMessage,
  } = opts;

  const costAndStateBarHtml = costSummary
    ? `<div class="status-bar" style="background:#f8fafc;border-color:#e2e8f0;color:#334155;align-items:center;">
        <span>
          <strong>Platform &amp; Cost:</strong> ${escapeHtml(costSummary.hostSummary)} &nbsp;•&nbsp;
          <strong>Estimated hosting $${costSummary.standaloneMonthlyUsd.toFixed(2)}/mo</strong> ($${costSummary.monthToDateUsd.toFixed(2)} estimated month to date) &nbsp;•&nbsp;
          Model fees and additional usage excluded
          ${paused ? ' &nbsp;•&nbsp; <strong style="color:#b45309;">[SCHEDULE PAUSED]</strong>' : ""}
          &nbsp;•&nbsp; <a href="/agents" class="link" style="font-size:12px;">Manage Agents &amp; Cost &rarr;</a>
        </span>
        ${
          viewer.isAdmin
            ? `<form method="POST" action="/pause" style="margin:0;">
                <input type="hidden" name="paused" value="${paused ? "false" : "true"}" />
                <button type="submit" class="btn btn-secondary" style="padding:4px 10px;font-size:12px;">${
                  paused ? "Resume Agent" : "Pause Agent"
                }</button>
              </form>`
            : ""
        }
      </div>`
    : "";

  const proposedBannerHtml =
    proposedRulesCount > 0
      ? `<div class="status-bar" style="background:#fefce8;border-color:#fde047;color:#854d0e;">
          <span><strong>Self-Improvement:</strong> ${proposedRulesCount} proposed rule(s) learned from recent overrides are awaiting review.</span>
          <a href="/memory" style="color:#854d0e;font-weight:700;">Review &amp; Approve &rarr;</a>
        </div>`
      : "";

  const statusHtml = pipelineStatus
    ? `<div class="status-bar">
        <span><strong>Runner Status:</strong> <code>${escapeHtml(pipelineStatus.state)}</code> (${escapeHtml(pipelineStatus.stage)})</span>
        <span>Updated: ${escapeHtml(pipelineStatus.updatedAt || "-")}</span>
        ${pipelineStatus.delivery?.destinations.length ? `
          <details${pipelineStatus.delivery.failed || pipelineStatus.delivery.unknown ? " open" : ""}>
            <summary style="cursor:pointer">Notification delivery</summary>
            <ul>${pipelineStatus.delivery.destinations.map((d) =>
              `<li>${escapeHtml(d.id)} · <strong>${escapeHtml(d.status)}</strong>${d.attempt ? ` · attempt ${escapeHtml(String(d.attempt))}` : ""} · ${escapeHtml(d.reason)}</li>`
            ).join("")}</ul>
            ${pipelineStatus.delivery.failed || pipelineStatus.delivery.unknown
              ? `<p>Review run <code>${escapeHtml(pipelineStatus.runId)}</code> with <code>liftoff delivery list</code>. Check the destination before resolving an unconfirmed request.</p>`
              : ""}
          </details>` : ""}
      </div>`
    : "";

  const triggerControls = viewer.canEdit
    ? `<form method="POST" action="/trigger" style="margin:0;">
        <button type="submit" class="btn">Trigger Run Now</button>
      </form>`
    : "";

  if (!activeRun) {
    return pageShell({
      title: "Overview",
      agentName,
      viewer,
      activeNav: "overview",
      flashMessage,
      bodyHtml: `
        ${costAndStateBarHtml}
        ${statusHtml}
        <div class="panel" style="text-align:center;padding:36px 20px;">
          <h2 style="margin:0 0 8px;">No Runs Recorded Yet</h2>
          <p style="color:#64748b;margin:0 0 18px;">Run <code>npm run agent:run</code> (or <code>AGENT_CLI=mock npm run agent:run</code>) locally, or click Trigger Run Now if your cloud runner watcher is online.</p>
          ${triggerControls}
        </div>
      `,
    });
  }

  const runSelectorOptions = runs
    .map(
      (r) =>
        `<option value="${escapeHtml(r.runId)}" ${r.runId === activeRun.runId ? "selected" : ""}>${escapeHtml(r.runId)} (${escapeHtml(r.status)} • ${r.itemsActionRequired}/${r.itemsTotal} action)</option>`,
    )
    .join("");

  const actionItems = items.slice(0, 20);
  const rowsHtml =
    actionItems.length === 0
      ? `<tr><td colspan="6" style="text-align:center;color:#64748b;padding:20px;">No items recorded in this snapshot.</td></tr>`
      : actionItems
          .map(
            (item) => `
          <tr>
            <td style="font-family:ui-monospace,monospace;"><a class="link" href="/items/${encodeURIComponent(item.itemId)}?run=${encodeURIComponent(activeRun.runId)}">${escapeHtml(item.itemId)}</a></td>
            <td>
              <a class="link" href="/items/${encodeURIComponent(item.itemId)}?run=${encodeURIComponent(activeRun.runId)}">${escapeHtml(item.title)}</a>
              <div style="font-size:13px;color:#475569;margin-top:3px;">${escapeHtml(item.summary)}</div>
            </td>
            <td>${renderPriorityBadge(item.priority)}</td>
            <td>${item.actionRequired ? '<strong style="color:#b91c1c;">Action Required</strong>' : '<span style="color:#64748b;">Monitor</span>'}</td>
            <td>${escapeHtml(item.owner || "-")}</td>
            <td>${escapeHtml(item.nextStep || "-")}</td>
          </tr>`,
          )
          .join("");

  const runNotesForm = viewer.canEdit
    ? `<form method="POST" action="/annotations" style="display:flex;gap:10px;flex-wrap:wrap;margin-top:12px;">
        <input type="hidden" name="target_kind" value="run" />
        <input type="hidden" name="target_id" value="${escapeHtml(activeRun.runId)}" />
        <input type="hidden" name="form_kind" value="run_note" />
        <input type="hidden" name="redirect_to" value="/?run=${encodeURIComponent(activeRun.runId)}" />
        <input type="text" name="note" placeholder="Add context note for this run..." required style="flex:1;min-width:240px;" />
        <button type="submit" class="btn btn-secondary">Save Note</button>
      </form>`
    : "";

  const notesList =
    annotations.length === 0
      ? `<p style="color:#64748b;font-size:13px;margin:0;">No operator notes yet.</p>`
      : `<ul style="margin:0;padding-left:18px;font-size:14px;color:#334155;">
          ${annotations
            .map(
              (a) =>
                `<li style="margin-bottom:6px;"><strong>${escapeHtml(a.authorEmail)}</strong> (<code>${escapeHtml(a.targetKind)}:${escapeHtml(a.targetId)}</code>, ${escapeHtml(a.createdAt)}): ${escapeHtml(a.note)}</li>`,
            )
            .join("")}
        </ul>`;

  return pageShell({
    title: "Overview",
    agentName,
    viewer,
    activeNav: "overview",
    flashMessage,
    bodyHtml: `
      ${costAndStateBarHtml}
      ${statusHtml}
      ${proposedBannerHtml}
      <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:12px;">
        <form method="GET" action="/" style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <label for="run-select" style="font-size:13px;font-weight:600;color:#475569;">Snapshot:</label>
          <select id="run-select" name="run" onchange="this.form.submit()">${runSelectorOptions}</select>
        </form>
        <div style="display:flex;gap:8px;align-items:center;">
          <a class="btn btn-secondary" href="/items?run=${encodeURIComponent(activeRun.runId)}&format=csv">Export CSV</a>
          ${triggerControls}
        </div>
      </div>

      <div class="cards">
        <div class="card">
          <div class="card-label">Run Status</div>
          <div class="card-val">${escapeHtml(activeRun.status.toUpperCase())}</div>
        </div>
        <div class="card">
          <div class="card-label">Items Evaluated</div>
          <div class="card-val">${activeRun.itemsTotal}</div>
        </div>
        <div class="card">
          <div class="card-label">Action Required</div>
          <div class="card-val" style="color:${activeRun.itemsActionRequired > 0 ? "#b91c1c" : "#15803d"};">${activeRun.itemsActionRequired}</div>
        </div>
        <div class="card">
          <div class="card-label">CLI Engine</div>
          <div class="card-val" style="font-size:18px;">${escapeHtml(activeRun.cli)} (${escapeHtml(activeRun.mode)})</div>
        </div>
      </div>

      ${
        activeRun.summaryMarkdown
          ? `<section class="panel">
              <h2 style="margin:0 0 8px;font-size:16px;">Executive Briefing</h2>
              <pre style="white-space:pre-wrap;font-family:inherit;margin:0;font-size:14px;color:#1e293b;">${escapeHtml(activeRun.summaryMarkdown)}</pre>
            </section>`
          : ""
      }

      <section style="margin-bottom:20px;">
        <div style="display:flex;justify-content:space-between;align-items:baseline;margin-bottom:10px;">
          <h2 style="margin:0;font-size:17px;">Evaluated Signals &amp; Next Actions</h2>
          <a class="link" href="/items?run=${encodeURIComponent(activeRun.runId)}" style="font-size:13px;">Filter &amp; search all items &rarr;</a>
        </div>
        <table>
          <thead>
            <tr>
              <th>ID</th>
              <th>Title &amp; Summary</th>
              <th>Priority</th>
              <th>Disposition</th>
              <th>Owner</th>
              <th>Next Step</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
      </section>

      <section class="panel">
        <div style="display:flex;justify-content:space-between;align-items:baseline;flex-wrap:wrap;margin-bottom:10px;">
          <h2 style="margin:0;font-size:16px;">Shared Team Activity &amp; Notes</h2>
          <a class="link" href="/team" style="font-size:13px;">Invite teammates &amp; edit shared Playbook &rarr;</a>
        </div>
        ${
          teamActivity.length > 0
            ? `<ul style="margin:0 0 12px;padding-left:18px;font-size:13px;color:#334155;">
                ${teamActivity
                  .slice(0, 6)
                  .map(
                    (ev) =>
                      `<li style="margin-bottom:4px;"><strong>${escapeHtml(ev.actorEmail)}</strong>: ${escapeHtml(ev.summary)} <span style="color:#94a3b8;">(${escapeHtml(ev.createdAt)})</span></li>`,
                  )
                  .join("")}
              </ul>`
            : ""
        }
        ${notesList}
        ${runNotesForm}
      </section>
    `,
  });
}

export function renderItemsExplorerPage(opts: {
  agentName: string;
  viewer: ViewerContext;
  activeRun?: RunRecord;
  items: AgentItemRecord[];
  filters: {
    query: string;
    priority: string;
    actionOnly: boolean;
    assignedToMe?: boolean;
    source: string;
  };
}): string {
  const { agentName, viewer, activeRun, items, filters } = opts;
  if (!activeRun) {
    return pageShell({
      title: "Items Explorer",
      agentName,
      viewer,
      activeNav: "items",
      bodyHtml: `<div class="panel">No runs available yet.</div>`,
    });
  }

  const csvParams = new URLSearchParams({
    run: activeRun.runId,
    format: "csv",
  });
  if (filters.query) csvParams.set("q", filters.query);
  if (filters.priority) csvParams.set("priority", filters.priority);
  if (filters.actionOnly) csvParams.set("action_only", "1");
  if (filters.source) csvParams.set("source", filters.source);

  const rowsHtml =
    items.length === 0
      ? `<tr><td colspan="6" style="padding:20px;text-align:center;color:#64748b;">No items matched your filters.</td></tr>`
      : items
          .map(
            (i) => `
          <tr>
            <td style="font-family:ui-monospace,monospace;"><a class="link" href="/items/${encodeURIComponent(i.itemId)}?run=${encodeURIComponent(activeRun.runId)}">${escapeHtml(i.itemId)}</a></td>
            <td>
              <a class="link" href="/items/${encodeURIComponent(i.itemId)}?run=${encodeURIComponent(activeRun.runId)}">${escapeHtml(i.title)}</a>
              <div style="font-size:13px;color:#475569;margin-top:3px;">${escapeHtml(i.summary)}</div>
            </td>
            <td>${escapeHtml(i.source)}</td>
            <td>${renderPriorityBadge(i.priority)}</td>
            <td>${escapeHtml(i.owner)}</td>
            <td>${escapeHtml(i.nextStep)}</td>
          </tr>`,
          )
          .join("");

  return pageShell({
    title: "Items Explorer",
    agentName,
    viewer,
    activeNav: "items",
    bodyHtml: `
      <div class="panel">
        <form method="GET" action="/items" style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;">
          <input type="hidden" name="run" value="${escapeHtml(activeRun.runId)}" />
          <input type="search" name="q" value="${escapeHtml(filters.query)}" placeholder="Search ID, title, owner, summary..." style="flex:1;min-width:220px;" />
          <select name="priority">
            <option value="">All priorities</option>
            ${["critical", "high", "medium", "low"]
              .map(
                (p) =>
                  `<option value="${p}" ${filters.priority === p ? "selected" : ""}>${p.toUpperCase()}</option>`,
              )
              .join("")}
          </select>
          <label style="font-size:13px;display:flex;align-items:center;gap:5px;">
            <input type="checkbox" name="action_only" value="1" ${filters.actionOnly ? "checked" : ""} />
            Action required only
          </label>
          <label style="font-size:13px;display:flex;align-items:center;gap:5px;">
            <input type="checkbox" name="mine" value="1" ${filters.assignedToMe ? "checked" : ""} />
            Assigned to me
          </label>
          <button type="submit" class="btn">Filter</button>
          <a class="btn btn-secondary" href="/items?${csvParams.toString()}">Export CSV (${items.length})</a>
        </form>
      </div>
      <table>
        <thead>
          <tr>
            <th>ID</th>
            <th>Item</th>
            <th>Source</th>
            <th>Priority</th>
            <th>Owner</th>
            <th>Next Step</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>
    `,
  });
}

export function renderItemDetailPage(opts: {
  agentName: string;
  viewer: ViewerContext;
  item: AgentItemRecord;
  history: AgentItemRecord[];
  annotations: AnnotationRecord[];
  teamMembers?: TeamMemberRecord[];
  flashMessage?: string;
}): string {
  const { agentName, viewer, item, history, annotations, teamMembers = [], flashMessage } = opts;

  const memberDatalist =
    teamMembers.length > 0
      ? `<datalist id="team-owners-list">
          ${teamMembers
            .map(
              (m) =>
                `<option value="${escapeHtml(m.email)}">${escapeHtml(m.displayName)} (${escapeHtml(m.role)})</option>`,
            )
            .join("")}
        </datalist>`
      : "";

  const overrideForm = viewer.canEdit
    ? `<div class="panel">
        <h2 style="margin:0 0 12px;font-size:16px;">Team Assignment, Override &amp; Context Note</h2>
        <form method="POST" action="/annotations" style="display:grid;gap:12px;max-width:640px;">
          <input type="hidden" name="target_kind" value="item" />
          <input type="hidden" name="target_id" value="${escapeHtml(item.itemId)}" />
          <input type="hidden" name="form_kind" value="item_override" />
          <input type="hidden" name="redirect_to" value="/items/${encodeURIComponent(item.itemId)}?run=${encodeURIComponent(item.runId)}" />
          <div style="display:flex;gap:12px;flex-wrap:wrap;">
            <label style="font-size:13px;display:grid;gap:4px;">
              Override Priority
              <select name="priority">
                <option value="">Keep judged (${escapeHtml(item.priority)})</option>
                <option value="critical">CRITICAL</option>
                <option value="high">HIGH</option>
                <option value="medium">MEDIUM</option>
                <option value="low">LOW</option>
              </select>
            </label>
            <label style="font-size:13px;display:grid;gap:4px;">
              Disposition
              <select name="action_required">
                <option value="">Keep judged</option>
                <option value="true">Action Required</option>
                <option value="false">Handled / Monitor Only</option>
              </select>
            </label>
            <label style="font-size:13px;display:grid;gap:4px;">
              Assign Teammate (@owner)
              <input type="text" name="owner" list="team-owners-list" value="${escapeHtml(item.owner)}" placeholder="teammate@company.com" />
              ${memberDatalist}
            </label>
          </div>
          <label style="font-size:13px;display:grid;gap:4px;">
            Context / Audit Note (Tomorrow's AI run reads this!)
            <textarea name="note" rows="3" required placeholder="e.g. 'Assigned to Alex: pausing creative #4' or 'Ignore holiday promo spike'..."></textarea>
          </label>
          <div><button type="submit" class="btn">Save for Whole Team</button></div>
        </form>
      </div>`
    : "";

  const historyRows = history
    .map(
      (h) => `
      <tr>
        <td style="font-family:ui-monospace,monospace;">${escapeHtml(h.runId)}</td>
        <td>${renderPriorityBadge(h.priority)}</td>
        <td>${h.actionRequired ? "Action Required" : "Monitor"}</td>
        <td>${escapeHtml(h.owner)}</td>
        <td>${escapeHtml(h.nextStep)}</td>
      </tr>`,
    )
    .join("");

  const teamTrace = item.raw.teamTrace as TeamExecutionTrace | undefined;
  const teamTraceHtml = teamTrace
    ? `<div class="panel" style="border-color:#bae6fd;background:#f8fafc;">
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:10px;">
          <h2 style="margin:0;font-size:16px;">Multi-Agent Execution Trace</h2>
          <div style="font-size:12px;color:#0369a1;font-weight:600;">
            Orchestrator (<code>${escapeHtml(teamTrace.orchestratorCli)}</code>)
            &rarr; ${escapeHtml(teamTrace.assignedRole)} (<code>${escapeHtml(teamTrace.implementerCli)}</code>)
            &rarr; QA Reviewer (<code>${escapeHtml(teamTrace.reviewerCli)}</code> • ${
              teamTrace.reviewerApproved ? "Approved" : "Needs Review"
            }${teamTrace.revisionCount > 0 ? `, ${teamTrace.revisionCount} revision(s)` : ""})
          </div>
        </div>
        <div style="font-size:13px;color:#334155;margin-bottom:8px;">
          <strong>Objective:</strong> ${escapeHtml(teamTrace.objective)}<br/>
          <strong>Acceptance Criteria:</strong> ${escapeHtml(teamTrace.acceptanceCriteria)}
        </div>
        <div style="background:#fff;border:1px solid #e2e8f0;border-radius:8px;padding:12px;margin-bottom:8px;">
          <div style="font-size:11px;text-transform:uppercase;color:#64748b;font-weight:600;margin-bottom:4px;">Specialist Deliverable</div>
          <pre style="white-space:pre-wrap;font-family:inherit;margin:0;font-size:13px;color:#0f172a;">${escapeHtml(
            teamTrace.deliverableMarkdown,
          )}</pre>
        </div>
        <div style="font-size:13px;color:#475569;">
          <strong>QA Reviewer Verdict:</strong> ${escapeHtml(teamTrace.reviewerSummary)}
        </div>
      </div>`
    : "";

  return pageShell({
    title: item.itemId,
    agentName,
    viewer,
    activeNav: "items",
    flashMessage,
    bodyHtml: `
      <div style="margin-bottom:14px;">
        <a class="link" href="/items?run=${encodeURIComponent(item.runId)}">&larr; Back to Items Explorer</a>
      </div>
      <div class="panel">
        <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap;">
          <div>
            <div style="font-family:ui-monospace,monospace;font-size:13px;color:#64748b;">${escapeHtml(item.itemId)} • ${escapeHtml(item.source)}</div>
            <h1 style="margin:4px 0 8px;font-size:22px;">${escapeHtml(item.title)}</h1>
          </div>
          <div>${renderPriorityBadge(item.priority)}</div>
        </div>
        <p style="margin:8px 0;color:#1e293b;">${escapeHtml(item.summary)}</p>
        <div style="font-size:14px;color:#334155;margin-top:12px;">
          <strong>Owner:</strong> ${escapeHtml(item.owner)} &nbsp;|&nbsp;
          <strong>Next Step:</strong> ${escapeHtml(item.nextStep)} &nbsp;|&nbsp;
          <strong>Citations:</strong> <code>${escapeHtml(item.citations.join(", ") || "none")}</code>
        </div>
      </div>

      ${teamTraceHtml}

      ${overrideForm}

      <div class="panel">
        <h2 style="margin:0 0 10px;font-size:16px;">Operator Annotations (${annotations.length})</h2>
        ${
          annotations.length === 0
            ? `<p style="margin:0;color:#64748b;font-size:14px;">No annotations recorded for ${escapeHtml(item.itemId)}.</p>`
            : `<ul style="margin:0;padding-left:18px;font-size:14px;">${annotations
                .map(
                  (a) =>
                    `<li style="margin-bottom:6px;"><strong>${escapeHtml(a.authorEmail)}</strong> (${escapeHtml(a.createdAt)}): ${escapeHtml(a.note)}</li>`,
                )
                .join("")}</ul>`
        }
      </div>

      <h2 style="font-size:16px;margin:20px 0 10px;">Longitudinal Run History</h2>
      <table>
        <thead>
          <tr><th>Run ID</th><th>Priority</th><th>Disposition</th><th>Owner</th><th>Next Step</th></tr>
        </thead>
        <tbody>${historyRows}</tbody>
      </table>
    `,
  });
}

export function renderMemoryPage(opts: {
  agentName: string;
  viewer: ViewerContext;
  selfImproveMode: string;
  compactedSummary: string;
  recentMemory: MemoryEntryRecord[];
  proposedRules: LearnedRuleRecord[];
  activeRules: LearnedRuleRecord[];
  flashMessage?: string;
}): string {
  const {
    agentName,
    viewer,
    selfImproveMode,
    compactedSummary,
    recentMemory,
    proposedRules,
    activeRules,
    flashMessage,
  } = opts;

  const renderRuleActions = (rule: LearnedRuleRecord): string => {
    if (!viewer.canEdit) return "";
    if (rule.status === "proposed") {
      return `
        <div style="display:flex;gap:8px;margin-top:8px;">
          <form method="POST" action="/annotations" style="margin:0;">
            <input type="hidden" name="target_kind" value="rule" />
            <input type="hidden" name="target_id" value="${escapeHtml(rule.id)}" />
            <input type="hidden" name="form_kind" value="rule_decision" />
            <input type="hidden" name="status" value="active" />
            <input type="hidden" name="redirect_to" value="/memory" />
            <button type="submit" class="btn" style="background:#15803d;">Approve Rule</button>
          </form>
          <form method="POST" action="/annotations" style="margin:0;">
            <input type="hidden" name="target_kind" value="rule" />
            <input type="hidden" name="target_id" value="${escapeHtml(rule.id)}" />
            <input type="hidden" name="form_kind" value="rule_decision" />
            <input type="hidden" name="status" value="dismissed" />
            <input type="hidden" name="redirect_to" value="/memory" />
            <button type="submit" class="btn btn-secondary">Dismiss</button>
          </form>
        </div>`;
    }
    return `
      <form method="POST" action="/annotations" style="margin:0;">
        <input type="hidden" name="target_kind" value="rule" />
        <input type="hidden" name="target_id" value="${escapeHtml(rule.id)}" />
        <input type="hidden" name="form_kind" value="rule_decision" />
        <input type="hidden" name="status" value="dismissed" />
        <input type="hidden" name="redirect_to" value="/memory" />
        <button type="submit" class="btn btn-secondary" style="padding:5px 10px;font-size:12px;">Retire</button>
      </form>`;
  };

  const proposedHtml =
    proposedRules.length === 0
      ? `<p style="margin:0;color:#64748b;font-size:14px;">No pending rule proposals right now.</p>`
      : proposedRules
          .map(
            (r) => `
          <div style="border:1px solid #fde047;background:#fefce8;border-radius:8px;padding:14px;margin-bottom:10px;">
            <div style="font-weight:600;color:#0f172a;">${escapeHtml(r.ruleText)}</div>
            <div style="font-size:13px;color:#475569;margin-top:4px;">Why proposed: ${escapeHtml(r.rationale)}</div>
            ${renderRuleActions(r)}
          </div>`,
          )
          .join("");

  const activeHtml =
    activeRules.length === 0
      ? `<p style="margin:0;color:#64748b;font-size:14px;">No learned rules active yet. Override an item or teach a rule below!</p>`
      : activeRules
          .map(
            (r) => `
          <div style="border:1px solid #e2e8f0;border-radius:8px;padding:12px 14px;margin-bottom:8px;display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;">
            <div>
              <div style="font-weight:600;color:#0f172a;">${escapeHtml(r.ruleText)}</div>
              <div style="font-size:12px;color:#64748b;margin-top:3px;">Source: ${escapeHtml(r.source)}${r.approvedBy ? ` • Approved by ${escapeHtml(r.approvedBy)}` : ""}</div>
            </div>
            ${renderRuleActions(r)}
          </div>`,
          )
          .join("");

  const teachForm = viewer.canEdit
    ? `<form method="POST" action="/annotations" style="display:flex;gap:10px;flex-wrap:wrap;margin-top:14px;">
        <input type="hidden" name="target_kind" value="rule" />
        <input type="hidden" name="target_id" value="" />
        <input type="hidden" name="form_kind" value="manual_rule" />
        <input type="hidden" name="redirect_to" value="/memory" />
        <input type="text" name="note" placeholder="Add a permanent rule (e.g. 'Treat Stripe webhook 5xx above 2% as critical')..." required style="flex:1;min-width:260px;" />
        <button type="submit" class="btn">Add Active Rule</button>
      </form>`
    : "";

  const recentMemHtml =
    recentMemory.length === 0
      ? `<p style="margin:0;color:#64748b;font-size:14px;">No recent uncompacted run notes.</p>`
      : `<ul style="margin:0;padding-left:18px;font-size:14px;color:#334155;">
          ${recentMemory
            .map(
              (m) =>
                `<li style="margin-bottom:6px;"><code>${escapeHtml(m.runId)}</code> (${escapeHtml(m.createdAt)}): ${escapeHtml(m.summary)}</li>`,
            )
            .join("")}
        </ul>`;

  return pageShell({
    title: "Memory & Self-Improvement",
    agentName,
    viewer,
    activeNav: "memory",
    flashMessage,
    bodyHtml: `
      <div class="status-bar">
        <span><strong>Self-Improvement Mode:</strong> <code>${escapeHtml(selfImproveMode)}</code> (Memory &amp; learned rules sync durably to cloud storage so VM restarts never lose context)</span>
      </div>

      <section class="panel">
        <h2 style="margin:0 0 10px;font-size:17px;">Proposed Self-Improvement Rules (${proposedRules.length})</h2>
        ${proposedHtml}
      </section>

      <section class="panel">
        <h2 style="margin:0 0 10px;font-size:17px;">Active Learned Rules (${activeRules.length})</h2>
        ${activeHtml}
        ${teachForm}
      </section>

      <section class="panel">
        <h2 style="margin:0 0 8px;font-size:17px;">Compacted Long-Term Memory</h2>
        ${
          compactedSummary
            ? `<pre style="white-space:pre-wrap;font-family:inherit;margin:0;font-size:14px;color:#1e293b;">${escapeHtml(compactedSummary)}</pre>`
            : `<p style="margin:0;color:#64748b;font-size:14px;">Long-term compaction triggers automatically once recent run notes reach threshold (or run <code>liftoff compact</code>).</p>`
        }
      </section>

      <section class="panel">
        <h2 style="margin:0 0 10px;font-size:17px;">Recent Episodic Run Notes (${recentMemory.length})</h2>
        ${recentMemHtml}
      </section>
    `,
  });
}

export function renderAgentsAndCostPage(opts: {
  agentName: string;
  currentSlug: string;
  viewer: ViewerContext;
  fleetAgents: FleetAgentSummary[];
  costReport: FleetInfraCostReport;
  teamSpec: TeamConfigSpec;
  peers?: PeerAgentSpec[];
  activeAccountLabel?: string;
  fallbackChainLabels?: string[];
  quotaPolicy?: QuotaExhaustionPolicy;
  continuationCheckpoint?: ContinuationCheckpoint | null;
  guardrailLedger?: OrgGuardrailLedgerSummary;
  flashMessage?: string;
}): string {
  const {
    agentName,
    currentSlug,
    viewer,
    fleetAgents,
    costReport,
    teamSpec,
    peers = [],
    activeAccountLabel = "claude",
    fallbackChainLabels = [],
    quotaPolicy = "automatic",
    continuationCheckpoint = null,
    guardrailLedger,
    flashMessage,
  } = opts;

  const activeCount = fleetAgents.filter((a) => a.runtime.state === "Running").length;
  const pausedCount = fleetAgents.filter((a) => a.paused).length;

  const fleetRowsHtml = fleetAgents
    .map((ag) => {
      const stateBadge = `<strong>${escapeHtml(ag.runtime.state)}</strong>
        <div>${escapeHtml(describeRunStatus(ag.runtime))}</div>`;
      const shareNote =
        ag.coHostedAgentsCount > 1
          ? `<div style="font-size:12px;color:#15803d;margin-top:2px;">Shared server (${ag.coHostedAgentsCount} agents) &bull; $${ag.effectiveMonthlyUsd.toFixed(2)}/mo share</div>`
          : `<div style="font-size:12px;color:#64748b;margin-top:2px;">$${ag.effectiveMonthlyUsd.toFixed(2)}/mo server cost</div>`;

      const controlsHtml = viewer.isAdmin
        ? `<div style="display:flex;gap:6px;flex-wrap:wrap;">
            <form method="POST" action="/agents/action" style="margin:0;">
              <input type="hidden" name="action" value="${ag.paused ? "resume" : "pause"}" />
              <input type="hidden" name="slug" value="${escapeHtml(ag.slug)}" />
              <button type="submit" class="btn btn-secondary" style="padding:5px 10px;font-size:12px;">${
                ag.paused ? "Resume" : "Pause"
              }</button>
            </form>
            ${
              ag.slug !== currentSlug
                ? `<form method="POST" action="/agents/action" style="margin:0;" onsubmit="return confirm('Remove this agent from your fleet list?');">
                    <input type="hidden" name="action" value="remove" />
                    <input type="hidden" name="slug" value="${escapeHtml(ag.slug)}" />
                    <button type="submit" class="btn btn-secondary" style="padding:5px 10px;font-size:12px;color:#b91c1c;">Remove</button>
                  </form>`
                : ""
            }
          </div>`
        : "-";

      return `
        <tr>
          <td>
            <strong>${escapeHtml(ag.name)}</strong> ${ag.slug === currentSlug ? '<span style="font-size:11px;color:#2563eb;">(this dashboard)</span>' : ""}
            <div style="font-size:12px;color:#64748b;"><code>${escapeHtml(ag.slug)}</code></div>
          </td>
          <td>${stateBadge}</td>
          <td>
            <strong>${escapeHtml(ag.cli.toUpperCase())}</strong> &bull; ${escapeHtml(ag.schedule)}
          </td>
          <td>
            ${escapeHtml(ag.hostSummary)}
            ${shareNote}
          </td>
          <td>${controlsHtml}</td>
        </tr>`;
    })
    .join("");

  const addAgentFormHtml = viewer.isAdmin
    ? `<section class="panel">
        <h2 style="margin:0 0 6px;font-size:17px;">+ Add Another Autonomous Agent</h2>
        <p style="margin:0 0 14px;font-size:13px;color:#475569;">Create an additional scheduled agent in one click. Leave the checkbox checked to run it on your existing server for <strong>$0.00/mo extra infrastructure cost</strong>.</p>
        <form method="POST" action="/agents/action" style="display:grid;gap:12px;">
          <input type="hidden" name="action" value="add" />
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:10px;">
            <input type="text" name="agent_name" placeholder="Agent Name (e.g. Churn Signal Radar)" required />
            <select name="cli">
              <option value="claude">Claude Subscription</option>
              <option value="codex">ChatGPT Codex Subscription</option>
              <option value="gemini">Google Gemini Subscription</option>
              <option value="grok">xAI Grok Build Subscription</option>
              <option value="muse">Meta Muse Code Subscription</option>
              <option value="ollama">Open-Source via Ollama (Llama / Qwen / DeepSeek)</option>
              <option value="openai-compat">OpenAI-Compatible (vLLM / LM Studio / LocalAI)</option>
              <option value="opencode">OpenCode CLI</option>
            </select>
            <input type="text" name="schedule" value="Weekdays at 8:30am" placeholder="e.g. Every hour, Weekdays at 9am" required />
          </div>
          <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;">
            <label style="display:flex;align-items:center;gap:8px;font-size:13px;font-weight:500;">
              <input type="checkbox" name="share_host" value="true" checked />
              Put on my existing server so it adds <strong>$0.00/mo</strong> extra server cost
            </label>
            <button type="submit" class="btn">Create New Agent</button>
          </div>
        </form>
      </section>`
    : "";

  const roleEntries = Object.entries(teamSpec.implementers);
  const rolesRowsHtml = roleEntries
    .map(([role, spec]) => {
      const isPaused = spec.enabled === false;
      const badge = isPaused
        ? '<span style="color:#92400e;font-weight:600;">Paused</span>'
        : '<span style="color:#166534;font-weight:600;">Active</span>';
      const actions = viewer.isAdmin
        ? `<div style="display:flex;gap:6px;flex-wrap:wrap;">
            <form method="POST" action="/agents/action" style="margin:0;">
              <input type="hidden" name="action" value="${isPaused ? "resume-role" : "pause-role"}" />
              <input type="hidden" name="role_name" value="${escapeHtml(role)}" />
              <button type="submit" class="btn btn-secondary" style="padding:4px 9px;font-size:12px;">${
                isPaused ? "Resume" : "Pause"
              }</button>
            </form>
            ${
              roleEntries.length > 1
                ? `<form method="POST" action="/agents/action" style="margin:0;">
                    <input type="hidden" name="action" value="remove-role" />
                    <input type="hidden" name="role_name" value="${escapeHtml(role)}" />
                    <button type="submit" class="btn btn-secondary" style="padding:4px 9px;font-size:12px;color:#b91c1c;">Remove</button>
                  </form>`
                : ""
            }
          </div>`
        : "-";
      return `<tr>
        <td><strong>${escapeHtml(role)}</strong></td>
        <td>${badge}</td>
        <td>${escapeHtml(spec.cli === "inherit" ? "Same as main agent" : spec.cli)}</td>
        <td>${actions}</td>
      </tr>`;
    })
    .join("");

  const addRoleFormHtml = viewer.isAdmin
    ? `<form method="POST" action="/agents/action" style="display:flex;gap:8px;flex-wrap:wrap;margin-top:14px;">
        <input type="hidden" name="action" value="add-role" />
        <input type="text" name="role_name" placeholder="New sub-agent role (e.g. copywriter)" required style="min-width:200px;" />
        <select name="cli">
          <option value="inherit">Same as main agent</option>
          <option value="claude">Claude</option>
          <option value="codex">ChatGPT Codex</option>
          <option value="gemini">Google Gemini</option>
          <option value="grok">xAI Grok Build</option>
          <option value="muse">Meta Muse Code</option>
          <option value="ollama">Ollama (Open-Source)</option>
          <option value="openai-compat">vLLM / LM Studio / OpenAI-Compat</option>
          <option value="opencode">OpenCode</option>
        </select>
        <input type="text" name="instructions" placeholder="Instructions for this specialist..." style="flex:1;min-width:240px;" />
        <button type="submit" class="btn btn-secondary">+ Add Sub-Agent</button>
      </form>`
    : "";

  const costBreakdownHtml = costReport.agents
    .map(
      (ag) => `
      <div style="border-top:1px solid #f1f5f9;padding-top:12px;margin-top:12px;">
        <div style="display:flex;justify-content:space-between;align-items:baseline;flex-wrap:wrap;">
          <strong>${escapeHtml(ag.name)}: ${escapeHtml(ag.platformLabel)}</strong>
          <span style="font-weight:700;">$${ag.effectiveMonthlyUsd.toFixed(2)}/mo</span>
        </div>
        <ul style="margin:6px 0 0;padding-left:18px;font-size:13px;color:#475569;">
          ${ag.lineItems
            .map(
              (li) =>
                `<li><strong>${escapeHtml(li.label)}:</strong> $${li.monthlyUsd.toFixed(2)}/mo (${escapeHtml(li.note)})</li>`,
            )
            .join("")}
        </ul>
      </div>`,
    )
    .join("");

  const capacityBannerHtml = costReport.hostCapacityAssessments
    .map((cap) => {
      if (cap.status === "healthy") {
        return `<div style="background:#f0fdf4;border:1px solid #86efac;color:#14532d;border-radius:10px;padding:12px 16px;margin-bottom:16px;font-size:13px;">
          <strong>Server Capacity Check (${escapeHtml(cap.hostLabel)}):</strong> ${escapeHtml(cap.summary)}
        </div>`;
      }
      const isCrit = cap.status === "upgrade_recommended";
      const bg = isCrit ? "#fef2f2" : "#fffbeb";
      const border = isCrit ? "#fca5a5" : "#fcd34d";
      const fg = isCrit ? "#7f1d1d" : "#78350f";
      const up = cap.recommendedUpgrade;
      return `<div style="background:${bg};border:1px solid ${border};color:${fg};border-radius:10px;padding:14px 16px;margin-bottom:16px;font-size:13px;">
        <div style="font-weight:700;font-size:14px;margin-bottom:4px;">${
          isCrit ? "VM Upgrade Recommended" : "Server Memory Headroom Warning"
        }: ${escapeHtml(cap.hostLabel)}</div>
        <div>${escapeHtml(cap.summary)}</div>
        ${
          cap.reasons.length > 0
            ? `<ul style="margin:6px 0 6px;padding-left:18px;">${cap.reasons
                .map((r) => `<li>${escapeHtml(r)}</li>`)
                .join("")}</ul>`
            : ""
        }
        ${
          up
            ? `<div style="margin-top:8px;padding-top:8px;border-top:1px solid ${border};">
                <div><strong>Price Difference:</strong> ${escapeHtml(up.currentTierLabel)} ($${up.currentMonthlyUsd.toFixed(2)}/mo) &rarr; <strong>${escapeHtml(up.nextTierLabel)} ($${up.nextMonthlyUsd.toFixed(2)}/mo)</strong> = <strong>+$${up.monthlyDeltaUsd.toFixed(2)}/mo</strong></div>
                <div style="margin-top:3px;"><strong>How to upgrade:</strong> <code>${escapeHtml(up.configHint)}</code></div>
                <div style="margin-top:3px;"><strong>Scale-out option:</strong> ${escapeHtml(up.scaleOutHint)}</div>
              </div>`
            : ""
        }
      </div>`;
    })
    .join("");

  const peersRowsHtml =
    peers.length === 0
      ? `<p style="margin:0 0 12px;font-size:13px;color:#64748b;">No remote peer VMs linked yet. Link agents running on DigitalOcean, Render, Railway, Fly.io, GCP, or Hetzner below so they share findings and dispatch handoffs over HTTPS.</p>`
      : `<table style="margin-bottom:12px;">
          <thead>
            <tr>
              <th>Peer Agent</th>
              <th>Platform</th>
              <th>Endpoint URL</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            ${peers
              .map(
                (p) => `<tr>
                  <td><strong>${escapeHtml(p.name)}</strong> (<code>${escapeHtml(p.slug)}</code>)</td>
                  <td>${escapeHtml(p.platform ?? "remote")}</td>
                  <td><code>${escapeHtml(p.url)}</code></td>
                  <td>${
                    viewer.isAdmin
                      ? `<form method="POST" action="/agents/action" style="margin:0;">
                          <input type="hidden" name="action" value="unlink-peer" />
                          <input type="hidden" name="peer_slug" value="${escapeHtml(p.slug)}" />
                          <button type="submit" class="btn btn-secondary" style="padding:4px 9px;font-size:12px;color:#b91c1c;">Unlink</button>
                        </form>`
                      : "-"
                  }</td>
                </tr>`,
              )
              .join("")}
          </tbody>
        </table>`;

  const linkPeerFormHtml = viewer.isAdmin
    ? `<form method="POST" action="/agents/action" style="display:flex;gap:8px;flex-wrap:wrap;">
        <input type="hidden" name="action" value="link-peer" />
        <input type="text" name="peer_slug" placeholder="Peer slug (e.g. render-renewals)" required style="min-width:180px;" />
        <select name="peer_platform">
          <option value="digitalocean">DigitalOcean</option>
          <option value="render">Render</option>
          <option value="railway">Railway</option>
          <option value="fly">Fly.io</option>
          <option value="gcp">Google Cloud</option>
          <option value="hetzner">Hetzner / VPS</option>
        </select>
        <input type="url" name="peer_url" placeholder="https://peer-agent.onrender.com" required style="flex:1;min-width:240px;" />
        <button type="submit" class="btn btn-secondary">Link Remote Peer</button>
      </form>`
    : "";

  const checkpointFromLabel = continuationCheckpoint
    ? `${continuationCheckpoint.fromCli}${
        continuationCheckpoint.fromAccountProfile
          ? `:${continuationCheckpoint.fromAccountProfile}`
          : ""
      }`
    : "";
  const quotaPausedBannerHtml = continuationCheckpoint
    ? `<div style="background:#fffbeb;border:1px solid #f59e0b;color:#78350f;border-radius:10px;padding:14px 16px;margin-bottom:16px;font-size:13px;">
        <div style="font-weight:700;font-size:14px;margin-bottom:4px;">Usage Limit Reached on <code>${escapeHtml(checkpointFromLabel)}</code>: Mid-Task Progress Saved</div>
        <div>Interrupted run <code>${escapeHtml(continuationCheckpoint.interruptedRunId)}</code> preserved ${continuationCheckpoint.cachedStepsCount} cached step(s)${
          continuationCheckpoint.modifiedWorkspaceFiles.length > 0
            ? ` and ${continuationCheckpoint.modifiedWorkspaceFiles.length} workspace file(s)`
            : ""
        }. Reason: ${escapeHtml(continuationCheckpoint.failureReason)}</div>
        ${
          viewer.isAdmin && fallbackChainLabels.length > 0
            ? `<form method="POST" action="/agents/action" style="margin-top:10px;">
                <input type="hidden" name="action" value="rotate-and-resume" />
                <button type="submit" class="btn">Switch to Next Account (${escapeHtml(fallbackChainLabels[0] ?? "")}) &amp; Resume Unfinished Work</button>
              </form>`
            : `<div style="margin-top:6px;">Run <code>liftoff switch-account &lt;target&gt; --resume</code> to pick up from this checkpoint.</div>`
        }
      </div>`
    : "";

  const fullChainPreview = [activeAccountLabel, ...fallbackChainLabels].join(" \u2192 ");
  const failoverPanelHtml = `<section class="panel">
      <h2 style="margin:0 0 6px;font-size:17px;">Multi-Account Bounce-Back Chain &amp; Usage Alerts</h2>
      <p style="margin:0 0 12px;font-size:13px;color:#475569;">Active bounce-back order: <code>${escapeHtml(fullChainPreview)}</code> (${
        quotaPolicy === "pause"
          ? "Pause &amp; Advise before switching"
          : "Automatic multi-hop cascade"
      }). Chain additional accounts on the same model (e.g. <code>codex:seat2,codex:seat3</code>) or across models (<code>claude:team,gemini,ollama</code>).</p>
      ${
        viewer.isAdmin
          ? `<form method="POST" action="/agents/action" style="display:grid;gap:10px;">
              <input type="hidden" name="action" value="save-failover-chain" />
              <div style="display:grid;grid-template-columns:2fr 1fr auto;gap:10px;align-items:center;">
                <input type="text" name="fallback_chain" value="${escapeHtml(fallbackChainLabels.join(","))}" placeholder="e.g. codex:seat2,codex:seat3,claude:team,ollama" />
                <select name="quota_policy">
                  <option value="automatic" ${quotaPolicy === "automatic" ? "selected" : ""}>Automatic Cascade (1 &rarr; 2 &rarr; 3 &rarr; 4)</option>
                  <option value="pause" ${quotaPolicy === "pause" ? "selected" : ""}>Pause &amp; Advise Me Before Switching</option>
                </select>
                <button type="submit" class="btn btn-secondary">Save Failover Settings</button>
              </div>
            </form>`
          : ""
      }
    </section>`;

  const guardrailLedgerHtml = guardrailLedger
    ? `<section class="panel" id="team-guardrails-ledger">
        <h2 style="margin:0 0 6px;font-size:17px;">Managed Team Guardrails &amp; Protected Saves (Claude Code &amp; Codex)</h2>
        <p style="margin:0 0 12px;font-size:13px;color:#475569;">Enforces real-time <code>PreToolUse</code> blast-radius rules across non-technical seats (<code>marketer</code>, <code>analyst</code>, <code>operator</code>) and saves SHA-256 verified session deliverables off laptops via <code>liftoff guard enroll</code>.</p>
        <div style="display:flex;gap:16px;flex-wrap:wrap;font-size:13px;margin-bottom:12px;">
          <span><strong>Enrolled Seats:</strong> ${guardrailLedger.totals.enrolledSeats}</span>
          <span><strong>Blocked Risky Calls:</strong> ${guardrailLedger.totals.blockedCount}</span>
          <span><strong>Staged in /actions:</strong> ${guardrailLedger.totals.stagedApprovalsCount}</span>
          <span><strong>Protected Saves:</strong> ${guardrailLedger.totals.protectedSavesCount}</span>
        </div>
        ${
          guardrailLedger.seats.length > 0
            ? `<table>
                <thead>
                  <tr>
                    <th>Teammate</th>
                    <th>Role Profile</th>
                    <th>Draft Branch / Sandbox</th>
                    <th>Last Active</th>
                  </tr>
                </thead>
                <tbody>
                  ${guardrailLedger.seats
                    .slice(0, 12)
                    .map(
                      (seat) => `<tr>
                        <td><code>${escapeHtml(seat.actorEmail)}</code></td>
                        <td><strong>${escapeHtml(seat.role)}</strong></td>
                        <td><code>${escapeHtml(seat.draftBranch ?? seat.sandboxDir ?? "workspace")}</code></td>
                        <td>${escapeHtml(seat.lastActiveAt)}</td>
                      </tr>`,
                    )
                    .join("")}
                </tbody>
              </table>`
            : `<p style="margin:0;font-size:13px;color:#64748b;">No seats enrolled yet. Run <code>npx @tntgrowth/liftoff guard enroll --role marketer --user teammate@company.com</code> to enable real-time laptop &amp; cloud guardrails.</p>`
        }
        ${
          guardrailLedger.protectedSaves.length > 0
            ? `<div style="margin-top:12px;font-size:13px;">
                <strong>Recent Protected Session Saves:</strong>
                <ul style="margin:6px 0 0;padding-left:18px;">
                  ${guardrailLedger.protectedSaves
                    .slice(0, 6)
                    .map(
                      (sv) =>
                        `<li><code>${escapeHtml(sv.sessionId)}</code> by <code>${escapeHtml(sv.actorEmail)}</code> (${sv.files.length} file(s), sha256:<code>${escapeHtml(sv.contentDigest.slice(0, 12))}</code>${sv.draftBranch ? `, branch <code>${escapeHtml(sv.draftBranch)}</code>` : ""})</li>`,
                    )
                    .join("")}
                </ul>
              </div>`
            : ""
        }
      </section>`
    : "";

  return pageShell({
    title: "Agents & Cost",
    agentName,
    viewer,
    activeNav: "agents",
    flashMessage,
    bodyHtml: `
      ${quotaPausedBannerHtml}
      ${capacityBannerHtml}
      <div class="cards">
        <div class="card">
          <div class="card-label">AI plan and usage</div>
          <div class="card-val">Separate</div>
          <div style="font-size:12px;color:#64748b;margin-top:4px;">Check your model provider's bill</div>
        </div>
        <div class="card">
          <div class="card-label">Estimated monthly hosting</div>
          <div class="card-val">$${costReport.totalMonthlyUsd.toFixed(2)} / mo</div>
          <div style="font-size:12px;color:#64748b;margin-top:4px;">Across all ${fleetAgents.length} agent(s)</div>
        </div>
        <div class="card">
          <div class="card-label">Estimated month to date</div>
          <div class="card-val">$${costReport.totalMonthToDateUsd.toFixed(2)}</div>
          <div style="font-size:12px;color:#64748b;margin-top:4px;">Day ${costReport.daysElapsedInMonth} of ${costReport.daysInMonth}</div>
        </div>
        <div class="card">
          <div class="card-label">Your Agent Fleet</div>
          <div class="card-val" style="font-size:20px;">${activeCount} Running${pausedCount > 0 ? ` • ${pausedCount} Paused` : ""}</div>
          <div style="font-size:12px;color:#64748b;margin-top:4px;">${
            costReport.totalEstimatedApiSavingsUsd > 0
              ? `~$${costReport.totalEstimatedApiSavingsUsd.toFixed(2)} API bills saved this month`
              : "Pause or add agents anytime below"
          }</div>
        </div>
      </div>

      <section style="margin-bottom:20px;">
        <h2 style="margin:0 0 10px;font-size:17px;">Your Autonomous Agents</h2>
        <table>
          <thead>
            <tr>
              <th>Agent</th>
              <th>Status</th>
              <th>Subscription &amp; Schedule</th>
              <th>Platform &amp; Monthly Cost</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            ${fleetRowsHtml}
          </tbody>
        </table>
      </section>

      ${addAgentFormHtml}

      ${failoverPanelHtml}

      ${guardrailLedgerHtml}

      <section class="panel">
        <h2 style="margin:0 0 6px;font-size:17px;">Infrastructure Cost Breakdown</h2>
        <p style="margin:0;font-size:13px;color:#64748b;">Calculated from your server platform (Google Cloud, DigitalOcean, Hetzner, Lightsail, Cloudflare, Fly.io, Render, Railway, or Docker) with shared servers counted once.</p>
        ${costBreakdownHtml}
      </section>

      <section class="panel">
        <h2 style="margin:0 0 6px;font-size:17px;">Cross-VM &amp; Cross-Cloud Peer Mesh</h2>
        <p style="margin:0 0 12px;font-size:13px;color:#64748b;">Connect agents living on separate VMs or different platforms (e.g. DigitalOcean &harr; Render &harr; Railway &harr; GCP) using HMAC-authenticated HTTPS (<code>AGENT_MESH_SECRET</code>).</p>
        ${peersRowsHtml}
        ${linkPeerFormHtml}
      </section>

      <section class="panel">
        <h2 style="margin:0 0 6px;font-size:17px;">Team Sub-Agents (Optional Multi-Agent Roles)</h2>
        <p style="margin:0 0 12px;font-size:13px;color:#64748b;">When running in Multi-Agent Team mode, your Orchestrator delegates work to these specialist roles.</p>
        <table>
          <thead>
            <tr>
              <th>Specialist Role</th>
              <th>Status</th>
              <th>Subscription</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            ${rolesRowsHtml}
          </tbody>
        </table>
        ${addRoleFormHtml}
      </section>
    `,
  });
}

export function renderTeamMultiplayerPage(opts: {
  agentName: string;
  viewer: ViewerContext;
  members: TeamMemberRecord[];
  activity: TeamActivityEvent[];
  playbook: SharedPlaybookState;
  sharedArtifact: SharedArtifactState;
  trustDial?: TrustGraduationReadiness;
  clientShareLinks?: ClientShareLinkRecord[];
  flashMessage?: string;
}): string {
  const {
    agentName,
    viewer,
    members,
    activity,
    playbook,
    sharedArtifact,
    trustDial,
    clientShareLinks = [],
    flashMessage,
  } = opts;

  const memberRowsHtml = members
    .map((m) => {
      const roleBadge =
        m.role === "admin"
          ? '<span style="padding:2px 8px;border-radius:999px;font-size:11px;font-weight:700;background:#dbeafe;color:#1e40af;">Owner / Admin</span>'
          : m.role === "editor"
            ? '<span style="padding:2px 8px;border-radius:999px;font-size:11px;font-weight:700;background:#dcfce7;color:#166534;">Editor</span>'
            : '<span style="padding:2px 8px;border-radius:999px;font-size:11px;font-weight:700;background:#f1f5f9;color:#475569;">Viewer (Read-Only)</span>';

      const removeBtn =
        viewer.isAdmin && m.addedBy !== "config"
          ? `<form method="POST" action="/team/members" style="margin:0;">
              <input type="hidden" name="action" value="remove" />
              <input type="hidden" name="email" value="${escapeHtml(m.email)}" />
              <button type="submit" class="btn btn-secondary" style="padding:4px 9px;font-size:12px;color:#b91c1c;">Remove</button>
            </form>`
          : "";

      return `
        <tr>
          <td><strong>${escapeHtml(m.displayName)}</strong><div style="font-size:12px;color:#64748b;">${escapeHtml(m.email)}</div></td>
          <td>${roleBadge}</td>
          <td style="font-size:12px;color:#64748b;">${
            m.role === "viewer"
              ? "Views live workspace, 90d snapshots & CSVs (no AI seat needed)"
              : m.role === "editor"
                ? "Assigns items, overrides priorities, edits Playbook & customizes Shared View"
                : "Full access including inviting teammates & managing servers"
          }</td>
          <td>${removeBtn}</td>
        </tr>`;
    })
    .join("");

  const inviteFormHtml = viewer.isAdmin
    ? `<form method="POST" action="/team/members" style="display:flex;gap:10px;flex-wrap:wrap;margin-top:14px;">
        <input type="hidden" name="action" value="invite" />
        <input type="email" name="email" placeholder="teammate@company.com" required style="min-width:220px;flex:1;" />
        <input type="text" name="display_name" placeholder="Name (optional, e.g. Sarah)" style="max-width:180px;" />
        <select name="role">
          <option value="editor">Editor (Growth / Ops Teammate: can assign &amp; edit rules)</option>
          <option value="viewer">Viewer (Exec / Client: clean read-only view)</option>
          <option value="admin">Owner / Admin</option>
        </select>
        <button type="submit" class="btn">+ Invite Teammate</button>
      </form>`
    : "";

  const playbookVersionsHtml = playbook.versions
    .slice(0, 6)
    .map(
      (v) => `
      <div style="display:flex;justify-content:space-between;align-items:center;padding:8px 0;border-bottom:1px solid #f1f5f9;font-size:13px;gap:8px;flex-wrap:wrap;">
        <span>
          <strong>v${v.versionNumber}</strong> &bull; ${escapeHtml(v.changeNote)}
          <span style="color:#64748b;">by ${escapeHtml(v.authorEmail)} (${escapeHtml(v.createdAt)})</span>
        </span>
        ${
          viewer.canEdit && v.versionId !== playbook.activeVersionId
            ? `<form method="POST" action="/team/playbook" style="margin:0;">
                <input type="hidden" name="action" value="restore" />
                <input type="hidden" name="version_id" value="${escapeHtml(v.versionId)}" />
                <button type="submit" class="btn btn-secondary" style="padding:3px 9px;font-size:12px;">Restore v${v.versionNumber}</button>
              </form>`
            : '<span style="font-size:11px;font-weight:700;color:#15803d;">Current</span>'
        }
      </div>`,
    )
    .join("");

  const presetCardsHtml = Object.entries(SHARED_VIEW_PRESETS)
    .map(
      ([presetId, preset]) => `
      <div style="border:1px solid #e2e8f0;border-radius:10px;padding:12px 14px;display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:8px;">
        <div style="max-width:680px;">
          <strong>${escapeHtml(preset.label)}</strong>
          <div style="font-size:12px;color:#475569;margin-top:2px;">${escapeHtml(preset.description)}</div>
        </div>
        ${
          viewer.canEdit
            ? `<form method="POST" action="/team/view" style="margin:0;">
                <input type="hidden" name="action" value="preset" />
                <input type="hidden" name="preset_id" value="${escapeHtml(presetId)}" />
                <button type="submit" class="btn btn-secondary">Switch Team View</button>
              </form>`
            : ""
        }
      </div>`,
    )
    .join("");

  const viewVersionsHtml =
    sharedArtifact.versions.length === 0
      ? `<p style="margin:8px 0 0;font-size:13px;color:#64748b;">Currently using the built-in Standard Dashboard. Pick a layout above or describe a custom view below.</p>`
      : sharedArtifact.versions
          .slice(0, 6)
          .map(
            (v) => `
          <div style="display:flex;justify-content:space-between;align-items:center;padding:8px 0;border-bottom:1px solid #f1f5f9;font-size:13px;gap:8px;flex-wrap:wrap;">
            <span>
              <strong>View v${v.versionNumber}</strong> &bull; ${escapeHtml(v.summary)}
              <span style="color:#64748b;">by ${escapeHtml(v.authorEmail)}</span>
            </span>
            ${
              viewer.canEdit && v.versionId !== sharedArtifact.activeVersionId
                ? `<form method="POST" action="/team/view" style="margin:0;">
                    <input type="hidden" name="action" value="restore" />
                    <input type="hidden" name="version_id" value="${escapeHtml(v.versionId)}" />
                    <button type="submit" class="btn btn-secondary" style="padding:3px 9px;font-size:12px;">Undo / Restore v${v.versionNumber}</button>
                  </form>`
                : '<span style="font-size:11px;font-weight:700;color:#15803d;">Live for Team</span>'
            }
          </div>`,
          )
          .join("");

  const activityHtml =
    activity.length === 0
      ? `<p style="margin:0;font-size:13px;color:#64748b;">Team assignments, playbook edits, and view customizations will appear here live.</p>`
      : `<ul style="margin:0;padding-left:18px;font-size:13px;color:#334155;">
          ${activity
            .slice(0, 15)
            .map(
              (ev) =>
                `<li style="margin-bottom:6px;"><strong>${escapeHtml(ev.actorEmail)}</strong>: ${escapeHtml(ev.summary)} <span style="color:#94a3b8;">(${escapeHtml(ev.createdAt)})</span></li>`,
            )
            .join("")}
        </ul>`;

  const activeStage = trustDial?.stage ?? "approval";
  const agreementPct = trustDial ? Math.round(trustDial.agreementRate * 100) : 0;
  const trustStageButtonsHtml = viewer.canEdit
    ? `<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:12px;" role="group" aria-label="Switch Trust Graduation Dial stage">
        ${(
          [
            { id: "shadow", label: "Stage 1: Shadow Mode (Silent)" },
            { id: "approval", label: "Stage 2: Approval Required" },
            { id: "autopilot", label: "Stage 3: Guardrailed Autopilot" },
          ] as const
        )
          .map((st) => {
            const isCurrent = activeStage === st.id;
            return `<form method="POST" action="/team/trust-dial" style="margin:0;">
              <input type="hidden" name="action" value="set_stage" />
              <input type="hidden" name="stage" value="${st.id}" />
              <button type="submit" class="btn ${isCurrent ? "" : "btn-secondary"}" aria-pressed="${isCurrent ? "true" : "false"}">${escapeHtml(st.label)}${isCurrent ? " (Active)" : ""}</button>
            </form>`;
          })
          .join("")}
      </div>`
    : "";

  const trustDialPanelHtml = trustDial
    ? `<section class="panel" id="trust-graduation-dial">
        <div style="display:flex;justify-content:space-between;align-items:baseline;flex-wrap:wrap;gap:8px;margin-bottom:6px;">
          <h2 style="margin:0;font-size:17px;">4. 3-Stage Trust Graduation Dial (Shadow Mode -&gt; Approval Required -&gt; Guardrailed Autopilot)</h2>
          <span style="font-family:var(--font-mono);font-size:12px;font-weight:700;padding:3px 9px;border-radius:2px;background:var(--bg-subtle);border:1px solid var(--outline-strong);color:var(--text-primary);">Agreement: ${agreementPct}% (${trustDial.matchedItems}/${trustDial.totalReviewedItems} items, ${trustDial.distinctRunsReviewed} run(s))</span>
        </div>
        <p style="margin:0 0 8px;font-size:13px;color:var(--text-secondary);">${escapeHtml(trustDial.plainEnglishStatus)}</p>
        ${trustStageButtonsHtml}
      </section>`
    : "";

  const nowMs = Date.now();
  const shareLinksTableHtml =
    clientShareLinks.length === 0
      ? `<p style="margin:10px 0 0;font-size:13px;color:var(--text-secondary);">No scoped client share links issued yet. Create one above to share a zero-JS read-only client briefing at <code>/share/&lt;token&gt;</code>.</p>`
      : `<table style="margin-top:12px;">
          <thead>
            <tr>
              <th>Client</th>
              <th>Scope Filter</th>
              <th>Share ID</th>
              <th>Status &amp; Expiry</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            ${clientShareLinks
              .slice(0, 25)
              .map((lnk) => {
                const isExpired = Number.isFinite(Date.parse(lnk.expiresAt)) && nowMs >= Date.parse(lnk.expiresAt);
                const statusBadge = lnk.revokedAt
                  ? `<span style="padding:2px 8px;border-radius:2px;font-size:11px;font-weight:700;background:#fef2f2;color:#991b1b;border:1px solid #fecaca;">Revoked</span>`
                  : isExpired
                    ? `<span style="padding:2px 8px;border-radius:2px;font-size:11px;font-weight:700;background:#fffbeb;color:#92400e;border:1px solid #fde68a;">Expired</span>`
                    : `<span style="padding:2px 8px;border-radius:2px;font-size:11px;font-weight:700;background:#dcfce7;color:#14532d;border:1px solid #bbf7d0;">Active</span>`;
                const revokeControl =
                  viewer.canEdit && !lnk.revokedAt
                    ? `<form method="POST" action="/team/share-link" style="margin:0;">
                        <input type="hidden" name="action" value="revoke" />
                        <input type="hidden" name="share_id" value="${escapeHtml(lnk.shareId)}" />
                        <button type="submit" class="btn btn-secondary" style="padding:4px 10px;font-size:12px;color:#b91c1c;">Revoke</button>
                      </form>`
                    : "";
                return `<tr>
                  <td><strong>${escapeHtml(lnk.clientDisplayName)}</strong></td>
                  <td><code>${escapeHtml(lnk.clientScope)}</code></td>
                  <td><code>${escapeHtml(lnk.shareId)}</code></td>
                  <td style="font-size:12px;">${statusBadge} <span style="color:var(--text-secondary);margin-left:6px;">Expires ${escapeHtml(lnk.expiresAt)}</span></td>
                  <td>${revokeControl}</td>
                </tr>`;
              })
              .join("")}
          </tbody>
        </table>`;

  const clientSharePanelHtml = `
      <section class="panel" id="client-share-links">
        <h2 style="margin:0 0 6px;font-size:17px;">5. Client-Safe Scoped Share Links (<code>/share/&lt;token&gt;</code>)</h2>
        <p style="margin:0 0 12px;font-size:13px;color:var(--text-secondary);">Issue time-bounded, read-only client links that display only matching client rows while stripping internal team notes, rubrics, raw payloads, and other clients' items.</p>
        ${
          viewer.canEdit
            ? `<form method="POST" action="/team/share-link" style="display:flex;gap:10px;flex-wrap:wrap;align-items:flex-end;">
                <input type="hidden" name="action" value="create" />
                <div style="display:grid;gap:4px;flex:1;min-width:180px;">
                  <label for="share-client-scope" style="font-size:12px;font-weight:600;">Client scope</label>
                  <input id="share-client-scope" type="text" name="client_scope" placeholder="e.g. acme-corp" required />
                </div>
                <div style="display:grid;gap:4px;flex:1;min-width:180px;">
                  <label for="share-client-display" style="font-size:12px;font-weight:600;">Display name (optional)</label>
                  <input id="share-client-display" type="text" name="client_display_name" placeholder="e.g. Acme Corp" />
                </div>
                <div style="display:grid;gap:4px;width:110px;">
                  <label for="share-ttl-days" style="font-size:12px;font-weight:600;">Valid days</label>
                  <input id="share-ttl-days" type="number" name="ttl_days" value="7" min="1" max="90" />
                </div>
                <button type="submit" class="btn">Create Scoped Link</button>
              </form>`
            : ""
        }
        ${shareLinksTableHtml}
      </section>`;

  return pageShell({
    title: "Team & Shared Playbook",
    agentName,
    viewer,
    activeNav: "team",
    flashMessage,
    bodyHtml: `
      <div class="status-bar" style="background:#eff6ff;border-color:#bfdbfe;color:#1e3a8a;">
        <span><strong>True Multiplayer Workspace:</strong> Unlike shared chat Artifacts that fork disconnected personal copies, every assignment, playbook update, and view customization here updates <strong>one shared live app</strong> for your whole team, and feeds tomorrow's AI run.</span>
      </div>

      <section class="panel">
        <h2 style="margin:0 0 6px;font-size:17px;">1. Team Members &amp; Roles (Zero Extra AI Seats Needed for Viewers)</h2>
        <p style="margin:0 0 12px;font-size:13px;color:#64748b;">Invite teammates, executives, or clients by email. Editors can assign items and update the playbook; Viewers get clean read-only access.</p>
        <table>
          <thead>
            <tr>
              <th>Teammate</th>
              <th>Role</th>
              <th>Permissions</th>
              <th></th>
            </tr>
          </thead>
          <tbody>${memberRowsHtml}</tbody>
        </table>
        ${inviteFormHtml}
      </section>

      <section class="panel">
        <h2 style="margin:0 0 6px;font-size:17px;">2. Shared Team Playbook</h2>
        <p style="margin:0 0 12px;font-size:13px;color:#64748b;">Write what your agent should prioritize or ignore this week (for example, <em>"Ignore Brand Search CPA spikes during our holiday promo; flag untouched enterprise leads &gt;2h as Critical"</em>). Changes apply on the next run with no redeploy.</p>
        ${
          viewer.canEdit
            ? `<form method="POST" action="/team/playbook" style="display:grid;gap:10px;margin-bottom:14px;">
                <input type="hidden" name="action" value="save" />
                <textarea name="content" rows="7" required>${escapeHtml(playbook.content)}</textarea>
                <div style="display:flex;gap:10px;flex-wrap:wrap;">
                  <input type="text" name="change_note" placeholder="What changed? (e.g. Added Q4 promo CPA rule)" style="flex:1;min-width:220px;" />
                  <button type="submit" class="btn">Save Shared Playbook</button>
                </div>
              </form>`
            : `<pre style="white-space:pre-wrap;font-family:inherit;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:12px;font-size:13px;">${escapeHtml(playbook.content)}</pre>`
        }
        <div style="margin-top:8px;">
          <div style="font-size:12px;font-weight:700;text-transform:uppercase;color:#64748b;margin-bottom:4px;">Playbook Version History (1-Click Rollback)</div>
          ${playbookVersionsHtml}
        </div>
      </section>

      <section class="panel" id="view-studio">
        <div style="display:flex;justify-content:space-between;align-items:baseline;flex-wrap:wrap;gap:8px;margin-bottom:6px;">
          <h2 style="margin:0;font-size:17px;">3. Shared Dashboard View Studio (Updates Everyone's View, Never Forked!)</h2>
          ${
            viewer.canEdit && sharedArtifact.active
              ? `<form method="POST" action="/team/view" style="margin:0;">
                  <input type="hidden" name="action" value="reset" />
                  <button type="submit" class="btn btn-secondary" style="padding:4px 10px;font-size:12px;">Switch Back to Standard Table View</button>
                </form>`
              : ""
          }
        </div>
        <p style="margin:0 0 12px;font-size:13px;color:#64748b;">Switch your team's live home view (<code>/</code>) to a Kanban board or Executive Scorecard in one click, or describe a custom layout below.</p>
        ${presetCardsHtml}
        ${
          viewer.canEdit
            ? `<form method="POST" action="/team/view" style="display:flex;gap:10px;flex-wrap:wrap;margin:14px 0;">
                <input type="hidden" name="action" value="ai-remix" />
                <input type="text" name="prompt" placeholder="Group cards by source and highlight Critical items in coral red..." required style="flex:1;min-width:260px;" />
                <button type="submit" class="btn">Customize Shared View</button>
              </form>`
            : ""
        }
        <div style="margin-top:10px;">
          <div style="font-size:12px;font-weight:700;text-transform:uppercase;color:#64748b;margin-bottom:4px;">Shared View Version History (1-Click Undo)</div>
          ${viewVersionsHtml}
        </div>
      </section>

      ${trustDialPanelHtml}
      ${clientSharePanelHtml}

      <section class="panel">
        <h2 style="margin:0 0 10px;font-size:17px;">6. Live Team Activity Feed</h2>
        ${activityHtml}
      </section>
    `,
  });
}

export function formatItemsCsv(items: AgentItemRecord[]): string {
  const escapeCsv = (val: string): string => {
    if (/[",\r\n]/.test(val)) {
      return `"${val.replace(/"/g, '""')}"`;
    }
    return val;
  };
  const header = [
    "run_id",
    "item_id",
    "title",
    "source",
    "status",
    "priority",
    "action_required",
    "owner",
    "next_step",
    "summary",
    "citations",
  ].join(",");

  const rows = items.map((i) =>
    [
      i.runId,
      i.itemId,
      i.title,
      i.source,
      i.status,
      i.priority,
      String(i.actionRequired),
      i.owner,
      i.nextStep,
      i.summary,
      i.citations.join("|"),
    ]
      .map(escapeCsv)
      .join(","),
  );
  return [header, ...rows].join("\n") + "\n";
}

export function renderActionQueuePage(opts: {
  agentName: string;
  viewer: ViewerContext;
  actionQueueEnabled: boolean;
  actions: StagedActionRecord[];
  watchdogState?: string;
  flashMessage?: string;
}): string {
  const { agentName, viewer, actionQueueEnabled, actions, watchdogState, flashMessage } = opts;
  const pending = actions.filter((a) => a.status === "pending");
  const history = actions.filter((a) => a.status !== "pending");

  const renderImpactReceiptHtml = (act: StagedActionRecord): string => {
    const receipt =
      act.payload && typeof act.payload.impactReceipt === "object" && act.payload.impactReceipt !== null
        ? (act.payload.impactReceipt as {
            surfaceLabel?: string;
            beforeAfterLines?: string[];
            qaPassed?: boolean;
            qaCriticalCount?: number;
            qaWarningCount?: number;
            reversibleNote?: string;
          })
        : undefined;
    const previewPath =
      act.payload && typeof act.payload.stagingPreviewPath === "string"
        ? act.payload.stagingPreviewPath
        : "";
    if (!receipt && !previewPath) return "";

    const qaBadge =
      receipt?.qaPassed === false
        ? `<span style="font-size:11px;font-weight:700;padding:2px 8px;border-radius:4px;background:#fef2f2;color:#991b1b;border:1px solid #fecaca;">${Number(receipt.qaCriticalCount ?? 1)} QA Blocker(s)</span>`
        : `<span style="font-size:11px;font-weight:700;padding:2px 8px;border-radius:4px;background:#dcfce7;color:#14532d;border:1px solid #bbf7d0;">Pre-Publish QA Passed</span>`;

    const lines = Array.isArray(receipt?.beforeAfterLines) ? receipt!.beforeAfterLines : [];
    return `
      <div style="background:#ffffff;border:1px solid #e2e8f0;border-radius:6px;padding:10px 12px;margin:8px 0 10px;">
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:${lines.length > 0 ? "6px" : "0"};">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            ${receipt?.surfaceLabel ? `<span style="font-size:11px;font-weight:700;padding:2px 8px;border-radius:4px;background:#111110;color:#ffffff;">${escapeHtml(receipt.surfaceLabel)}</span>` : ""}
            ${qaBadge}
          </div>
          ${
            previewPath
              ? `<a href="${escapeHtml(previewPath)}" style="font-size:13px;font-weight:600;color:#c22500;text-decoration:underline;">Open Side-by-Side Visual Preview</a>`
              : ""
          }
        </div>
        ${
          lines.length > 0
            ? `<ul style="margin:4px 0;padding-left:18px;font-size:13px;color:#1e293b;">${lines
                .map((l) => `<li>${escapeHtml(String(l))}</li>`)
                .join("")}</ul>`
            : ""
        }
        ${
          receipt?.reversibleNote
            ? `<div style="font-size:12px;color:#475569;margin-top:4px;">${escapeHtml(receipt.reversibleNote)}</div>`
            : ""
        }
      </div>`;
  };

  const renderOutboxBadgeAndSummary = (act: StagedActionRecord): { badgeHtml: string; summaryHtml: string } => {
    const rawBadge =
      act.payload && typeof act.payload.externalClientBadge === "string"
        ? act.payload.externalClientBadge.trim()
        : "";
    if (!rawBadge) {
      return { badgeHtml: "", summaryHtml: "" };
    }
    const quarantine =
      act.payload && typeof act.payload.outboxQuarantine === "object" && act.payload.outboxQuarantine !== null
        ? (act.payload.outboxQuarantine as {
            externalRecipients?: string[];
            allRecipients?: string[];
            isExternalSlackConnect?: boolean;
            confidentialHits?: string[];
          })
        : undefined;
    const isExternal = rawBadge === "EXTERNAL CLIENT";
    const isConfidential =
      rawBadge === "CONFIDENTIAL TERM" ||
      (Array.isArray(quarantine?.confidentialHits) && quarantine!.confidentialHits.length > 0);

    const badges: string[] = [];
    if (isExternal) {
      badges.push(
        `<span style="margin-left:8px;font-size:11px;font-weight:700;padding:2px 8px;border-radius:2px;background:#fef2f2;color:#991b1b;border:1px solid #fecaca;">EXTERNAL CLIENT</span>`,
      );
    }
    if (isConfidential) {
      badges.push(
        `<span style="margin-left:8px;font-size:11px;font-weight:700;padding:2px 8px;border-radius:2px;background:#fffbeb;color:#92400e;border:1px solid #fde68a;">CONFIDENTIAL TERM</span>`,
      );
    }
    if (!isExternal && !isConfidential) {
      badges.push(
        `<span style="margin-left:8px;font-size:11px;font-weight:700;padding:2px 8px;border-radius:2px;background:#f1f5f9;color:#334155;border:1px solid #cbd5e1;">${escapeHtml(rawBadge)}</span>`,
      );
    }

    const extRecipients = Array.isArray(quarantine?.externalRecipients)
      ? quarantine!.externalRecipients
      : [];
    const allRecipients = Array.isArray(quarantine?.allRecipients) ? quarantine!.allRecipients : [];
    const confHits = Array.isArray(quarantine?.confidentialHits) ? quarantine!.confidentialHits : [];
    const summaryParts: string[] = [];
    if (extRecipients.length > 0) {
      summaryParts.push(`External recipient(s): ${extRecipients.join(", ")}`);
    } else if (quarantine?.isExternalSlackConnect) {
      summaryParts.push(`External Slack Connect channel: ${act.target}`);
    } else if (allRecipients.length > 0) {
      summaryParts.push(`Recipient(s): ${allRecipients.join(", ")}`);
    } else if (act.target) {
      summaryParts.push(`Recipient target: ${act.target}`);
    }
    if (confHits.length > 0) {
      summaryParts.push(`Confidential term(s): ${confHits.join(", ")}`);
    }

    const summaryHtml =
      summaryParts.length > 0
        ? `<div style="font-size:12px;font-weight:600;color:#991b1b;margin-top:4px;">${escapeHtml(summaryParts.join(" | "))}</div>`
        : "";

    return { badgeHtml: badges.join(""), summaryHtml };
  };

  const pendingHtml =
    pending.length === 0
      ? `<p style="margin:0;color:#64748b;font-size:14px;">${
          actionQueueEnabled
            ? "No staged actions waiting for approval right now."
            : 'Action Queue is currently disabled (opt-in). Set ACTION_QUEUE_ENABLED="true" in agent.config.env to have scheduled runs stage proposed actions here.'
        }</p>`
      : pending
          .map((act) => {
            const outboxMeta = renderOutboxBadgeAndSummary(act);
            return `
        <div style="border:1px solid #cbd5e1;border-radius:10px;padding:14px 16px;margin-bottom:12px;background:#f8fafc;">
          <div style="display:flex;justify-content:space-between;align-items:baseline;flex-wrap:wrap;gap:8px;">
            <div>
              <strong>${escapeHtml(act.title)}</strong>
              <span style="margin-left:8px;font-size:11px;font-weight:700;padding:2px 8px;border-radius:999px;background:#dbeafe;color:#1e40af;">${escapeHtml(act.kind)}</span>
              ${outboxMeta.badgeHtml}
              ${act.itemId ? `<a class="link" href="/items/${encodeURIComponent(act.itemId)}" style="margin-left:8px;font-size:12px;">Item: ${escapeHtml(act.itemId)}</a>` : ""}
            </div>
            <span style="font-size:12px;color:#64748b;">Run <code>${escapeHtml(act.runId)}</code></span>
          </div>
          ${outboxMeta.summaryHtml}
          <div style="font-size:13px;color:#334155;margin:6px 0 8px;">${escapeHtml(act.rationale)}</div>`;
          })
          .map(
            (prefixHtml, idx) => {
              const act = pending[idx]!;
              return `${prefixHtml}
          ${renderImpactReceiptHtml(act)}
          ${
            viewer.canEdit
              ? `<form method="POST" action="/actions/decide" style="display:grid;gap:8px;">
                  <input type="hidden" name="action_id" value="${escapeHtml(act.id)}" />
                  <details style="background:#ffffff;border:1px solid #e2e8f0;border-radius:6px;padding:6px 10px;">
                    <summary style="font-size:12px;font-weight:600;color:#475569;cursor:pointer;">Advanced target URL &amp; API payload</summary>
                    <div style="display:grid;gap:8px;margin-top:8px;">
                      <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
                        <label style="font-size:12px;font-weight:600;color:#475569;">Target URL:</label>
                        <input type="text" name="target" value="${escapeHtml(act.target)}" placeholder="https://hooks.slack.com/... or webhook URL (optional if env var set)" style="flex:1;min-width:260px;" />
                      </div>
                      <textarea name="payload_json" rows="3" style="font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;">${escapeHtml(
                        JSON.stringify(act.payload, null, 2),
                      )}</textarea>
                    </div>
                  </details>
                  <div style="display:flex;gap:8px;flex-wrap:wrap;">
                    <button type="submit" name="decision" value="approve" class="btn" style="background:#15803d;">Approve &amp; Execute</button>
                    <button type="submit" name="decision" value="dismiss" class="btn btn-secondary">Dismiss</button>
                  </div>
                </form>`
              : `<details style="background:#ffffff;border:1px solid #e2e8f0;border-radius:6px;padding:6px 10px;"><summary style="font-size:12px;font-weight:600;color:#475569;cursor:pointer;">View API payload</summary><pre style="margin:8px 0 0;font-size:12px;">${escapeHtml(
                  JSON.stringify(act.payload, null, 2),
                )}</pre></details>`
          }
        </div>`;
            },
          )
          .join("");

  const historyHtml =
    history.length === 0
      ? `<p style="margin:0;color:#64748b;font-size:14px;">No executed or dismissed actions yet.</p>`
      : `<table>
          <thead>
            <tr>
              <th>Action</th>
              <th>Kind</th>
              <th>Status</th>
              <th>Decided By</th>
              <th>Result</th>
              <th>Rollback</th>
            </tr>
          </thead>
          <tbody>
            ${history
              .map(
                (h) => `<tr>
                  <td>
                    <strong>${escapeHtml(h.title)}</strong>
                    <div style="font-size:12px;color:#64748b;">${escapeHtml(h.updatedAt)}${
                      h.payload && typeof h.payload.stagingPreviewPath === "string"
                        ? ` · <a href="${escapeHtml(h.payload.stagingPreviewPath)}" class="link">Preview</a>`
                        : ""
                    }</div>
                  </td>
                  <td><code>${escapeHtml(h.kind)}</code></td>
                  <td><strong>${escapeHtml(h.status.toUpperCase())}</strong></td>
                  <td>${escapeHtml(h.decidedBy ?? "-")}</td>
                  <td style="font-size:13px;">${escapeHtml(h.executionResult ?? "-")}</td>
                  <td>${
                    viewer.canEdit && h.status === "executed" && h.payload?.reversible !== false
                      ? `<form method="POST" action="/actions/undo" style="margin:0;">
                          <input type="hidden" name="action_id" value="${escapeHtml(h.id)}" />
                          <button type="submit" class="btn btn-secondary" style="font-size:12px;padding:4px 10px;">Undo</button>
                        </form>`
                      : `<span style="font-size:12px;color:#64748b;">-</span>`
                  }</td>
                </tr>`,
              )
              .join("")}
          </tbody>
        </table>`;

  return pageShell({
    title: "Approve & Execute Actions",
    agentName,
    viewer,
    activeNav: "actions",
    flashMessage,
    bodyHtml: `
      <div class="status-bar">
        <span><strong>Human-in-the-Loop Action Queue:</strong> <code>${actionQueueEnabled ? "enabled" : "disabled (opt-in via ACTION_QUEUE_ENABLED=true)"}</code></span>
        ${watchdogState ? `<span><strong>Watchdog Health:</strong> <code>${escapeHtml(watchdogState)}</code></span>` : ""}
      </div>

      <section class="panel">
        <h2 style="margin:0 0 10px;font-size:17px;">Pending Approval (${pending.length})</h2>
        ${pendingHtml}
      </section>

      <section class="panel">
        <h2 style="margin:0 0 10px;font-size:17px;">Recent Action Audit Log (${history.length})</h2>
        ${historyHtml}
      </section>
    `,
  });
}
