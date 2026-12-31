import fs from "node:fs";
import path from "node:path";
import { scrubSecrets } from "../security/redact.ts";
import { STORAGE_KEYS, type StorageAdapter } from "../storage/adapter.ts";
import type { AgentDatabase } from "../storage/db.ts";

export interface ContinuationCheckpoint {
  interruptedRunId: string;
  interruptedAt: string;
  fromCli: string;
  fromAccountProfile?: string;
  failureReason: string;
  originalPrompt?: string;
  evaluatedItemsCount: number;
  cachedStepsCount: number;
  modifiedWorkspaceFiles: string[];
  rescuedPartialOutput: string;
}

const CONTINUATION_STATE_KEY = "continuation:active_checkpoint";

/**
 * Lists relative paths inside `workspaceDir` (excluding `.cli-scratch` and `.memory/CONTINUATION.md`)
 * so a resumed account or model knows exactly what files the previous session already created or edited.
 */
export function snapshotWorkspaceFiles(workspaceDir: string, sinceMs?: number): string[] {
  if (!fs.existsSync(workspaceDir)) return [];
  const results: string[] = [];

  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (
        entry.name === ".cli-scratch" ||
        entry.name === "node_modules" ||
        entry.name === ".git"
      ) {
        continue;
      }
      const full = path.join(dir, entry.name);
      const rel = path.relative(workspaceDir, full).replace(/\\/g, "/");
      if (rel === ".memory/CONTINUATION.md") continue;

      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        if (sinceMs !== undefined) {
          const stat = fs.statSync(full);
          if (stat.mtimeMs < sinceMs - 1000) continue;
        }
        results.push(rel);
      }
    }
  };

  walk(workspaceDir);
  return results.sort().slice(0, 40);
}

export function renderContinuationMarkdown(cp: ContinuationCheckpoint): string {
  const lines: string[] = [
    "# Interrupted Task Continuation Handoff",
    "",
    `- **Interrupted Run:** \`${cp.interruptedRunId}\` at ${cp.interruptedAt}`,
    `- **Previous Engine / Account:** \`${cp.fromCli}${cp.fromAccountProfile ? `:${cp.fromAccountProfile}` : ""}\``,
    `- **Why It Paused:** ${cp.failureReason}`,
    `- **Already Cached in SQLite:** ${cp.evaluatedItemsCount} item(s) / ${cp.cachedStepsCount} step checkpoint(s)`,
  ];

  if (cp.modifiedWorkspaceFiles.length > 0) {
    lines.push(
      `- **Workspace Files Already Created/Updated:** ${cp.modifiedWorkspaceFiles.map((f) => `\`${f}\``).join(", ")}`,
    );
  }

  if (cp.rescuedPartialOutput.trim()) {
    lines.push(
      "",
      "## Rescued Partial Progress From Previous Session",
      "```text",
      cp.rescuedPartialOutput.trim().slice(-2800),
      "```",
    );
  }

  lines.push(
    "",
    "## Instructions for Resuming Account / Model",
    "1. Inspect the workspace files and partial progress above first.",
    "2. Do NOT redo completed work or overwrite finished sections unnecessarily.",
    "3. Pick up directly from where the previous session ran out of quota/credits and finish the task.",
    "",
  );
  return lines.join("\n");
}

export function injectContinuationIntoPrompt(
  checkpoint: ContinuationCheckpoint | null,
  currentPrompt: string,
): string {
  if (!checkpoint) return currentPrompt;
  return [
    "=== RESUME UNFINISHED WORK FROM PREVIOUS ACCOUNT / MODEL CHECKPOINT ===",
    renderContinuationMarkdown(checkpoint).trim(),
    "=== END CHECKPOINT: CONTINUE AND COMPLETE THE TASK BELOW ===",
    "",
    currentPrompt,
  ].join("\n");
}

export async function saveContinuationCheckpoint(opts: {
  db?: AgentDatabase;
  storage?: StorageAdapter;
  workspaceDir: string;
  checkpoint: ContinuationCheckpoint;
}): Promise<void> {
  const clean: ContinuationCheckpoint = {
    ...opts.checkpoint,
    failureReason: scrubSecrets(opts.checkpoint.failureReason).slice(0, 300),
    originalPrompt: opts.checkpoint.originalPrompt
      ? scrubSecrets(opts.checkpoint.originalPrompt).slice(0, 4000)
      : undefined,
    rescuedPartialOutput: scrubSecrets(opts.checkpoint.rescuedPartialOutput).slice(-3000),
  };

  if (opts.db) {
    opts.db.setState(CONTINUATION_STATE_KEY, clean);
  }

  try {
    const memDir = path.join(opts.workspaceDir, ".memory");
    fs.mkdirSync(memDir, { recursive: true });
    fs.writeFileSync(
      path.join(memDir, "CONTINUATION.md"),
      renderContinuationMarkdown(clean),
      "utf8",
    );
  } catch {
    // Non-fatal on read-only workspace mounts; checkpoint is still persisted in SQLite and object storage.
  }

  if (opts.storage && opts.storage.kind !== "none") {
    await opts.storage.putObject(
      STORAGE_KEYS.continuationCheckpoint,
      JSON.stringify(clean, null, 2),
      { contentType: "application/json" },
    );
  }
}

export async function loadContinuationCheckpoint(opts: {
  db?: AgentDatabase;
  storage?: StorageAdapter;
}): Promise<ContinuationCheckpoint | null> {
  if (opts.db) {
    const local = opts.db.getState<ContinuationCheckpoint>(CONTINUATION_STATE_KEY);
    if (local && local.interruptedRunId) {
      return local;
    }
  }
  if (opts.storage && opts.storage.kind !== "none") {
    try {
      const remote = await opts.storage.getObject(STORAGE_KEYS.continuationCheckpoint);
      if (remote) {
        const parsed = JSON.parse(remote.data.toString("utf8")) as ContinuationCheckpoint;
        if (parsed.interruptedRunId) return parsed;
      }
    } catch {
      // Ignore missing remote checkpoint
    }
  }
  return null;
}

export async function clearContinuationCheckpoint(opts: {
  db?: AgentDatabase;
  storage?: StorageAdapter;
  workspaceDir: string;
}): Promise<void> {
  if (opts.db) {
    opts.db.setState(CONTINUATION_STATE_KEY, {});
  }
  const mdFile = path.join(opts.workspaceDir, ".memory", "CONTINUATION.md");
  if (fs.existsSync(mdFile)) {
    fs.unlinkSync(mdFile);
  }
  if (opts.storage && opts.storage.kind !== "none") {
    try {
      await opts.storage.deleteObject(STORAGE_KEYS.continuationCheckpoint);
    } catch {
      // Ignore if already absent
    }
  }
}
