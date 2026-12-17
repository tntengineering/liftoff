import { escapeHtml, renderPriorityBadge } from "../agent/report.ts";
import type { TeamExecutionTrace } from "../agent/team.ts";
import type {
  AgentItemRecord,
  AnnotationRecord,
  LearnedRuleRecord,
  MemoryEntryRecord,
  PipelineStatus,
  RunRecord,
} from "../storage/db.ts";
import type { ViewerContext } from "./auth.ts";

function pageShell(opts: {
  title: string;
  agentName: string;
  viewer: ViewerContext;
  activeNav: "overview" | "items" | "memory";
  flashMessage?: string;
  bodyHtml: string;
}): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(opts.title)} — ${escapeHtml(opts.agentName)}</title>
  <style>
    :root { color-scheme: light; }
    * { box-sizing: border-box; }
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #f8fafc; color: #0f172a; margin: 0; line-height: 1.5; }
    .topbar { background: #0f172a; color: #f8fafc; padding: 12px 24px; display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 12px; }
    .topbar a { color: #cbd5e1; text-decoration: none; font-size: 14px; margin-right: 16px; font-weight: 500; }
    .topbar a.active, .topbar a:hover { color: #fff; }
    .container { max-width: 1160px; margin: 0 auto; padding: 24px; }
    .cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 12px; margin: 16px 0 22px; }
    .card { background: #fff; border: 1px solid #e2e8f0; border-radius: 10px; padding: 14px 16px; }
    .card-label { font-size: 12px; color: #64748b; text-transform: uppercase; letter-spacing: 0.04em; }
    .card-val { font-size: 24px; font-weight: 700; margin-top: 4px; }
    .panel { background: #fff; border: 1px solid #e2e8f0; border-radius: 10px; padding: 18px; margin-bottom: 20px; }
    table { width: 100%; border-collapse: collapse; background: #fff; border: 1px solid #e2e8f0; border-radius: 10px; overflow: hidden; }
    th, td { text-align: left; padding: 11px 14px; border-bottom: 1px solid #f1f5f9; vertical-align: top; font-size: 14px; }
    th { background: #f1f5f9; font-size: 12px; text-transform: uppercase; color: #475569; letter-spacing: 0.04em; }
    a.link { color: #2563eb; text-decoration: none; font-weight: 500; }
    a.link:hover { text-decoration: underline; }
    .btn { display: inline-block; background: #0f172a; color: #fff; border: none; border-radius: 6px; padding: 8px 14px; font-size: 13px; font-weight: 600; cursor: pointer; text-decoration: none; }
    .btn-secondary { background: #fff; color: #0f172a; border: 1px solid #cbd5e1; }
    input, select, textarea { font: inherit; font-size: 14px; padding: 7px 10px; border: 1px solid #cbd5e1; border-radius: 6px; background: #fff; color: #0f172a; }
    .banner { padding: 10px 14px; border-radius: 8px; margin-bottom: 16px; font-size: 14px; background: #ecfdf5; border: 1px solid #6ee7b7; color: #065f46; }
    .status-bar { padding: 10px 14px; border-radius: 8px; margin-bottom: 16px; font-size: 13px; background: #eff6ff; border: 1px solid #bfdbfe; color: #1e3a8a; display: flex; justify-content: space-between; flex-wrap: wrap; gap: 8px; }
  </style>
</head>
<body>
  <nav class="topbar">
    <div style="display:flex;align-items:center;gap:20px;flex-wrap:wrap;">
      <strong style="font-size:16px;color:#fff;">${escapeHtml(opts.agentName)}</strong>
      <div>
        <a href="/" class="${opts.activeNav === "overview" ? "active" : ""}">Overview</a>
        <a href="/items" class="${opts.activeNav === "items" ? "active" : ""}">Items Explorer</a>
        <a href="/memory" class="${opts.activeNav === "memory" ? "active" : ""}">Memory &amp; Learning</a>
        <a href="/api/status">JSON API</a>
      </div>
    </div>
    <div style="font-size:12px;color:#94a3b8;">
      Signed in as <strong style="color:#e2e8f0;">${escapeHtml(opts.viewer.email)}</strong> (${escapeHtml(opts.viewer.via)}${opts.viewer.isAdmin ? " • admin" : ""})
      &nbsp;|&nbsp; <a href="/?refresh=1" style="margin:0;color:#93c5fd;">Sync Latest</a>
    </div>
  </nav>
  <main class="container">
    ${opts.flashMessage ? `<div class="banner">${escapeHtml(opts.flashMessage)}</div>` : ""}
    ${opts.bodyHtml}
  </main>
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
    proposedRulesCount = 0,
    pipelineStatus,
    flashMessage,
  } = opts;

  const proposedBannerHtml =
    proposedRulesCount > 0
      ? `<div class="status-bar" style="background:#fefce8;border-color:#fde047;color:#854d0e;">
          <span><strong>Self-Improvement:</strong> ${proposedRulesCount} proposed rule(s) learned from recent overrides are awaiting review.</span>
          <a href="/memory" style="color:#854d0e;font-weight:700;">Review &amp; Approve &rarr;</a>
        </div>`
      : "";

  const statusHtml = pipelineStatus
    ? `<div class="status-bar">
        <span><strong>Runner Status:</strong> <code>${escapeHtml(pipelineStatus.state)}</code> — ${escapeHtml(pipelineStatus.stage)}</span>
        <span>Updated: ${escapeHtml(pipelineStatus.updatedAt || "—")}</span>
      </div>`
    : "";

  const triggerControls = viewer.isAdmin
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
            <td>${escapeHtml(item.owner || "—")}</td>
            <td>${escapeHtml(item.nextStep || "—")}</td>
          </tr>`,
          )
          .join("");

  const runNotesForm = viewer.isAdmin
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
        <h2 style="margin:0 0 10px;font-size:16px;">Operator Context &amp; Overrides</h2>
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
  flashMessage?: string;
}): string {
  const { agentName, viewer, item, history, annotations, flashMessage } = opts;

  const overrideForm = viewer.isAdmin
    ? `<div class="panel">
        <h2 style="margin:0 0 12px;font-size:16px;">Operator Override &amp; Context Note</h2>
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
                <option value="false">Monitor Only</option>
              </select>
            </label>
            <label style="font-size:13px;display:grid;gap:4px;">
              Owner
              <input type="text" name="owner" value="${escapeHtml(item.owner)}" />
            </label>
          </div>
          <label style="font-size:13px;display:grid;gap:4px;">
            Context / Audit Note
            <textarea name="note" rows="3" required placeholder="Explain context or override rationale..."></textarea>
          </label>
          <div><button type="submit" class="btn">Save Override</button></div>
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
    if (!viewer.isAdmin) return "";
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

  const teachForm = viewer.isAdmin
    ? `<form method="POST" action="/annotations" style="display:flex;gap:10px;flex-wrap:wrap;margin-top:14px;">
        <input type="hidden" name="target_kind" value="rule" />
        <input type="hidden" name="target_id" value="" />
        <input type="hidden" name="form_kind" value="manual_rule" />
        <input type="hidden" name="redirect_to" value="/memory" />
        <input type="text" name="note" placeholder="Teach a permanent rule in plain English (e.g. 'Treat Stripe webhook 5xx above 2% as critical')..." required style="flex:1;min-width:260px;" />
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
