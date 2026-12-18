import type { AgentItemRecord, AnnotationRecord, RunRecord } from "../storage/db.ts";

export function escapeHtml(input: string): string {
  return input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function renderPriorityBadge(priority: string): string {
  const colors: Record<string, string> = {
    critical: "background:#fee2e2;color:#991b1b;border:1px solid #fca5a5;",
    high: "background:#ffedd5;color:#9a3412;border:1px solid #fdba74;",
    medium: "background:#e0f2fe;color:#075985;border:1px solid #7dd3fc;",
    low: "background:#efefec;color:#333330;border:1px solid #d4d3ce;",
  };
  const style = colors[priority] ?? colors.medium!;
  return `<span style="display:inline-block;padding:2px 7px;border-radius:2px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;font-weight:700;text-transform:uppercase;${style}">${escapeHtml(priority)}</span>`;
}

/**
 * Renders a self-contained static HTML snapshot (`latest/report.html` & `<runDir>/report.html`)
 * with zero external CSS/JS dependencies so it can be viewed offline, emailed, or served anywhere.
 */
export function renderStandaloneReportHtml(opts: {
  agentName: string;
  run: RunRecord;
  items: AgentItemRecord[];
  annotations?: AnnotationRecord[];
}): string {
  const { agentName, run, items, annotations = [] } = opts;

  const rowsHtml =
    items.length === 0
      ? `<tr><td colspan="6" style="padding:20px;text-align:center;color:#64748b;">No items recorded in this run.</td></tr>`
      : items
          .map(
            (item) => `
        <tr>
          <td style="font-family:ui-monospace,monospace;font-size:13px;">${escapeHtml(item.itemId)}</td>
          <td>
            <div style="font-weight:600;color:#0f172a;">${escapeHtml(item.title)}</div>
            <div style="font-size:13px;color:#475569;margin-top:4px;">${escapeHtml(item.summary)}</div>
          </td>
          <td>${renderPriorityBadge(item.priority)}</td>
          <td>${item.actionRequired ? '<strong style="color:#b91c1c;">Action Required</strong>' : '<span style="color:#475569;">Monitor</span>'}</td>
          <td>${escapeHtml(item.owner || "—")}</td>
          <td>${escapeHtml(item.nextStep || "—")}</td>
        </tr>`,
          )
          .join("\n");

  const notesHtml =
    annotations.length === 0
      ? ""
      : `<section style="margin-top:24px;background:#fff;border:1px solid #e2e8f0;border-radius:10px;padding:18px;">
          <h2 style="margin:0 0 12px;font-size:16px;">Operator Notes & Overrides</h2>
          <ul style="margin:0;padding-left:18px;color:#334155;font-size:14px;">
            ${annotations
              .slice(0, 10)
              .map(
                (a) =>
                  `<li style="margin-bottom:6px;"><strong>${escapeHtml(a.authorEmail)}</strong> on <code>${escapeHtml(a.targetKind)}:${escapeHtml(a.targetId)}</code> (${escapeHtml(a.createdAt)}): ${escapeHtml(a.note)}</li>`,
              )
              .join("")}
          </ul>
        </section>`;

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(agentName)} — Run ${escapeHtml(run.runId)}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #f8fafc; color: #0f172a; margin: 0; padding: 24px; line-height: 1.5; }
    .container { max-width: 1120px; margin: 0 auto; }
    .cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); gap: 12px; margin: 18px 0; }
    .card { background: #fff; border: 1px solid #e2e8f0; border-radius: 10px; padding: 14px 16px; }
    .card-label { font-size: 12px; color: #64748b; text-transform: uppercase; letter-spacing: 0.04em; }
    .card-val { font-size: 24px; font-weight: 700; margin-top: 4px; }
    table { width: 100%; border-collapse: collapse; background: #fff; border: 1px solid #e2e8f0; border-radius: 10px; overflow: hidden; }
    th, td { text-align: left; padding: 12px 14px; border-bottom: 1px solid #f1f5f9; vertical-align: top; font-size: 14px; }
    th { background: #f1f5f9; font-size: 12px; text-transform: uppercase; color: #475569; letter-spacing: 0.04em; }
    pre.briefing { white-space: pre-wrap; font-family: inherit; margin: 0; color: #1e293b; font-size: 14px; }
  </style>
</head>
<body>
  <div class="container">
    <header style="display:flex;justify-content:space-between;align-items:baseline;flex-wrap:wrap;gap:12px;">
      <div>
        <h1 style="margin:0;font-size:24px;">${escapeHtml(agentName)}</h1>
        <div style="color:#64748b;font-size:13px;margin-top:4px;">
          Run <code>${escapeHtml(run.runId)}</code> • CLI: <code>${escapeHtml(run.cli)}</code> (${escapeHtml(run.mode)}) • Finished: ${escapeHtml(run.finishedAt)}
        </div>
      </div>
    </header>

    <div class="cards">
      <div class="card">
        <div class="card-label">Status</div>
        <div class="card-val">${escapeHtml(run.status.toUpperCase())}</div>
      </div>
      <div class="card">
        <div class="card-label">Items Evaluated</div>
        <div class="card-val">${run.itemsTotal}</div>
      </div>
      <div class="card">
        <div class="card-label">Action Required</div>
        <div class="card-val" style="color:${run.itemsActionRequired > 0 ? "#b91c1c" : "#15803d"};">${run.itemsActionRequired}</div>
      </div>
      <div class="card">
        <div class="card-label">Step Cache Hits</div>
        <div class="card-val">${escapeHtml(String(run.metrics.cacheHits ?? 0))}</div>
      </div>
    </div>

    ${
      run.summaryMarkdown
        ? `<section style="margin-bottom:20px;background:#fff;border:1px solid #e2e8f0;border-radius:10px;padding:18px;">
            <h2 style="margin:0 0 8px;font-size:16px;">Executive Briefing</h2>
            <pre class="briefing">${escapeHtml(run.summaryMarkdown)}</pre>
          </section>`
        : ""
    }

    <section>
      <table>
        <thead>
          <tr>
            <th>ID</th>
            <th>Item &amp; Assessment</th>
            <th>Priority</th>
            <th>Disposition</th>
            <th>Owner</th>
            <th>Next Step</th>
          </tr>
        </thead>
        <tbody>
          ${rowsHtml}
        </tbody>
      </table>
    </section>

    ${notesHtml}
  </div>
</body>
</html>`;
}
