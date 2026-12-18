import fs from "node:fs";
import path from "node:path";
import { escapeHtml } from "../agent/report.ts";
import type {
  AgentItemRecord,
  AnnotationRecord,
  PipelineStatus,
  RunRecord,
} from "../storage/db.ts";
import type { ViewerContext } from "./auth.ts";

export interface DetectedArtifact {
  kind: "html" | "react";
  filePath: string;
  sourceCode: string;
}

export function artifactDirFor(repoDir: string): string {
  return process.env.AGENT_ARTIFACT_DIR
    ? path.resolve(process.env.AGENT_ARTIFACT_DIR)
    : path.join(repoDir, "agent", "artifact");
}

export function detectCustomArtifact(repoDir: string): DetectedArtifact | null {
  const dir = artifactDirFor(repoDir);
  if (!fs.existsSync(dir)) return null;

  const htmlCandidate = path.join(dir, "index.html");
  if (fs.existsSync(htmlCandidate)) {
    return {
      kind: "html",
      filePath: htmlCandidate,
      sourceCode: fs.readFileSync(htmlCandidate, "utf8"),
    };
  }

  for (const name of ["artifact.jsx", "artifact.tsx", "index.jsx", "index.tsx"]) {
    const jsxCandidate = path.join(dir, name);
    if (fs.existsSync(jsxCandidate)) {
      return {
        kind: "react",
        filePath: jsxCandidate,
        sourceCode: fs.readFileSync(jsxCandidate, "utf8"),
      };
    }
  }

  return null;
}

export function saveCustomArtifact(
  repoDir: string,
  input: { kind: "html" | "react"; code: string },
): string {
  const dir = artifactDirFor(repoDir);
  fs.mkdirSync(dir, { recursive: true });

  // Clear conflicting artifact entry files so the newly saved one takes precedence cleanly
  for (const old of ["index.html", "artifact.jsx", "artifact.tsx", "index.jsx", "index.tsx"]) {
    const p = path.join(dir, old);
    if (fs.existsSync(p)) fs.unlinkSync(p);
  }

  const targetFile = path.join(dir, input.kind === "html" ? "index.html" : "artifact.jsx");
  fs.writeFileSync(targetFile, input.code.trim() + "\n", "utf8");
  return targetFile;
}

function safeJsonForInlineScript(data: unknown): string {
  return JSON.stringify(data).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
}

function buildLiftoffBridgeScript(payload: unknown): string {
  return `<script>
window.__LIFTOFF_DATA__ = ${safeJsonForInlineScript(payload)};
window.liftoff = {
  getData: function () { return window.__LIFTOFF_DATA__; },
  fetchLatestData: async function () {
    const r = await fetch('/api/data', { headers: { 'Accept': 'application/json' } });
    return r.json();
  },
  saveNote: async function (opts) {
    const r = await fetch('/annotations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify({
        target_kind: opts.targetKind || 'item',
        target_id: opts.targetId || 'general',
        form_kind: opts.priority || opts.actionRequired !== undefined ? 'item_override' : 'note',
        priority: opts.priority,
        action_required: opts.actionRequired !== undefined ? String(opts.actionRequired) : undefined,
        owner: opts.owner,
        note: opts.note || ''
      })
    });
    return r.json();
  },
  triggerRun: async function () {
    const r = await fetch('/trigger', { method: 'POST', headers: { 'Accept': 'application/json' } });
    return r.json();
  },
  switchRun: function (runId) {
    window.location.href = '/?run=' + encodeURIComponent(runId);
  }
};
// Native compatibility shim for Claude Artifacts' persistent storage API (window.storage),
// upgraded so shared form inputs ALSO persist in cloud storage and feed scheduled AI runs!
window.storage = {
  get: async function (key, shared) {
    const r = await fetch('/api/artifact-storage?key=' + encodeURIComponent(String(key)) + '&shared=' + Boolean(shared), {
      headers: { 'Accept': 'application/json' }
    });
    if (r.status === 404) return null;
    if (!r.ok) throw new Error('Storage get failed: ' + r.status);
    return r.json();
  },
  set: async function (key, value, shared) {
    const r = await fetch('/api/artifact-storage', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify({ key: String(key), value: String(value), shared: Boolean(shared) })
    });
    if (!r.ok) throw new Error('Storage set failed: ' + r.status);
    return r.json();
  },
  delete: async function (key, shared) {
    const r = await fetch('/api/artifact-storage?key=' + encodeURIComponent(String(key)) + '&shared=' + Boolean(shared), {
      method: 'DELETE',
      headers: { 'Accept': 'application/json' }
    });
    if (!r.ok) throw new Error('Storage delete failed: ' + r.status);
    return r.json();
  },
  list: async function (prefix, shared) {
    const p = prefix ? '&prefix=' + encodeURIComponent(String(prefix)) : '';
    const r = await fetch('/api/artifact-storage?list=1&shared=' + Boolean(shared) + p, {
      headers: { 'Accept': 'application/json' }
    });
    if (!r.ok) throw new Error('Storage list failed: ' + r.status);
    return r.json();
  }
};
</script>`;
}

function buildTopControlBar(opts: {
  agentName: string;
  viewer: ViewerContext;
  runs: RunRecord[];
  activeRun?: RunRecord;
}): string {
  const runOptions = opts.runs
    .map(
      (r) =>
        `<option value="${escapeHtml(r.runId)}" ${r.runId === opts.activeRun?.runId ? "selected" : ""}>${escapeHtml(r.runId)} (${r.itemsActionRequired}/${r.itemsTotal} action)</option>`,
    )
    .join("");

  return `<div id="liftoff-artifact-bar" style="background:#0f172a;color:#e2e8f0;padding:8px 16px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;font-size:12px;display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;border-bottom:1px solid #1e293b;">
    <div style="display:flex;align-items:center;gap:14px;flex-wrap:wrap;">
      <strong style="color:#fff;">${escapeHtml(opts.agentName)}</strong>
      ${
        opts.runs.length > 0
          ? `<select onchange="window.liftoff.switchRun(this.value)" style="background:#1e293b;color:#f8fafc;border:1px solid #334155;border-radius:5px;padding:3px 8px;font-size:12px;">${runOptions}</select>`
          : ""
      }
      <a href="/items" style="color:#93c5fd;text-decoration:none;">Items &amp; CSV</a>
      <a href="/team" style="color:#93c5fd;text-decoration:none;">Team &amp; Playbook</a>
      <a href="/memory" style="color:#93c5fd;text-decoration:none;">Memory &amp; Rules</a>
      <a href="/agents" style="color:#93c5fd;text-decoration:none;">Agents &amp; Cost</a>
      <a href="/?native=1" style="color:#94a3b8;text-decoration:none;">Standard View</a>
    </div>
    <div style="display:flex;align-items:center;gap:10px;">
      <span>${escapeHtml(opts.viewer.email)} (${escapeHtml(opts.viewer.role)})</span>
      ${
        opts.viewer.canEdit
          ? `<a href="/team#view-studio" style="background:#1e293b;color:#bae6fd;border:1px solid #38bdf8;border-radius:5px;padding:4px 9px;font-size:12px;font-weight:600;text-decoration:none;">Customize View</a>
             <button onclick="window.liftoff.triggerRun().then(()=>alert('Cloud run queued!'))" style="background:#2563eb;color:#fff;border:none;border-radius:5px;padding:4px 10px;font-size:12px;font-weight:600;cursor:pointer;">Run Now</button>`
          : ""
      }
    </div>
  </div>`;
}

/**
 * Renders a user's custom Claude Artifact (`index.html` or React `.jsx`/`.tsx`) with live
 * SQLite run data (`window.__LIFTOFF_DATA__`), persistent two-way annotation helpers
 * (`window.liftoff`), and historical snapshot switching.
 */
export function renderHostedArtifactPage(opts: {
  artifact: DetectedArtifact;
  agentName: string;
  viewer: ViewerContext;
  runs: RunRecord[];
  activeRun?: RunRecord;
  items: AgentItemRecord[];
  annotations: AnnotationRecord[];
  pipelineStatus?: PipelineStatus | null;
  chromeless?: boolean;
}): string {
  const bridgePayload = {
    agentName: opts.agentName,
    viewer: opts.viewer,
    run: opts.activeRun ?? null,
    runs: opts.runs,
    items: opts.items,
    annotations: opts.annotations,
    pipelineStatus: opts.pipelineStatus ?? null,
  };

  const bridgeScript = buildLiftoffBridgeScript(bridgePayload);
  const barHtml = opts.chromeless
    ? ""
    : buildTopControlBar({
        agentName: opts.agentName,
        viewer: opts.viewer,
        runs: opts.runs,
        activeRun: opts.activeRun,
      });

  if (opts.artifact.kind === "html") {
    let html = opts.artifact.sourceCode;
    if (/<\/head>/i.test(html)) {
      html = html.replace(/<\/head>/i, `${bridgeScript}\n</head>`);
    } else {
      html = `${bridgeScript}\n${html}`;
    }
    if (barHtml) {
      if (/<body[^>]*>/i.test(html)) {
        html = html.replace(/(<body[^>]*>)/i, `$1\n${barHtml}`);
      } else {
        html = `${barHtml}\n${html}`;
      }
    }
    return html;
  }

  // React single-file Claude Artifact (.jsx / .tsx): normalize imports to globals for zero-build hosting
  const transformedJsx = opts.artifact.sourceCode
    .replace(
      /^\s*import\s+React\s*(?:,\s*\{([^}]*)\})?\s*from\s*["']react["'];?\s*$/gm,
      (_m, named?: string) =>
        named ? `const { ${named} } = React;` : "",
    )
    .replace(
      /^\s*import\s*\{([^}]*)\}\s*from\s*["']react["'];?\s*$/gm,
      (_m, named: string) => `const { ${named} } = React;`,
    )
    .replace(/^\s*export\s+default\s+function\s+([A-Za-z0-9_]+)/m, "function $1")
    .replace(/^\s*export\s+default\s+/m, "const __LiftoffDefaultArtifact = ");

  const defaultMountExpr = /function\s+([A-Za-z0-9_]+)\s*\(/.exec(transformedJsx)?.[1];

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(opts.agentName)}</title>
  <script src="https://cdn.tailwindcss.com"></script>
  <script crossorigin src="https://unpkg.com/react@18/umd/react.production.min.js"></script>
  <script crossorigin src="https://unpkg.com/react-dom@18/umd/react-dom.production.min.js"></script>
  <script src="https://unpkg.com/@babel/standalone/babel.min.js"></script>
  ${bridgeScript}
</head>
<body class="bg-slate-50 text-slate-900">
  ${barHtml}
  <div id="liftoff-artifact-root"></div>
  <script type="text/babel" data-presets="typescript,react">
${transformedJsx}
const __RootComp = typeof __LiftoffDefaultArtifact !== 'undefined'
  ? __LiftoffDefaultArtifact
  : ${defaultMountExpr ?? "(() => null)"};
ReactDOM.createRoot(document.getElementById('liftoff-artifact-root')).render(
  React.createElement(__RootComp, { data: window.__LIFTOFF_DATA__, liftoff: window.liftoff })
);
  </script>
</body>
</html>`;
}
