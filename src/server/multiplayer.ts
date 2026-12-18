import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { SubscriptionCliExecutor } from "../cli-runner/executor.ts";
import type { JsonSchema } from "../cli-runner/schema-validator.ts";
import { type AgentConfig, normalizeEmail } from "../config.ts";
import { scrubSecrets } from "../security/redact.ts";
import { STORAGE_KEYS, type StorageAdapter } from "../storage/adapter.ts";
import { type DetectedArtifact, detectCustomArtifact, saveCustomArtifact } from "./artifact-host.ts";
import type { TeamMemberRole, ViewerContext } from "./auth.ts";

export interface TeamMemberRecord {
  email: string;
  displayName: string;
  role: TeamMemberRole;
  addedBy: string;
  addedAt: string;
}

export interface TeamActivityEvent {
  id: string;
  createdAt: string;
  actorEmail: string;
  kind:
    | "assignment"
    | "override"
    | "note"
    | "playbook_edit"
    | "view_edit"
    | "member_invite"
    | "rule_approved"
    | "run_triggered";
  summary: string;
  targetId?: string;
}

export interface TeamMultiplayerState {
  updatedAt: string;
  members: TeamMemberRecord[];
  activity: TeamActivityEvent[];
}

export interface PlaybookVersionRecord {
  versionId: string;
  versionNumber: number;
  createdAt: string;
  authorEmail: string;
  changeNote: string;
  content: string;
}

export interface SharedPlaybookState {
  activeVersionId: string;
  content: string;
  versions: PlaybookVersionRecord[];
}

export interface SharedArtifactVersionRecord {
  versionId: string;
  versionNumber: number;
  createdAt: string;
  authorEmail: string;
  summary: string;
  kind: "html" | "react";
  code: string;
}

export interface SharedArtifactState {
  activeVersionId: string;
  active: { kind: "html" | "react"; code: string } | null;
  versions: SharedArtifactVersionRecord[];
}

export interface ViewRemixRequest {
  requestId: string;
  requestedAt: string;
  requestedBy: string;
  prompt: string;
  handled: boolean;
  handledAt?: string;
  error?: string;
}

function localMultiplayerFile(config: AgentConfig, name: string): string {
  return path.join(config.dataDir, "multiplayer", name);
}

async function readJsonFromStorageOrLocal<T>(
  storage: StorageAdapter,
  config: AgentConfig,
  storageKey: string,
  localName: string,
  fallback: T,
): Promise<T> {
  if (storage.kind !== "none") {
    try {
      const obj = await storage.getObject(storageKey);
      if (obj) {
        return JSON.parse(obj.data.toString("utf8")) as T;
      }
    } catch {
      // Fallback to local copy
    }
  }
  const localPath = localMultiplayerFile(config, localName);
  if (fs.existsSync(localPath)) {
    try {
      return JSON.parse(fs.readFileSync(localPath, "utf8")) as T;
    } catch {
      return fallback;
    }
  }
  return fallback;
}

async function writeJsonToStorageAndLocal(
  storage: StorageAdapter,
  config: AgentConfig,
  storageKey: string,
  localName: string,
  payload: unknown,
): Promise<void> {
  const serialized = JSON.stringify(payload, null, 2) + "\n";
  const localPath = localMultiplayerFile(config, localName);
  fs.mkdirSync(path.dirname(localPath), { recursive: true });
  fs.writeFileSync(localPath, serialized, "utf8");

  if (storage.kind !== "none") {
    await storage.putObject(storageKey, serialized, {
      contentType: "application/json",
    });
  }
}

export function displayNameFromEmail(email: string): string {
  const local = email.split("@")[0] ?? email;
  return local
    .split(/[._-]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

export async function loadTeamMultiplayerState(
  storage: StorageAdapter,
  config: AgentConfig,
): Promise<TeamMultiplayerState> {
  const initialMembers: TeamMemberRecord[] = [...config.ui.adminEmails].map((email) => ({
    email,
    displayName: displayNameFromEmail(email),
    role: "admin",
    addedBy: "config",
    addedAt: "initial",
  }));

  const loaded = await readJsonFromStorageOrLocal<TeamMultiplayerState>(
    storage,
    config,
    STORAGE_KEYS.teamState,
    "team.json",
    {
      updatedAt: new Date().toISOString(),
      members: initialMembers,
      activity: [],
    },
  );

  // Always ensure config.ui.adminEmails remain admins in the merged roster
  const byEmail = new Map<string, TeamMemberRecord>();
  for (const m of loaded.members ?? []) {
    byEmail.set(m.email.toLowerCase(), m);
  }
  for (const adminEmail of config.ui.adminEmails) {
    if (!byEmail.has(adminEmail)) {
      byEmail.set(adminEmail, {
        email: adminEmail,
        displayName: displayNameFromEmail(adminEmail),
        role: "admin",
        addedBy: "config",
        addedAt: "initial",
      });
    }
  }

  return {
    updatedAt: loaded.updatedAt ?? new Date().toISOString(),
    members: [...byEmail.values()],
    activity: Array.isArray(loaded.activity) ? loaded.activity.slice(0, 60) : [],
  };
}

/**
 * Enriches `ViewerContext` with live in-browser multiplayer role assignments (`admin`, `editor`, `viewer`)
 * so newly invited Growth Leads / Editors get write access immediately without restarting Cloud Run!
 */
export function resolveViewerWithMultiplayerRole(
  baseViewer: ViewerContext,
  teamState: TeamMultiplayerState,
): ViewerContext {
  if (baseViewer.isAdmin) {
    return { ...baseViewer, role: "admin", isAdmin: true, canEdit: true };
  }
  const match = teamState.members.find(
    (m) => m.email.toLowerCase() === baseViewer.email.toLowerCase(),
  );
  if (!match) {
    return baseViewer;
  }
  return {
    ...baseViewer,
    role: match.role,
    isAdmin: match.role === "admin",
    canEdit: match.role === "admin" || match.role === "editor",
  };
}

export async function recordTeamActivity(
  storage: StorageAdapter,
  config: AgentConfig,
  event: Omit<TeamActivityEvent, "id" | "createdAt">,
): Promise<TeamMultiplayerState> {
  const state = await loadTeamMultiplayerState(storage, config);
  const entry: TeamActivityEvent = {
    id: `act-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`,
    createdAt: new Date().toISOString(),
    actorEmail: event.actorEmail,
    kind: event.kind,
    summary: scrubSecrets(event.summary).slice(0, 280),
    targetId: event.targetId,
  };
  state.activity = [entry, ...state.activity].slice(0, 60);
  state.updatedAt = entry.createdAt;
  await writeJsonToStorageAndLocal(storage, config, STORAGE_KEYS.teamState, "team.json", state);
  return state;
}

export async function upsertTeamMember(
  storage: StorageAdapter,
  config: AgentConfig,
  input: {
    email: string;
    displayName?: string;
    role: TeamMemberRole;
    actorEmail: string;
  },
): Promise<{ member: TeamMemberRecord; state: TeamMultiplayerState }> {
  const cleanEmail = normalizeEmail(input.email);
  if (!cleanEmail) {
    throw new Error(`Please enter a valid email address (received "${input.email}").`);
  }
  const state = await loadTeamMultiplayerState(storage, config);
  const member: TeamMemberRecord = {
    email: cleanEmail,
    displayName: input.displayName?.trim() || displayNameFromEmail(cleanEmail),
    role: input.role,
    addedBy: input.actorEmail,
    addedAt: new Date().toISOString(),
  };

  const idx = state.members.findIndex((m) => m.email.toLowerCase() === cleanEmail);
  if (idx >= 0) {
    state.members[idx] = member;
  } else {
    state.members.push(member);
  }

  const evt: TeamActivityEvent = {
    id: `act-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`,
    createdAt: member.addedAt,
    actorEmail: input.actorEmail,
    kind: "member_invite",
    summary: `Invited ${member.displayName} (${member.email}) as ${member.role.toUpperCase()}`,
  };
  state.activity = [evt, ...state.activity].slice(0, 60);
  state.updatedAt = member.addedAt;
  await writeJsonToStorageAndLocal(storage, config, STORAGE_KEYS.teamState, "team.json", state);
  return { member, state };
}

export async function removeTeamMember(
  storage: StorageAdapter,
  config: AgentConfig,
  emailToRemove: string,
  actorEmail: string,
): Promise<TeamMultiplayerState> {
  const clean = normalizeEmail(emailToRemove);
  if (!clean) throw new Error(`Invalid email "${emailToRemove}"`);
  if (config.ui.adminEmails.has(clean)) {
    throw new Error(
      `${clean} is a primary owner in agent.config.env (UI_ADMIN_EMAILS) and cannot be removed from the browser.`,
    );
  }
  const state = await loadTeamMultiplayerState(storage, config);
  state.members = state.members.filter((m) => m.email.toLowerCase() !== clean);
  state.activity = [
    {
      id: `act-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`,
      createdAt: new Date().toISOString(),
      actorEmail,
      kind: "member_invite" as const,
      summary: `Removed ${clean} from team workspace`,
    },
    ...state.activity,
  ].slice(0, 60);
  await writeJsonToStorageAndLocal(storage, config, STORAGE_KEYS.teamState, "team.json", state);
  return state;
}

/**
 * Loads the shared team Playbook (`RUBRIC.md`), preferring the versioned multiplayer store in
 * object storage so non-technical edits made in the browser work even on stateless Cloud Run!
 */
export async function loadSharedPlaybook(
  storage: StorageAdapter,
  config: AgentConfig,
): Promise<SharedPlaybookState> {
  const diskRubric = fs.existsSync(config.rubricPath)
    ? fs.readFileSync(config.rubricPath, "utf8").trim()
    : "# Team Playbook\nPrioritize urgent customer and growth signals that require human action today.";

  const fallback: SharedPlaybookState = {
    activeVersionId: "v1-initial",
    content: diskRubric,
    versions: [
      {
        versionId: "v1-initial",
        versionNumber: 1,
        createdAt: "initial",
        authorEmail: "initial-setup",
        changeNote: "Initial playbook from agent/RUBRIC.md",
        content: diskRubric,
      },
    ],
  };

  return readJsonFromStorageOrLocal<SharedPlaybookState>(
    storage,
    config,
    STORAGE_KEYS.sharedPlaybook,
    "playbook.json",
    fallback,
  );
}

export async function saveSharedPlaybookVersion(
  storage: StorageAdapter,
  config: AgentConfig,
  input: {
    content: string;
    changeNote?: string;
    authorEmail: string;
  },
): Promise<PlaybookVersionRecord> {
  const cleanContent = scrubSecrets(input.content.trim());
  if (!cleanContent) {
    throw new Error("Playbook instructions cannot be empty.");
  }
  const current = await loadSharedPlaybook(storage, config);
  const nextNum = (current.versions[0]?.versionNumber ?? current.versions.length) + 1;
  const nowIso = new Date().toISOString();
  const ver: PlaybookVersionRecord = {
    versionId: `pb-v${nextNum}-${crypto.randomBytes(2).toString("hex")}`,
    versionNumber: nextNum,
    createdAt: nowIso,
    authorEmail: input.authorEmail,
    changeNote: scrubSecrets(input.changeNote?.trim() || `Updated playbook (v${nextNum})`),
    content: cleanContent,
  };

  const nextState: SharedPlaybookState = {
    activeVersionId: ver.versionId,
    content: cleanContent,
    versions: [ver, ...current.versions].slice(0, 25),
  };

  await writeJsonToStorageAndLocal(
    storage,
    config,
    STORAGE_KEYS.sharedPlaybook,
    "playbook.json",
    nextState,
  );

  // Also sync local agent/RUBRIC.md when filesystem is writable
  try {
    fs.mkdirSync(path.dirname(config.rubricPath), { recursive: true });
    fs.writeFileSync(config.rubricPath, cleanContent + "\n", "utf8");
  } catch {
    // Ignore on read-only container filesystems; object storage is authoritative!
  }

  await recordTeamActivity(storage, config, {
    actorEmail: input.authorEmail,
    kind: "playbook_edit",
    summary: `Updated Shared Playbook (v${nextNum}): "${ver.changeNote}"`,
  });

  return ver;
}

export async function restoreSharedPlaybookVersion(
  storage: StorageAdapter,
  config: AgentConfig,
  versionId: string,
  actorEmail: string,
): Promise<PlaybookVersionRecord> {
  const current = await loadSharedPlaybook(storage, config);
  const target = current.versions.find((v) => v.versionId === versionId);
  if (!target) {
    throw new Error(`Playbook version "${versionId}" not found.`);
  }
  return saveSharedPlaybookVersion(storage, config, {
    content: target.content,
    changeNote: `Restored Playbook v${target.versionNumber}`,
    authorEmail: actorEmail,
  });
}

// --- Built-In Zero-Code Shared Dashboard Templates (1-Click Apply for Non-Technical Teams!) ---
export const SHARED_VIEW_PRESETS: Record<
  string,
  { label: string; description: string; kind: "react"; code: string }
> = {
  "growth-board": {
    label: "Growth & Funnel Action Board (Kanban)",
    description:
      "3-column multiplayer Kanban board (Needs Action Today / Assigned to Teammate / Monitoring) with 1-click Handle & @Owner badges.",
    kind: "react",
    code: `import React, { useState } from "react";

export default function GrowthActionBoard({ data, liftoff }) {
  const items = data?.items ?? [];
  const viewerEmail = data?.viewer?.email ?? "";
  const [onlyMine, setOnlyMine] = useState(false);
  const [busyId, setBusyId] = useState(null);

  const visible = onlyMine
    ? items.filter((i) => (i.owner || "").toLowerCase().includes(viewerEmail.toLowerCase()))
    : items;

  const urgent = visible.filter((i) => i.actionRequired && (!i.owner || i.owner === "unassigned"));
  const assigned = visible.filter((i) => i.actionRequired && i.owner && i.owner !== "unassigned");
  const watching = visible.filter((i) => !i.actionRequired);

  async function claimItem(item) {
    setBusyId(item.itemId);
    await liftoff.saveNote({
      targetId: item.itemId,
      owner: viewerEmail,
      actionRequired: true,
      priority: item.priority,
      note: "Claimed in shared Growth Board",
    });
    window.location.reload();
  }

  async function markDone(item) {
    setBusyId(item.itemId);
    await liftoff.saveNote({
      targetId: item.itemId,
      owner: item.owner || viewerEmail,
      actionRequired: false,
      priority: "low",
      note: "Marked handled for tomorrow's run",
    });
    window.location.reload();
  }

  function renderCol(title, badgeColor, list) {
    return (
      <div className="bg-slate-100 rounded-xl p-4 flex flex-col gap-3">
        <div className="flex justify-between items-center">
          <h2 className="font-bold text-slate-800 text-sm uppercase tracking-wide">{title}</h2>
          <span className={"text-xs font-bold px-2.5 py-0.5 rounded-full " + badgeColor}>{list.length}</span>
        </div>
        {list.map((item) => (
          <div key={item.itemId} className="bg-white rounded-lg p-3.5 shadow-sm border border-slate-200">
            <div className="flex justify-between items-start gap-2">
              <a href={"/items/" + encodeURIComponent(item.itemId)} className="font-semibold text-slate-900 hover:text-blue-600 text-sm">
                {item.title}
              </a>
              <span className="text-[11px] uppercase font-bold px-2 py-0.5 rounded bg-slate-100 text-slate-700">
                {item.priority}
              </span>
            </div>
            <p className="text-xs text-slate-600 mt-1.5">{item.nextStep}</p>
            <div className="flex justify-between items-center mt-3 pt-2 border-t border-slate-100 text-xs">
              <span className="text-slate-500">Owner: <strong className="text-slate-700">{item.owner || "Unassigned"}</strong></span>
              <div className="flex gap-1.5">
                {(!item.owner || item.owner !== viewerEmail) && item.actionRequired && (
                  <button onClick={() => claimItem(item)} disabled={busyId === item.itemId} className="px-2 py-1 rounded bg-slate-800 text-white font-medium">
                    Claim
                  </button>
                )}
                {item.actionRequired && (
                  <button onClick={() => markDone(item)} disabled={busyId === item.itemId} className="px-2 py-1 rounded bg-emerald-600 text-white font-medium">
                    Done
                  </button>
                )}
              </div>
            </div>
          </div>
        ))}
      </div>
    );
  }

  return (
    <div className="max-w-6xl mx-auto p-6">
      <div className="flex justify-between items-center flex-wrap gap-4 mb-6">
        <div>
          <h1 className="text-2xl font-extrabold text-slate-900">{data?.agentName}</h1>
          <p className="text-sm text-slate-500">Shared Live Team Workspace &bull; Everyone sees updates immediately (never forked copies)</p>
        </div>
        <button
          onClick={() => setOnlyMine(!onlyMine)}
          className={"px-3.5 py-2 rounded-lg text-sm font-semibold border " + (onlyMine ? "bg-blue-600 text-white border-blue-600" : "bg-white text-slate-700 border-slate-300")}
        >
          {onlyMine ? "Showing Assigned to Me" : "Filter: Assigned to Me"}
        </button>
      </div>
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {renderCol("Needs Owner Today", "bg-rose-100 text-rose-800", urgent)}
        {renderCol("In Progress (Assigned)", "bg-amber-100 text-amber-800", assigned)}
        {renderCol("Handled / Monitoring", "bg-emerald-100 text-emerald-800", watching)}
      </div>
    </div>
  );
}`,
  },
  "exec-scorecard": {
    label: "Executive & Client Morning Scorecard",
    description:
      "Clean KPI summary + executive briefing + top priority highlights ideal for sharing read-only with leadership or clients.",
    kind: "react",
    code: `import React from "react";

export default function ExecutiveScorecard({ data }) {
  const items = data?.items ?? [];
  const run = data?.run;
  const criticalCount = items.filter((i) => i.priority === "critical" || i.priority === "high").length;
  const actionCount = items.filter((i) => i.actionRequired).length;

  return (
    <div className="max-w-5xl mx-auto p-8">
      <div className="bg-slate-900 text-white rounded-2xl p-6 mb-6 shadow">
        <div className="text-xs uppercase tracking-wider text-sky-400 font-bold mb-1">Live Daily Briefing</div>
        <h1 className="text-2xl font-bold">{data?.agentName}</h1>
        <p className="text-slate-300 text-sm mt-2 whitespace-pre-wrap">{run?.summaryMarkdown || "No runs recorded yet."}</p>
      </div>
      <div className="grid grid-cols-3 gap-4 mb-6">
        <div className="bg-white border rounded-xl p-4"><div className="text-xs text-slate-500 uppercase">Signals Checked</div><div className="text-2xl font-bold mt-1">{items.length}</div></div>
        <div className="bg-white border rounded-xl p-4"><div className="text-xs text-slate-500 uppercase">Action Needed</div><div className="text-2xl font-bold text-rose-600 mt-1">{actionCount}</div></div>
        <div className="bg-white border rounded-xl p-4"><div className="text-xs text-slate-500 uppercase">High / Critical</div><div className="text-2xl font-bold text-amber-600 mt-1">{criticalCount}</div></div>
      </div>
      <div className="bg-white border rounded-xl divide-y">
        {items.map((item) => (
          <div key={item.itemId} className="p-4 flex justify-between items-start gap-4">
            <div>
              <a href={"/items/" + encodeURIComponent(item.itemId)} className="font-semibold text-slate-900 hover:underline">{item.title}</a>
              <p className="text-sm text-slate-600 mt-0.5">{item.summary}</p>
            </div>
            <span className="text-xs font-semibold px-2.5 py-1 rounded-full bg-slate-100 text-slate-700 whitespace-nowrap">{item.owner || "Team"}</span>
          </div>
        ))}
      </div>
    </div>
  );
}`,
  },
};

export async function loadSharedArtifactState(
  storage: StorageAdapter,
  config: AgentConfig,
): Promise<SharedArtifactState> {
  const diskArtifact = detectCustomArtifact(config.repoDir);
  const fallback: SharedArtifactState = diskArtifact
    ? {
        activeVersionId: "v1-disk",
        active: { kind: diskArtifact.kind, code: diskArtifact.sourceCode },
        versions: [
          {
            versionId: "v1-disk",
            versionNumber: 1,
            createdAt: "initial",
            authorEmail: "initial-setup",
            summary: `Imported ${path.basename(diskArtifact.filePath)}`,
            kind: diskArtifact.kind,
            code: diskArtifact.sourceCode,
          },
        ],
      }
    : {
        activeVersionId: "",
        active: null,
        versions: [],
      };

  return readJsonFromStorageOrLocal<SharedArtifactState>(
    storage,
    config,
    STORAGE_KEYS.sharedArtifact,
    "artifact.json",
    fallback,
  );
}

export async function resolveActiveCustomArtifact(
  storage: StorageAdapter,
  config: AgentConfig,
): Promise<DetectedArtifact | null> {
  const state = await loadSharedArtifactState(storage, config);
  if (state.active) {
    return {
      kind: state.active.kind,
      filePath: state.active.kind === "html" ? "shared:index.html" : "shared:artifact.jsx",
      sourceCode: state.active.code,
    };
  }
  return detectCustomArtifact(config.repoDir);
}

export async function saveSharedArtifactVersion(
  storage: StorageAdapter,
  config: AgentConfig,
  input: {
    kind: "html" | "react";
    code: string;
    summary: string;
    authorEmail: string;
  },
): Promise<SharedArtifactVersionRecord> {
  const current = await loadSharedArtifactState(storage, config);
  const nextNum = (current.versions[0]?.versionNumber ?? current.versions.length) + 1;
  const nowIso = new Date().toISOString();
  const ver: SharedArtifactVersionRecord = {
    versionId: `view-v${nextNum}-${crypto.randomBytes(2).toString("hex")}`,
    versionNumber: nextNum,
    createdAt: nowIso,
    authorEmail: input.authorEmail,
    summary: scrubSecrets(input.summary.trim() || `Updated shared view (v${nextNum})`),
    kind: input.kind,
    code: input.code.trim(),
  };

  const nextState: SharedArtifactState = {
    activeVersionId: ver.versionId,
    active: { kind: ver.kind, code: ver.code },
    versions: [ver, ...current.versions].slice(0, 20),
  };

  await writeJsonToStorageAndLocal(
    storage,
    config,
    STORAGE_KEYS.sharedArtifact,
    "artifact.json",
    nextState,
  );

  try {
    saveCustomArtifact(config.repoDir, { kind: ver.kind, code: ver.code });
  } catch {
    // Ignore on read-only container filesystems
  }

  await recordTeamActivity(storage, config, {
    actorEmail: input.authorEmail,
    kind: "view_edit",
    summary: `Published Shared View v${nextNum}: "${ver.summary}"`,
  });

  return ver;
}

export async function resetToStandardDashboardView(
  storage: StorageAdapter,
  config: AgentConfig,
  actorEmail: string,
): Promise<void> {
  const current = await loadSharedArtifactState(storage, config);
  const nextState: SharedArtifactState = {
    activeVersionId: "",
    active: null,
    versions: current.versions,
  };
  await writeJsonToStorageAndLocal(
    storage,
    config,
    STORAGE_KEYS.sharedArtifact,
    "artifact.json",
    nextState,
  );
  await recordTeamActivity(storage, config, {
    actorEmail,
    kind: "view_edit",
    summary: "Switched default view back to Standard Table Dashboard",
  });
}

export async function restoreSharedArtifactVersion(
  storage: StorageAdapter,
  config: AgentConfig,
  versionId: string,
  actorEmail: string,
): Promise<SharedArtifactVersionRecord> {
  const current = await loadSharedArtifactState(storage, config);
  const target = current.versions.find((v) => v.versionId === versionId);
  if (!target) {
    throw new Error(`Shared view version "${versionId}" not found.`);
  }
  return saveSharedArtifactVersion(storage, config, {
    kind: target.kind,
    code: target.code,
    summary: `Restored View v${target.versionNumber} (${target.summary})`,
    authorEmail: actorEmail,
  });
}

/**
 * Customizes the team's shared React Artifact from a plain-English request (e.g. "Group cards by
 * owner and highlight critical deals in red") using the subscription CLI — updating ONE shared
 * app for the whole team with automatic version rollback!
 */
export async function remixSharedViewWithAi(opts: {
  storage: StorageAdapter;
  config: AgentConfig;
  executor: SubscriptionCliExecutor;
  prompt: string;
  actorEmail: string;
}): Promise<{ status: "applied" | "queued"; message: string }> {
  const { storage, config, executor, prompt, actorEmail } = opts;
  const cleanPrompt = prompt.trim();
  if (!cleanPrompt) {
    throw new Error("Describe how you'd like to customize the shared dashboard view first.");
  }

  const auth = await executor.checkAuthStatus(config.cli);
  if (!auth.authenticated) {
    // Running on stateless Cloud Run where CLI credentials live on the Runner VM -> queue for watch-trigger!
    if (storage.kind !== "none") {
      const req: ViewRemixRequest = {
        requestId: `remix-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`,
        requestedAt: new Date().toISOString(),
        requestedBy: actorEmail,
        prompt: cleanPrompt,
        handled: false,
      };
      await storage.putObject(STORAGE_KEYS.viewRemixRequest, JSON.stringify(req, null, 2), {
        contentType: "application/json",
      });
      await recordTeamActivity(storage, config, {
        actorEmail,
        kind: "view_edit",
        summary: `Requested AI view customization: "${cleanPrompt.slice(0, 90)}"`,
      });
      return {
        status: "queued",
        message:
          "Queued your plain-English view customization for your cloud runner! Refresh in ~15–30 seconds (or pick an instant 1-click layout preset right now).",
      };
    }
    throw new Error(`Subscription CLI "${config.cli}" is not signed in (${auth.loginHint}).`);
  }

  const current = await loadSharedArtifactState(storage, config);
  const starterCode =
    current.active?.code ?? SHARED_VIEW_PRESETS["growth-board"]!.code;

  if (config.cli === "mock") {
    // Deterministic instant customization for mock/offline testing
    const customizedCode = starterCode.replace(
      "Shared Live Team Workspace",
      `Shared Live Team Workspace — Custom: ${cleanPrompt.replace(/[<>"'`]/g, "").slice(0, 60)}`,
    );
    const saved = await saveSharedArtifactVersion(storage, config, {
      kind: "react",
      code: customizedCode,
      summary: `AI Remix: ${cleanPrompt.slice(0, 70)}`,
      authorEmail: actorEmail,
    });
    return {
      status: "applied",
      message: `Published Shared View v${saved.versionNumber} for your whole team!`,
    };
  }

  const schema: JsonSchema = {
    type: "object",
    additionalProperties: false,
    required: ["jsx_code", "change_summary"],
    properties: {
      jsx_code: { type: "string", minLength: 20 },
      change_summary: { type: "string", minLength: 3 },
    },
  };

  const instruction = [
    "You are updating a shared single-file React + Tailwind CSS dashboard component (`export default function ...({ data, liftoff })`) for a non-technical team.",
    "Props available: `data.agentName`, `data.viewer.email`, `data.run`, `data.items` (array of `{ itemId, title, source, status, priority, actionRequired, owner, nextStep, summary }`), and `liftoff.saveNote({ targetId, owner, priority, actionRequired, note })`.",
    "Keep zero external npm imports besides `import React, { useState, useMemo } from \"react\";` and Tailwind utility classes.",
    "",
    "=== CURRENT SHARED COMPONENT ===",
    starterCode,
    "",
    "=== TEAMMATE'S PLAIN-ENGLISH CUSTOMIZATION REQUEST ===",
    cleanPrompt,
  ].join("\n");

  const result = (await executor.executeStructured({
    cli: config.cli,
    model: config.model,
    workDir: config.dataDir,
    prompt: instruction,
    schema,
  })) as { jsx_code: string; change_summary: string };

  const saved = await saveSharedArtifactVersion(storage, config, {
    kind: "react",
    code: result.jsx_code,
    summary: result.change_summary,
    authorEmail: actorEmail,
  });

  return {
    status: "applied",
    message: `Published Shared View v${saved.versionNumber} ("${saved.summary}") — live for everyone!`,
  };
}

// --- Native Claude Artifact `window.storage` Compatibility Store (Bridged to AI Runs!) ---
export interface ArtifactKvRecord {
  value: string;
  updatedBy: string;
  updatedAt: string;
}

export interface ArtifactKvStoreState {
  shared: Record<string, ArtifactKvRecord>;
  personal: Record<string, Record<string, ArtifactKvRecord>>;
}

export async function loadArtifactKvStore(
  storage: StorageAdapter,
  config: AgentConfig,
): Promise<ArtifactKvStoreState> {
  return readJsonFromStorageOrLocal<ArtifactKvStoreState>(
    storage,
    config,
    STORAGE_KEYS.artifactKv,
    "artifact-kv.json",
    { shared: {}, personal: {} },
  );
}

export async function getArtifactKvEntry(
  storage: StorageAdapter,
  config: AgentConfig,
  opts: { key: string; shared: boolean; viewerEmail: string },
): Promise<{ key: string; value: string; shared: boolean } | null> {
  const store = await loadArtifactKvStore(storage, config);
  const bucket = opts.shared
    ? store.shared
    : (store.personal[opts.viewerEmail.toLowerCase()] ?? {});
  const entry = bucket[opts.key];
  if (!entry) return null;
  return { key: opts.key, value: entry.value, shared: opts.shared };
}

export async function listArtifactKvKeys(
  storage: StorageAdapter,
  config: AgentConfig,
  opts: { prefix?: string; shared: boolean; viewerEmail: string },
): Promise<{ keys: string[]; prefix?: string; shared: boolean }> {
  const store = await loadArtifactKvStore(storage, config);
  const bucket = opts.shared
    ? store.shared
    : (store.personal[opts.viewerEmail.toLowerCase()] ?? {});
  const allKeys = Object.keys(bucket);
  const keys = opts.prefix ? allKeys.filter((k) => k.startsWith(opts.prefix!)) : allKeys;
  return { keys, prefix: opts.prefix, shared: opts.shared };
}

export async function setArtifactKvEntry(
  storage: StorageAdapter,
  config: AgentConfig,
  opts: { key: string; value: string; shared: boolean; viewerEmail: string },
): Promise<{ key: string; value: string; shared: boolean }> {
  const cleanKey = opts.key.trim().slice(0, 200);
  if (!cleanKey) throw new Error("Storage key cannot be empty");
  const cleanValue = scrubSecrets(opts.value.slice(0, 32_768));

  const store = await loadArtifactKvStore(storage, config);
  const rec: ArtifactKvRecord = {
    value: cleanValue,
    updatedBy: opts.viewerEmail,
    updatedAt: new Date().toISOString(),
  };

  if (opts.shared) {
    store.shared[cleanKey] = rec;
  } else {
    const emailKey = opts.viewerEmail.toLowerCase();
    store.personal[emailKey] = store.personal[emailKey] ?? {};
    store.personal[emailKey]![cleanKey] = rec;
  }

  await writeJsonToStorageAndLocal(
    storage,
    config,
    STORAGE_KEYS.artifactKv,
    "artifact-kv.json",
    store,
  );

  if (opts.shared) {
    await recordTeamActivity(storage, config, {
      actorEmail: opts.viewerEmail,
      kind: "note",
      summary: `Saved shared Artifact context "${cleanKey}"`,
    });
  }

  return { key: cleanKey, value: cleanValue, shared: opts.shared };
}

export async function deleteArtifactKvEntry(
  storage: StorageAdapter,
  config: AgentConfig,
  opts: { key: string; shared: boolean; viewerEmail: string },
): Promise<{ key: string; deleted: boolean; shared: boolean }> {
  const store = await loadArtifactKvStore(storage, config);
  let existed = false;
  if (opts.shared) {
    existed = opts.key in store.shared;
    delete store.shared[opts.key];
  } else {
    const emailKey = opts.viewerEmail.toLowerCase();
    if (store.personal[emailKey]) {
      existed = opts.key in store.personal[emailKey]!;
      delete store.personal[emailKey]![opts.key];
    }
  }
  await writeJsonToStorageAndLocal(
    storage,
    config,
    STORAGE_KEYS.artifactKv,
    "artifact-kv.json",
    store,
  );
  return { key: opts.key, deleted: existed, shared: opts.shared };
}

/**
 * Formats shared `window.storage` entries saved inside an imported Claude Artifact (e.g. a Client
 * Retention context form) so scheduled cloud AI runs automatically see and act on them!
 */
export async function formatSharedArtifactKvForPrompt(
  storage: StorageAdapter,
  config: AgentConfig,
  maxChars = 2_400,
): Promise<string> {
  const store = await loadArtifactKvStore(storage, config);
  const entries = Object.entries(store.shared);
  if (entries.length === 0) return "";

  const lines: string[] = ["## Shared Team Form Context (Saved via Artifact UI)"];
  let total = lines[0]!.length;
  for (const [k, rec] of entries.slice(0, 30)) {
    const line = `- [${k}] (by ${rec.updatedBy}): ${scrubSecrets(rec.value).replace(/\s+/g, " ").slice(0, 300)}`;
    if (total + line.length > maxChars) break;
    lines.push(line);
    total += line.length;
  }
  return lines.join("\n");
}
