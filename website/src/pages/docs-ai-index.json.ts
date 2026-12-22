import fs from "node:fs";
import path from "node:path";
import type { APIRoute } from "astro";

interface DocsAiSectionEntry {
  heading: string;
  anchor: string;
  summary: string;
  commands: string[];
}

interface DocsAiPageEntry {
  slug: string;
  title: string;
  description: string;
  url: string;
  markdownUrl: string;
  headings: string[];
  cliCommands: string[];
  sections: DocsAiSectionEntry[];
}

function resolveDocsDir(): string {
  const fromWebsite = path.resolve(process.cwd(), "src/content/docs");
  if (fs.existsSync(fromWebsite)) return fromWebsite;
  return path.resolve(process.cwd(), "website/src/content/docs");
}

function unquoteYaml(raw: string): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).replace(/\\"/g, '"').replace(/''/g, "'");
  }
  return trimmed;
}

interface ParsedFrontmatter {
  title: string;
  description: string;
  body: string;
}

interface RawDocSection {
  rawHeading: string;
  lines: string[];
}

function parseFrontmatter(source: string): ParsedFrontmatter {
  const normalized = source.replace(/\r\n/g, "\n");
  const match = normalized.match(/^---\n([\s\S]*?)\n---\n?/);
  if (!match) {
    return { title: "", description: "", body: normalized };
  }
  const fmLines = match[1].split("\n");
  let title = "";
  let description = "";
  let currentKey: "title" | "description" | null = null;

  for (const line of fmLines) {
    const keyMatch = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (keyMatch) {
      const key = keyMatch[1];
      const val = keyMatch[2] ?? "";
      if (key === "title") {
        currentKey = "title";
        if (val !== ">" && val !== "|") title = unquoteYaml(val);
      } else if (key === "description") {
        currentKey = "description";
        if (val !== ">" && val !== "|") description = unquoteYaml(val);
      } else {
        currentKey = null;
      }
    } else if (currentKey && /^\s+\S/.test(line)) {
      const continuation = line.trim();
      if (currentKey === "title") {
        title = title ? `${title} ${continuation}` : continuation;
      } else if (currentKey === "description") {
        description = description ? `${description} ${continuation}` : continuation;
      }
    }
  }

  return {
    title,
    description,
    body: normalized.slice(match[0].length),
  };
}

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/gi, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&middot;/g, "·")
    .replace(/&amp;/g, "&");
}

function replaceBalancedDivBlocks(
  source: string,
  openTagPattern: RegExp,
  replacer: (fullBlock: string) => string,
): string {
  let cursor = 0;
  let output = "";
  const divTokenRegex = /<\/?div\b[^>]*>/gi;

  while (cursor < source.length) {
    const slice = source.slice(cursor);
    const openMatch = openTagPattern.exec(slice);
    if (!openMatch || openMatch.index === undefined) {
      output += slice;
      break;
    }

    const blockStart = cursor + openMatch.index;
    output += source.slice(cursor, blockStart);

    divTokenRegex.lastIndex = blockStart;
    let depth = 0;
    let blockEnd = -1;
    let token: RegExpExecArray | null;

    while ((token = divTokenRegex.exec(source)) !== null) {
      if (token[0].startsWith("</")) {
        depth -= 1;
        if (depth === 0) {
          blockEnd = divTokenRegex.lastIndex;
          break;
        }
      } else if (!token[0].endsWith("/>")) {
        depth += 1;
      }
    }

    if (blockEnd === -1) {
      output += source.slice(blockStart);
      break;
    }

    output += replacer(source.slice(blockStart, blockEnd));
    cursor = blockEnd;
  }

  return output;
}

function normalizeDocBody(rawBody: string): string {
  let cleaned = replaceBalancedDivBlocks(
    rawBody,
    /<div\b[^>]*class="[^"]*\bliftoff-themed-diagram\b[^"]*"[^>]*>/i,
    () => "",
  );
  cleaned = replaceBalancedDivBlocks(
    cleaned,
    /<div\b[^>]*class="[^"]*\bruntime-tabs\b[^"]*"[^>]*>/i,
    (block) => {
      const fences: string[] = [];
      const panelRegex =
        /<div\b[^>]*class="[^"]*\brt-panel\b[^"]*"[^>]*data-rt="([^"]+)"[^>]*>[\s\S]*?<pre[^>]*><code[^>]*>([\s\S]*?)<\/code><\/pre>[\s\S]*?<\/div>/gi;
      let panelMatch: RegExpExecArray | null;
      while ((panelMatch = panelRegex.exec(block)) !== null) {
        const rtKey = panelMatch[1]?.trim() ?? "cli";
        const code = decodeHtmlEntities(panelMatch[2] ?? "").replace(/\s+$/, "");
        if (!code.trim()) continue;
        const fenceLang = rtKey === "chat" ? "text" : "bash";
        fences.push(`\`\`\`${fenceLang}\n${code}\n\`\`\``);
      }
      return fences.length > 0 ? `\n\n${fences.join("\n\n")}\n\n` : "";
    },
  );
  return cleaned;
}

function slugifyHeading(rawHeading: string): string {
  return rawHeading
    .toLowerCase()
    .replace(/<[^>]+>/g, "")
    .replace(/[`"']/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function cleanHeadingDisplay(rawHeading: string): string {
  return decodeHtmlEntities(
    rawHeading
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .replace(/`/g, "")
      .replace(/\*\*/g, "")
      .replace(/\s+/g, " ")
      .trim(),
  );
}

function cleanPlainSummary(rawText: string, maxLen = 280): string {
  const stripped = decodeHtmlEntities(
    rawText
      .replace(/<\/?(?:div|img|span|pre|code|button|br|hr|p|a|strong|em|iframe)\b[^>]*>/gi, " ")
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .replace(/`/g, "")
      .replace(/\*\*([^*]+)\*\*/g, "$1")
      .replace(/\*([^*]+)\*/g, "$1")
      .replace(/__([^_]+)__/g, "$1")
      .replace(/\s+/g, " ")
      .trim(),
  );
  if (stripped.length <= maxLen) return stripped;
  const cut = stripped.slice(0, maxLen - 3);
  const lastSpace = cut.lastIndexOf(" ");
  return `${(lastSpace > 180 ? cut.slice(0, lastSpace) : cut).trimEnd()}...`;
}

function stripTrailingShellComment(cmdLine: string): string {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < cmdLine.length; i += 1) {
    const ch = cmdLine[i];
    const prev = i > 0 ? cmdLine[i - 1] : "";
    if (ch === "'" && !inDouble && prev !== "\\") {
      inSingle = !inSingle;
    } else if (ch === '"' && !inSingle && prev !== "\\") {
      inDouble = !inDouble;
    } else if (
      ch === "#" &&
      !inSingle &&
      !inDouble &&
      i > 0 &&
      /\s/.test(prev) &&
      (i + 1 === cmdLine.length || /\s/.test(cmdLine[i + 1] ?? ""))
    ) {
      return cmdLine.slice(0, i).trim();
    }
  }
  return cmdLine.trim();
}

function extractCommandsFromLines(lines: string[]): string[] {
  const seen = new Set<string>();
  const commands: string[] = [];
  let inFence = false;
  let fenceMarker = "";
  let pendingContinuation = "";

  const commitCandidate = (rawCandidate: string) => {
    const candidate = rawCandidate.replace(/\s+/g, " ").trim().replace(/^\$\s+/, "");
    if (candidate.startsWith("liftoff ") || candidate === "liftoff" || candidate.startsWith("npx ")) {
      const cleaned = stripTrailingShellComment(candidate);
      if (cleaned && !seen.has(cleaned)) {
        seen.add(cleaned);
        commands.push(cleaned);
      }
    }
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    const fenceMatch = trimmed.match(/^(`{3,}|~{3,})/);
    if (fenceMatch) {
      if (pendingContinuation) {
        commitCandidate(pendingContinuation);
        pendingContinuation = "";
      }
      const marker = fenceMatch[1]?.[0] ?? "`";
      if (!inFence) {
        inFence = true;
        fenceMarker = marker;
      } else if (trimmed.startsWith(fenceMarker.repeat(3))) {
        inFence = false;
        fenceMarker = "";
      }
      continue;
    }

    if (!inFence) continue;
    if (!trimmed || trimmed.startsWith("#")) {
      if (pendingContinuation) {
        commitCandidate(pendingContinuation);
        pendingContinuation = "";
      }
      continue;
    }

    if (trimmed.endsWith("\\")) {
      const withoutSlash = trimmed.slice(0, -1).trimEnd();
      pendingContinuation = pendingContinuation
        ? `${pendingContinuation} ${withoutSlash}`
        : withoutSlash;
      continue;
    }

    if (pendingContinuation) {
      commitCandidate(`${pendingContinuation} ${trimmed}`);
      pendingContinuation = "";
    } else {
      commitCandidate(trimmed);
    }
  }

  if (pendingContinuation) {
    commitCandidate(pendingContinuation);
  }

  return commands;
}

function extractSectionSummary(lines: string[]): string {
  const proseParagraphs: string[] = [];
  const listItems: string[] = [];
  const tableRows: string[] = [];
  let currentPara: string[] = [];
  let inFence = false;
  let fenceMarker = "";

  const flushPara = () => {
    if (currentPara.length > 0) {
      proseParagraphs.push(currentPara.join(" "));
      currentPara = [];
    }
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    const fenceMatch = trimmed.match(/^(`{3,}|~{3,})/);
    if (fenceMatch) {
      flushPara();
      const marker = fenceMatch[1]?.[0] ?? "`";
      if (!inFence) {
        inFence = true;
        fenceMarker = marker;
      } else if (trimmed.startsWith(fenceMarker.repeat(3))) {
        inFence = false;
        fenceMarker = "";
      }
      continue;
    }

    if (inFence) continue;
    if (!trimmed || trimmed === "---" || /^<\/?(?:div|img)\b/i.test(trimmed)) {
      flushPara();
      continue;
    }

    if (trimmed.startsWith("|")) {
      flushPara();
      if (!/^\|[\s:|-]+\|$/.test(trimmed)) {
        const cells = trimmed
          .replace(/^\||\|$/g, "")
          .split("|")
          .flatMap((c) => {
            const cell = c.trim();
            return cell ? [cell] : [];
          });
        if (cells.length > 0) {
          tableRows.push(cells.join(": "));
        }
      }
      continue;
    }

    const bulletMatch = trimmed.match(/^(?:[-*+]|\d+\.)\s+(.+)$/);
    if (bulletMatch) {
      flushPara();
      if (bulletMatch[1]) listItems.push(bulletMatch[1]);
      continue;
    }

    const quoteMatch = trimmed.match(/^>\s*(.+)$/);
    if (quoteMatch) {
      currentPara.push(quoteMatch[1] ?? "");
      continue;
    }

    currentPara.push(trimmed);
  }
  flushPara();

  if (proseParagraphs.length > 0) {
    return cleanPlainSummary(proseParagraphs[0] ?? "");
  }
  if (listItems.length > 0) {
    return cleanPlainSummary(listItems[0] ?? "");
  }
  if (tableRows.length > 1) {
    return cleanPlainSummary(tableRows[1] ?? tableRows[0] ?? "");
  }
  if (tableRows.length === 1) {
    return cleanPlainSummary(tableRows[0] ?? "");
  }
  return "";
}

function parseDocPage(filePath: string): DocsAiPageEntry {
  const slug = path.basename(filePath, ".md");
  const raw = fs.readFileSync(filePath, "utf8");
  const { title, description, body } = parseFrontmatter(raw);
  const normalizedBody = normalizeDocBody(body);
  const allLines = normalizedBody.split("\n");

  const introLines: string[] = [];
  const rawSections: RawDocSection[] = [];
  let currentSection: RawDocSection | null = null;
  let inFence = false;
  let fenceMarker = "";

  for (const line of allLines) {
    const trimmed = line.trim();
    const fenceMatch = trimmed.match(/^(`{3,}|~{3,})/);
    if (fenceMatch) {
      const marker = fenceMatch[1]?.[0] ?? "`";
      if (!inFence) {
        inFence = true;
        fenceMarker = marker;
      } else if (trimmed.startsWith(fenceMarker.repeat(3))) {
        inFence = false;
        fenceMarker = "";
      }
      if (currentSection) currentSection.lines.push(line);
      else introLines.push(line);
      continue;
    }

    if (!inFence) {
      const headingMatch = line.match(/^#{2,3}\s+(.+?)\s*$/);
      if (headingMatch) {
        currentSection = { rawHeading: headingMatch[1] ?? "", lines: [] };
        rawSections.push(currentSection);
        continue;
      }
    }

    if (currentSection) {
      currentSection.lines.push(line);
    } else {
      introLines.push(line);
    }
  }

  const seenAnchors = new Map<string, number>();
  const sections: DocsAiSectionEntry[] = rawSections.map((sec) => {
    const baseAnchor = slugifyHeading(sec.rawHeading);
    const count = seenAnchors.get(baseAnchor) ?? 0;
    seenAnchors.set(baseAnchor, count + 1);
    const anchor = count === 0 ? baseAnchor : `${baseAnchor}-${count}`;

    return {
      heading: cleanHeadingDisplay(sec.rawHeading),
      anchor,
      summary: extractSectionSummary(sec.lines),
      commands: extractCommandsFromLines(sec.lines),
    };
  });

  for (let i = 0; i < sections.length; i += 1) {
    const sec = sections[i];
    if (sec && !sec.summary) {
      const nextWithSummary = sections.slice(i + 1).find((candidate) => Boolean(candidate.summary));
      sec.summary = cleanPlainSummary(nextWithSummary?.summary || description || title);
    }
  }

  const cliCommandSet = new Set<string>(extractCommandsFromLines(introLines));
  for (const sec of sections) {
    for (const cmd of sec.commands) {
      cliCommandSet.add(cmd);
    }
  }

  return {
    slug,
    title: title || slug,
    description: cleanPlainSummary(description, 360),
    url: `/liftoff/${slug}/`,
    markdownUrl: `/liftoff/md/${slug}.md`,
    headings: sections.map((sec) => sec.heading),
    cliCommands: [...cliCommandSet],
    sections,
  };
}

export const GET: APIRoute = async () => {
  const docsDir = resolveDocsDir();
  const files = fs
    .readdirSync(docsDir)
    .filter((file) => file.endsWith(".md"))
    .sort((a, b) => a.localeCompare(b));

  const pages = files.map((file) => parseDocPage(path.join(docsDir, file)));
  const payload = {
    schemaVersion: "liftoff.docs-ai-index.v1",
    llmsTxtUrl: "https://tntengineering.github.io/liftoff/llms.txt",
    llmsFullTxtUrl: "https://tntengineering.github.io/liftoff/llms-full.txt",
    totalPages: pages.length,
    pages,
  };

  return new Response(`${JSON.stringify(payload, null, 2)}\n`, {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
    },
  });
};
