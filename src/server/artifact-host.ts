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
  return JSON.stringify(data)
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

function escapeSrcdocAttr(html: string): string {
  return html.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
}

/**
 * Sandboxed bridge injected into the null-origin `<iframe sandbox="allow-scripts" srcdoc="...">`.
 * Communicates with the authenticated parent shell strictly via allowlisted `postMessage` RPCs
 * so untrusted Artifact code never gains same-origin access to `/team/members` or `/actions/decide`.
 */
function buildSandboxedBridgeScript(payload: unknown): string {
  return `<script>
window.__LIFTOFF_DATA__ = ${safeJsonForInlineScript(payload)};
(function () {
  let seq = 0;
  const pending = Object.create(null);
  window.addEventListener('message', function (ev) {
    const msg = ev.data;
    if (!msg || msg.__liftoffArtifactReply !== 1 || !msg.id) return;
    const entry = pending[msg.id];
    if (!entry) return;
    delete pending[msg.id];
    if (msg.ok) entry.resolve(msg.result);
    else entry.reject(new Error(msg.error || 'Artifact RPC failed'));
  });
  function rpc(method, args) {
    return new Promise(function (resolve, reject) {
      const id = 'lf-' + (++seq) + '-' + Date.now();
      pending[id] = { resolve: resolve, reject: reject };
      window.parent.postMessage({ __liftoffArtifactRpc: 1, id: id, method: method, args: args || {} }, '*');
      setTimeout(function () {
        if (pending[id]) {
          delete pending[id];
          reject(new Error('Artifact RPC timed out: ' + method));
        }
      }, 20000);
    });
  }
  window.liftoff = {
    getData: function () { return window.__LIFTOFF_DATA__; },
    fetchLatestData: function () { return rpc('fetchLatestData', {}); },
    saveNote: function (opts) { return rpc('saveNote', opts || {}); },
    triggerRun: function () { return rpc('triggerRun', {}); },
    switchRun: function (runId) { return rpc('switchRun', { runId: String(runId || '') }); }
  };
  window.storage = {
    get: function (key, shared) { return rpc('storageGet', { key: String(key), shared: Boolean(shared) }); },
    set: function (key, value, shared) { return rpc('storageSet', { key: String(key), value: String(value), shared: Boolean(shared) }); },
    delete: function (key, shared) { return rpc('storageDelete', { key: String(key), shared: Boolean(shared) }); },
    list: function (prefix, shared) { return rpc('storageList', { prefix: prefix ? String(prefix) : '', shared: Boolean(shared) }); }
  };
})();
</script>`;
}

function buildParentHostRelayScript(): string {
  return `<script>
window.liftoffHost = {
  switchRun: function (runId) {
    window.location.href = '/?run=' + encodeURIComponent(String(runId || ''));
  },
  triggerRun: async function () {
    const r = await fetch('/trigger', { method: 'POST', headers: { 'Accept': 'application/json' } });
    return r.json();
  }
};
window.addEventListener('message', async function (ev) {
  const frame = document.getElementById('liftoff-artifact-sandbox');
  if (!frame || ev.source !== frame.contentWindow) return;
  const msg = ev.data;
  if (!msg || msg.__liftoffArtifactRpc !== 1 || typeof msg.id !== 'string' || typeof msg.method !== 'string') return;
  const args = msg.args && typeof msg.args === 'object' ? msg.args : {};
  const reply = function (ok, result, error) {
    if (frame.contentWindow) {
      frame.contentWindow.postMessage({ __liftoffArtifactReply: 1, id: msg.id, ok: ok, result: result, error: error }, '*');
    }
  };
  try {
    if (msg.method === 'fetchLatestData') {
      const r = await fetch('/api/data', { headers: { 'Accept': 'application/json' } });
      reply(true, await r.json());
      return;
    }
    if (msg.method === 'saveNote') {
      const r = await fetch('/annotations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
        body: JSON.stringify({
          target_kind: args.targetKind || 'item',
          target_id: args.targetId || 'general',
          form_kind: args.priority || args.actionRequired !== undefined ? 'item_override' : 'note',
          priority: args.priority,
          action_required: args.actionRequired !== undefined ? String(args.actionRequired) : undefined,
          owner: args.owner,
          note: args.note || ''
        })
      });
      reply(r.ok, await r.json(), r.ok ? undefined : ('HTTP ' + r.status));
      return;
    }
    if (msg.method === 'triggerRun') {
      const r = await fetch('/trigger', { method: 'POST', headers: { 'Accept': 'application/json' } });
      reply(r.ok, await r.json(), r.ok ? undefined : ('HTTP ' + r.status));
      return;
    }
    if (msg.method === 'switchRun') {
      window.liftoffHost.switchRun(args.runId || '');
      reply(true, { switched: true });
      return;
    }
    if (msg.method === 'storageGet') {
      const r = await fetch('/api/artifact-storage?key=' + encodeURIComponent(String(args.key || '')) + '&shared=' + Boolean(args.shared), {
        headers: { 'Accept': 'application/json' }
      });
      if (r.status === 404) { reply(true, null); return; }
      if (!r.ok) throw new Error('Storage get failed: ' + r.status);
      reply(true, await r.json());
      return;
    }
    if (msg.method === 'storageSet') {
      const r = await fetch('/api/artifact-storage', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
        body: JSON.stringify({ key: String(args.key || ''), value: String(args.value || ''), shared: Boolean(args.shared) })
      });
      if (!r.ok) throw new Error('Storage set failed: ' + r.status);
      reply(true, await r.json());
      return;
    }
    if (msg.method === 'storageDelete') {
      const r = await fetch('/api/artifact-storage?key=' + encodeURIComponent(String(args.key || '')) + '&shared=' + Boolean(args.shared), {
        method: 'DELETE',
        headers: { 'Accept': 'application/json' }
      });
      if (!r.ok) throw new Error('Storage delete failed: ' + r.status);
      reply(true, await r.json());
      return;
    }
    if (msg.method === 'storageList') {
      const p = args.prefix ? '&prefix=' + encodeURIComponent(String(args.prefix)) : '';
      const r = await fetch('/api/artifact-storage?list=1&shared=' + Boolean(args.shared) + p, {
        headers: { 'Accept': 'application/json' }
      });
      if (!r.ok) throw new Error('Storage list failed: ' + r.status);
      reply(true, await r.json());
      return;
    }
    reply(false, null, 'Unsupported sandboxed Artifact RPC method: ' + msg.method);
  } catch (err) {
    reply(false, null, err instanceof Error ? err.message : String(err));
  }
});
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
          ? `<select onchange="window.liftoffHost.switchRun(this.value)" style="background:#1e293b;color:#f8fafc;border:1px solid #334155;border-radius:5px;padding:3px 8px;font-size:12px;">${runOptions}</select>`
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
             <button onclick="window.liftoffHost.triggerRun().then(()=>alert('Cloud run queued!'))" style="background:#2563eb;color:#fff;border:none;border-radius:5px;padding:4px 10px;font-size:12px;font-weight:600;cursor:pointer;">Run Now</button>`
          : ""
      }
    </div>
  </div>`;
}

/**
 * Renders a user's custom Claude Artifact (`index.html` or React `.jsx`/`.tsx`) inside a
 * null-origin `<iframe sandbox="allow-scripts">` (without `allow-same-origin`) bridged over
 * allowlisted `postMessage` RPCs to protect dashboard admin endpoints against XSS privilege escalation.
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

  const bridgeScript = buildSandboxedBridgeScript(bridgePayload);
  const barHtml = opts.chromeless
    ? ""
    : buildTopControlBar({
        agentName: opts.agentName,
        viewer: opts.viewer,
        runs: opts.runs,
        activeRun: opts.activeRun,
      });

  let innerHtml: string;
  if (opts.artifact.kind === "html") {
    let html = opts.artifact.sourceCode;
    if (/<\/head>/i.test(html)) {
      html = html.replace(/<\/head>/i, `${bridgeScript}\n</head>`);
    } else {
      html = `${bridgeScript}\n${html}`;
    }
    innerHtml = html;
  } else {
    const transformedJsx = opts.artifact.sourceCode
      .replace(
        /^\s*import\s+React\s*(?:,\s*\{([^}]*)\})?\s*from\s*['"]react['"];?\s*$/gm,
        (_m, named?: string) => (named ? `const { ${named} } = React;` : ""),
      )
      .replace(
        /^\s*import\s*\{([^}]*)\}\s*from\s*['"]react['"];?\s*$/gm,
        (_m, named: string) => `const { ${named} } = React;`,
      )
      .replace(/^\s*export\s+default\s+function\s+([A-Za-z0-9_]+)/m, "function $1")
      .replace(/^\s*export\s+default\s+/m, "const __LiftoffDefaultArtifact = ");

    const defaultMountExpr = /function\s+([A-Za-z0-9_]+)\s*\(/.exec(transformedJsx)?.[1];

    innerHtml = `<!doctype html>
<html lang='en'>
<head>
  <meta charset='utf-8' />
  <meta name='viewport' content='width=device-width, initial-scale=1' />
  <title>${escapeHtml(opts.agentName)}</title>
  <script src='https://cdn.tailwindcss.com/3.4.17'></script>
  <script crossorigin src='https://unpkg.com/react@18.3.1/umd/react.production.min.js'></script>
  <script crossorigin src='https://unpkg.com/react-dom@18.3.1/umd/react-dom.production.min.js'></script>
  <script src='https://unpkg.com/@babel/standalone@7.26.9/babel.min.js'></script>
  ${bridgeScript}
</head>
<body class='bg-slate-50 text-slate-900'>
  <div id='liftoff-artifact-root'></div>
  <script type='text/babel' data-presets='typescript,react'>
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

  const frameHeight = opts.chromeless ? "100dvh" : "calc(100dvh - 44px)";
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(opts.agentName)}</title>
  ${buildParentHostRelayScript()}
</head>
<body style="margin:0;padding:0;background:#0f172a;overflow:hidden;">
  ${barHtml}
  <iframe
    id="liftoff-artifact-sandbox"
    title="${escapeHtml(opts.agentName)}"
    sandbox="allow-scripts"
    referrerpolicy="no-referrer"
    style="width:100%;height:${frameHeight};border:0;display:block;background:#f8fafc;"
    srcdoc="${escapeSrcdocAttr(innerHtml)}"
  ></iframe>
</body>
</html>`;
}
