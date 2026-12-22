import fs from "node:fs";
import path from "node:path";
import type { APIRoute, GetStaticPaths } from "astro";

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

    const fullBlock = source.slice(blockStart, blockEnd);
    output += replacer(fullBlock);
    cursor = blockEnd;
  }

  return output;
}

function convertRuntimeTabsToMarkdown(block: string): string {
  const tabLabels = new Map<string, string>();
  const tabRegex = /<button\b[^>]*data-rt="([^"]+)"[^>]*>([\s\S]*?)<\/button>/gi;
  let tabMatch: RegExpExecArray | null;
  while ((tabMatch = tabRegex.exec(block)) !== null) {
    const rtKey = tabMatch[1]?.trim() ?? "";
    const label = decodeHtmlEntities((tabMatch[2] ?? "").replace(/<[^>]+>/g, "").trim());
    if (rtKey && label) {
      tabLabels.set(rtKey, label);
    }
  }

  const sections: string[] = [];
  const panelRegex =
    /<div\b[^>]*class="[^"]*\brt-panel\b[^"]*"[^>]*data-rt="([^"]+)"[^>]*>[\s\S]*?<pre[^>]*><code[^>]*>([\s\S]*?)<\/code><\/pre>[\s\S]*?<\/div>/gi;
  let panelMatch: RegExpExecArray | null;
  while ((panelMatch = panelRegex.exec(block)) !== null) {
    const rtKey = panelMatch[1]?.trim() ?? "cli";
    const code = decodeHtmlEntities(panelMatch[2] ?? "").replace(/\s+$/, "");
    if (!code.trim()) continue;
    const label = tabLabels.get(rtKey) ?? rtKey;
    const fenceLang = rtKey === "chat" ? "text" : "bash";
    sections.push(`**${label}:**\n\n\`\`\`${fenceLang}\n${code}\n\`\`\``);
  }

  return sections.length > 0 ? `\n\n${sections.join("\n\n")}\n\n` : "";
}

function cleanMarkdownForAgent(rawBody: string): string {
  let cleaned = replaceBalancedDivBlocks(
    rawBody,
    /<div\b[^>]*class="[^"]*\bliftoff-themed-diagram\b[^"]*"[^>]*>/i,
    () => "",
  );
  cleaned = replaceBalancedDivBlocks(
    cleaned,
    /<div\b[^>]*class="[^"]*\bruntime-tabs\b[^"]*"[^>]*>/i,
    convertRuntimeTabsToMarkdown,
  );
  return cleaned.replace(/\n{3,}/g, "\n\n").trim();
}

export const getStaticPaths: GetStaticPaths = async () => {
  const docsDir = resolveDocsDir();
  const files = fs
    .readdirSync(docsDir)
    .filter((file) => file.endsWith(".md"))
    .sort((a, b) => a.localeCompare(b));

  return files.map((file) => {
    const slug = path.basename(file, ".md");
    return {
      params: { slug },
      props: { slug, filePath: path.join(docsDir, file) },
    };
  });
};

export const GET: APIRoute = async ({ params, props }) => {
  const slug = String(props?.slug ?? params?.slug ?? "").trim();
  const docsDir = resolveDocsDir();
  const filePath =
    typeof props?.filePath === "string" && props.filePath
      ? props.filePath
      : path.join(docsDir, `${slug}.md`);

  if (!slug || !fs.existsSync(filePath)) {
    return new Response("Not found\n", {
      status: 404,
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
  }

  const raw = fs.readFileSync(filePath, "utf8");
  const { title, description, body } = parseFrontmatter(raw);
  const cleanedBody = cleanMarkdownForAgent(body);

  const header = [
    `# ${title || slug}`,
    `> ${description}`,
    `> Canonical URL: https://tntengineering.github.io/liftoff/${slug}/`,
    `> Full Docs Map (llms-full.txt): https://tntengineering.github.io/liftoff/llms-full.txt`,
    `> Machine-Readable Docs Index (JSON): https://tntengineering.github.io/liftoff/docs-ai-index.json`,
  ].join("\n");

  const markdownBody = `${header}\n\n${cleanedBody}\n`;

  return new Response(markdownBody, {
    headers: {
      "Content-Type": "text/markdown; charset=utf-8",
    },
  });
};
