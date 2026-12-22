import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { safeExternalFetch } from "../security/network-guard.ts";
import { scrubJsonValue, scrubSecrets } from "../security/redact.ts";
import { type VaultOptions, withScopedVaultSecrets } from "../security/vault.ts";
import type { AgentDatabase } from "../storage/db.ts";
import type { RawSignalItem } from "./collector.ts";

export const WATCHED_FOLDER_CURSOR_PREFIX = "watched_folder_cursors:";

const DEFAULT_MAX_FILES_PER_POLL = 25;
const DEFAULT_MAX_BYTES_PER_FILE = 262_144;

const ALLOWED_TEXT_EXTENSIONS = new Set([
  ".txt",
  ".md",
  ".csv",
  ".tsv",
  ".json",
  ".eml",
]);

export interface WatchedFolderSourceConfig {
  id: string;
  folderPathOrDriveId: string;
  mode?: "auto" | "local" | "gdrive";
  authEnvVar?: string;
  maxFilesPerPoll?: number;
  maxBytesPerFile?: number;
}

interface DriveFileMetadata {
  id?: string;
  name?: string;
  mimeType?: string;
  modifiedTime?: string;
  md5Checksum?: string;
}

function expandLocalFolderPath(rawTarget: string, repoDir: string): string {
  const trimmed = rawTarget.trim();
  const homeDir = process.env.HOME || process.env.USERPROFILE || "/";
  if (trimmed === "~") {
    return path.resolve(homeDir);
  }
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    return path.resolve(homeDir, trimmed.slice(2));
  }
  return path.resolve(repoDir, trimmed);
}

function extractDriveFolderId(rawTarget: string): string {
  const trimmed = rawTarget.trim();
  const urlMatch = trimmed.match(/\/folders\/([A-Za-z0-9_-]{3,128})(?:[/?#]|$)/i);
  const candidate = urlMatch?.[1] ?? trimmed;
  if (!/^[A-Za-z0-9_-]{3,128}$/.test(candidate)) {
    throw new Error(
      `Invalid Google Drive folder ID "${scrubSecrets(trimmed)}". Expected an alphanumeric Drive folder ID.`,
    );
  }
  return candidate;
}

export function resolveWatchedFolderMode(
  source: WatchedFolderSourceConfig,
  repoDir: string,
): "local" | "gdrive" {
  if (source.mode === "local") return "local";
  if (source.mode === "gdrive") return "gdrive";

  const target = source.folderPathOrDriveId.trim();
  if (/^https:\/\/drive\.google\.com\/drive\//i.test(target)) {
    return "gdrive";
  }
  if (
    target.startsWith("./") ||
    target.startsWith("../") ||
    target.startsWith("/") ||
    target.startsWith("~") ||
    /^[A-Za-z]:[\\/]/.test(target)
  ) {
    return "local";
  }

  const candidateLocal = expandLocalFolderPath(target, repoDir);
  if (fs.existsSync(candidateLocal)) {
    return "local";
  }

  if (/^[A-Za-z0-9_-]{8,128}$/.test(target)) {
    return "gdrive";
  }

  return "local";
}

function sanitizeSlugPart(input: string): string {
  return (
    input
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 64) || "file"
  );
}

function readBoundedRegularFileUtf8(filePath: string, maxBytes: number): string {
  const fd = fs.openSync(filePath, "r");
  try {
    const stat = fs.fstatSync(fd);
    const toRead = Math.min(Math.max(0, stat.size), maxBytes);
    if (toRead === 0) return "";
    const buf = Buffer.allocUnsafe(toRead);
    const bytesRead = fs.readSync(fd, buf, 0, toRead, 0);
    return buf.subarray(0, bytesRead).toString("utf8");
  } finally {
    fs.closeSync(fd);
  }
}

function parseEmlMetadata(rawContent: string): {
  subject?: string;
  from?: string;
  bodyText: string;
} {
  const normalized = rawContent.replace(/\r\n/g, "\n");
  const splitIdx = normalized.indexOf("\n\n");
  if (splitIdx < 0) {
    return { bodyText: normalized.trim() };
  }
  const headerBlock = normalized.slice(0, splitIdx);
  const bodyBlock = normalized.slice(splitIdx + 2).trim();
  const subjectMatch = headerBlock.match(/^Subject:\s*(.+)$/im);
  const fromMatch = headerBlock.match(/^From:\s*(.+)$/im);
  return {
    ...(subjectMatch?.[1]?.trim() ? { subject: subjectMatch[1].trim() } : {}),
    ...(fromMatch?.[1]?.trim() ? { from: fromMatch[1].trim() } : {}),
    bodyText: bodyBlock || normalized.trim(),
  };
}

function buildFileSignalItem(opts: {
  sourceKind: "watched-folder" | "gdrive-folder";
  sourceId: string;
  itemKey: string;
  displayName: string;
  ext: string;
  rawText: string;
  updatedAt: string;
  isModified: boolean;
  url?: string;
}): RawSignalItem {
  const cleanName = scrubSecrets(opts.displayName);
  let title = cleanName;
  let author = opts.sourceKind === "gdrive-folder" ? "google-drive" : "watched-folder";
  let ownerHint: string | undefined;
  let formattedBody = opts.rawText;

  if (opts.ext === ".eml") {
    const eml = parseEmlMetadata(opts.rawText);
    if (eml.subject) {
      title = `${cleanName}: ${scrubSecrets(eml.subject)}`;
    }
    if (eml.from) {
      author = scrubSecrets(eml.from);
      ownerHint = author;
    }
    formattedBody = eml.bodyText;
  }

  const scrubbedText = scrubSecrets(formattedBody).trim();
  const item: RawSignalItem = {
    id: `wf-${sanitizeSlugPart(opts.sourceId)}-${sanitizeSlugPart(opts.itemKey)}`,
    title: title.slice(0, 200),
    source: `${opts.sourceKind}:${opts.sourceId}`,
    status: opts.isModified ? "modified" : "new",
    updatedAt: opts.updatedAt,
    ...(ownerHint ? { ownerHint } : {}),
    ...(opts.url ? { url: opts.url } : {}),
    evidence: [
      {
        id: `ev-${sanitizeSlugPart(opts.itemKey)}-1`,
        timestamp: opts.updatedAt,
        author,
        text: scrubbedText,
      },
    ],
  };

  return scrubJsonValue(item);
}

function listEligibleLocalFiles(
  rootDir: string,
): Array<{ fullPath: string; relPath: string; ext: string; mtimeIso: string }> {
  const discovered: Array<{ fullPath: string; relPath: string; ext: string; mtimeIso: string }> =
    [];

  const walk = (currentDir: string): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(currentDir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const fullPath = path.join(currentDir, entry.name);
      let lstat: fs.Stats;
      try {
        lstat = fs.lstatSync(fullPath);
      } catch {
        continue;
      }
      // Never traverse symlinked files or directories.
      if (lstat.isSymbolicLink()) continue;

      if (lstat.isDirectory()) {
        walk(fullPath);
        continue;
      }
      if (!lstat.isFile()) continue;

      const ext = path.extname(entry.name).toLowerCase();
      if (!ALLOWED_TEXT_EXTENSIONS.has(ext)) continue;

      const relPath = path.relative(rootDir, fullPath).split(path.sep).join("/");
      discovered.push({
        fullPath,
        relPath,
        ext,
        mtimeIso: lstat.mtime.toISOString(),
      });
    }
  };

  walk(rootDir);
  return discovered;
}

async function collectLocalWatchedFolderSignals(opts: {
  repoDir: string;
  db: AgentDatabase;
  source: WatchedFolderSourceConfig;
  maxFilesPerPoll: number;
  maxBytesPerFile: number;
}): Promise<RawSignalItem[]> {
  const folderPath = expandLocalFolderPath(opts.source.folderPathOrDriveId, opts.repoDir);
  if (!fs.existsSync(folderPath)) {
    return [];
  }
  let rootStat: fs.Stats;
  try {
    rootStat = fs.lstatSync(folderPath);
  } catch {
    return [];
  }
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    return [];
  }

  const cursorKey = `${WATCHED_FOLDER_CURSOR_PREFIX}${opts.source.id}`;
  const prevCursors = opts.db.getState<Record<string, string>>(cursorKey) ?? {};
  const nextCursors: Record<string, string> = {};
  const emitted: RawSignalItem[] = [];

  const files = listEligibleLocalFiles(folderPath);
  for (const file of files) {
    let rawContent: string;
    try {
      rawContent = readBoundedRegularFileUtf8(file.fullPath, opts.maxBytesPerFile);
    } catch {
      continue;
    }

    const contentSha256 = crypto.createHash("sha256").update(rawContent, "utf8").digest("hex");
    const prevSha = prevCursors[file.relPath];

    if (prevSha === contentSha256) {
      nextCursors[file.relPath] = contentSha256;
      continue;
    }

    if (emitted.length >= opts.maxFilesPerPoll) {
      if (prevSha !== undefined) {
        nextCursors[file.relPath] = prevSha;
      }
      continue;
    }

    nextCursors[file.relPath] = contentSha256;
    emitted.push(
      buildFileSignalItem({
        sourceKind: "watched-folder",
        sourceId: opts.source.id,
        itemKey: file.relPath,
        displayName: file.relPath,
        ext: file.ext,
        rawText: rawContent,
        updatedAt: file.mtimeIso,
        isModified: prevSha !== undefined,
      }),
    );
  }

  opts.db.setState(cursorKey, nextCursors);
  return emitted;
}

function resolveDriveDownloadEndpoint(
  fileId: string,
  fileName: string,
  mimeType: string,
): { url: string; ext: string } | undefined {
  const encodedId = encodeURIComponent(fileId);
  if (mimeType === "application/vnd.google-apps.document") {
    return {
      url: `https://www.googleapis.com/drive/v3/files/${encodedId}/export?mimeType=text/plain`,
      ext: ".txt",
    };
  }
  if (mimeType === "application/vnd.google-apps.spreadsheet") {
    return {
      url: `https://www.googleapis.com/drive/v3/files/${encodedId}/export?mimeType=text/csv`,
      ext: ".csv",
    };
  }
  if (mimeType === "application/vnd.google-apps.presentation") {
    return {
      url: `https://www.googleapis.com/drive/v3/files/${encodedId}/export?mimeType=text/plain`,
      ext: ".txt",
    };
  }

  const ext = path.extname(fileName).toLowerCase();
  const isSupportedMime =
    mimeType.startsWith("text/") ||
    mimeType === "application/json" ||
    mimeType === "message/rfc822";

  if (!ALLOWED_TEXT_EXTENSIONS.has(ext) && !isSupportedMime) {
    return undefined;
  }

  return {
    url: `https://www.googleapis.com/drive/v3/files/${encodedId}?alt=media`,
    ext: ALLOWED_TEXT_EXTENSIONS.has(ext)
      ? ext
      : mimeType === "application/json"
        ? ".json"
        : mimeType === "message/rfc822"
          ? ".eml"
          : ".txt",
  };
}

async function collectGoogleDriveFolderSignals(opts: {
  repoDir: string;
  db: AgentDatabase;
  source: WatchedFolderSourceConfig;
  maxFilesPerPoll: number;
  maxBytesPerFile: number;
  fetchImpl?: typeof fetch;
  vaultOptions?: VaultOptions;
}): Promise<RawSignalItem[]> {
  const folderId = extractDriveFolderId(opts.source.folderPathOrDriveId);
  const authEnvVar = (opts.source.authEnvVar?.trim() || "GOOGLE_DRIVE_ACCESS_TOKEN").trim();
  if (!/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(authEnvVar)) {
    throw new Error(`Invalid Google Drive authEnvVar "${authEnvVar}".`);
  }

  const pageSize = Math.min(100, opts.maxFilesPerPoll);
  const listUrl = `https://www.googleapis.com/drive/v3/files?q='${folderId}'+in+parents+and+trashed=false&fields=files(id,name,mimeType,modifiedTime,md5Checksum)&pageSize=${pageSize}`;
  const cursorKey = `${WATCHED_FOLDER_CURSOR_PREFIX}${opts.source.id}`;
  const prevCursors = opts.db.getState<Record<string, string>>(cursorKey) ?? {};

  return withScopedVaultSecrets(
    opts.repoDir,
    async () => {
      const accessToken = (process.env[authEnvVar] ?? "").trim();
      if (!accessToken) {
        throw new Error(
          `Missing Google Drive access token in ${authEnvVar} for watched folder "${opts.source.id}".`,
        );
      }

      const authHeaders = {
        Authorization: `Bearer ${accessToken}`,
        Accept: "application/json",
      };
      const listResp = await safeExternalFetch(
        listUrl,
        { method: "GET", headers: authHeaders },
        { fetchImpl: opts.fetchImpl },
      );
      if (!listResp.ok) {
        throw new Error(
          `Google Drive folder list failed with HTTP ${listResp.status} for "${opts.source.id}".`,
        );
      }

      const payload = (await listResp.json()) as { files?: DriveFileMetadata[] };
      const driveFiles = Array.isArray(payload.files) ? payload.files : [];

      const nextCursors: Record<string, string> = {};
      const emitted: RawSignalItem[] = [];

      for (const meta of driveFiles) {
        const fileId = (meta.id ?? "").trim();
        if (!/^[A-Za-z0-9_-]+$/.test(fileId)) continue;

        const fileName = (meta.name ?? fileId).trim();
        if (fileName.startsWith(".")) continue;

        const mimeType = (meta.mimeType ?? "").trim().toLowerCase();
        if (mimeType === "application/vnd.google-apps.folder") continue;

        const downloadSpec = resolveDriveDownloadEndpoint(fileId, fileName, mimeType);
        if (!downloadSpec) continue;

        const modifiedStamp = (meta.modifiedTime ?? meta.md5Checksum ?? "0").trim();
        const watermark = `${fileId}:${modifiedStamp}`;
        const prevWatermark = prevCursors[fileId];

        if (prevWatermark === watermark) {
          nextCursors[fileId] = watermark;
          continue;
        }

        if (emitted.length >= opts.maxFilesPerPoll) {
          if (prevWatermark !== undefined) {
            nextCursors[fileId] = prevWatermark;
          }
          continue;
        }

        const contentResp = await safeExternalFetch(
          downloadSpec.url,
          {
            method: "GET",
            headers: { Authorization: `Bearer ${accessToken}` },
          },
          { fetchImpl: opts.fetchImpl },
        );
        if (!contentResp.ok) {
          if (prevWatermark !== undefined) {
            nextCursors[fileId] = prevWatermark;
          }
          continue;
        }

        const rawBytes = Buffer.from(await contentResp.arrayBuffer());
        const boundedText = rawBytes.subarray(0, opts.maxBytesPerFile).toString("utf8");
        const updatedAt =
          meta.modifiedTime && !Number.isNaN(Date.parse(meta.modifiedTime))
            ? meta.modifiedTime
            : new Date().toISOString();

        nextCursors[fileId] = watermark;
        emitted.push(
          buildFileSignalItem({
            sourceKind: "gdrive-folder",
            sourceId: opts.source.id,
            itemKey: fileId,
            displayName: fileName,
            ext: downloadSpec.ext,
            rawText: boundedText,
            updatedAt,
            isModified: prevWatermark !== undefined,
            url: `https://drive.google.com/file/d/${encodeURIComponent(fileId)}/view`,
          }),
        );
      }

      opts.db.setState(cursorKey, nextCursors);
      return emitted;
    },
    opts.vaultOptions,
  );
}

/**
 * Ingests dropped `.txt`, `.md`, `.csv`, `.tsv`, `.json`, and `.eml` files from a local/mounted
 * folder or a Google Drive REST v3 folder, skipping unchanged watermarks and scrubbing secrets
 * immediately upon collection.
 */
export async function collectWatchedFolderSignals(opts: {
  repoDir: string;
  db: AgentDatabase;
  source: WatchedFolderSourceConfig;
  fetchImpl?: typeof fetch;
  vaultOptions?: VaultOptions;
}): Promise<RawSignalItem[]> {
  const maxFilesPerPoll = Math.max(1, opts.source.maxFilesPerPoll ?? DEFAULT_MAX_FILES_PER_POLL);
  const maxBytesPerFile = Math.max(256, opts.source.maxBytesPerFile ?? DEFAULT_MAX_BYTES_PER_FILE);
  const resolvedMode = resolveWatchedFolderMode(opts.source, opts.repoDir);

  if (resolvedMode === "gdrive") {
    return collectGoogleDriveFolderSignals({
      repoDir: opts.repoDir,
      db: opts.db,
      source: opts.source,
      maxFilesPerPoll,
      maxBytesPerFile,
      fetchImpl: opts.fetchImpl,
      vaultOptions: opts.vaultOptions,
    });
  }

  return collectLocalWatchedFolderSignals({
    repoDir: opts.repoDir,
    db: opts.db,
    source: opts.source,
    maxFilesPerPoll,
    maxBytesPerFile,
  });
}
