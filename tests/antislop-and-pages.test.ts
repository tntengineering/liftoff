import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { loadConfig } from "../src/config.ts";
import { estimateAgentInfraCost } from "../src/onboarding/cost.ts";
import { startUiServer } from "../src/server/serve.ts";

function verifySvgZeroOverlaps(svgPath: string): void {
  const raw = fs.readFileSync(svgPath, "utf8");
  assert.ok(!raw.includes("\u2014"), `${path.basename(svgPath)} must not contain em-dashes`);

  const vbMatch = raw.match(/viewBox="0\s+0\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)"/);
  assert.ok(vbMatch, `${path.basename(svgPath)} must declare viewBox`);
  const vbW = Number(vbMatch[1]);
  const vbH = Number(vbMatch[2]);

  const rects: Array<{ x0: number; y0: number; x1: number; y1: number }> = [];
  for (const m of raw.matchAll(/<rect\b([^>]*)\/?>/g)) {
    const attrs = m[1] ?? "";
    const getNum = (k: string) => {
      const am = attrs.match(new RegExp(`\\b${k}="([+-]?\\d+(?:\\.\\d+)?)"`));
      return am ? Number(am[1]) : 0;
    };
    const x = getNum("x");
    const y = getNum("y");
    const w = getNum("width");
    const h = getNum("height");
    if (w > 0 && h > 0 && (w < vbW - 4 || h < vbH - 4)) {
      rects.push({ x0: x, y0: y, x1: x + w, y1: y + h });
    }
  }

  const vlines: Array<{ x: number; y0: number; y1: number }> = [];
  const hlines: Array<{ y: number; x0: number; x1: number }> = [];
  for (const m of raw.matchAll(/<line\b([^>]*)\/?>/g)) {
    const attrs = m[1] ?? "";
    const getNum = (k: string) => {
      const am = attrs.match(new RegExp(`\\b${k}="([+-]?\\d+(?:\\.\\d+)?)"`));
      return am ? Number(am[1]) : 0;
    };
    const x1 = getNum("x1");
    const y1 = getNum("y1");
    const x2 = getNum("x2");
    const y2 = getNum("y2");
    if (Math.abs(x1 - x2) < 0.5) {
      vlines.push({ x: x1, y0: Math.min(y1, y2), y1: Math.max(y1, y2) });
    } else if (Math.abs(y1 - y2) < 0.5) {
      hlines.push({ y: y1, x0: Math.min(x1, x2), x1: Math.max(x1, x2) });
    }
  }

  const texts: Array<{ x0: number; y0: number; x1: number; y1: number; label: string }> = [];
  for (const m of raw.matchAll(/<text\b([^>]*)>([\s\S]*?)<\/text>/g)) {
    const attrs = m[1] ?? "";
    const label = (m[2] ?? "")
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .trim();
    if (!label) continue;
    const getNum = (k: string, def = 0) => {
      const am = attrs.match(new RegExp(`\\b${k}="([+-]?\\d+(?:\\.\\d+)?)"`));
      return am ? Number(am[1]) : def;
    };
    const x = getNum("x", 0);
    const y = getNum("y", 0);
    const fsPx = getNum("font-size", 14);
    const anchorMatch = attrs.match(/\btext-anchor="([^"]+)"/);
    const anchor = anchorMatch ? anchorMatch[1] : "start";
    const isMono = /mono|menlo/i.test(attrs);
    const w = label.length * fsPx * (isMono ? 0.65 : 0.63);
    const x0 = anchor === "middle" ? x - w / 2 : anchor === "end" ? x - w : x;
    const x1 = anchor === "middle" ? x + w / 2 : anchor === "end" ? x : x + w;
    const y0 = y - fsPx * 0.85;
    const y1 = y + fsPx * 0.25;
    texts.push({ x0, y0, x1, y1, label });
  }

  for (const t of texts) {
    assert.ok(
      t.x0 >= 8 && t.x1 <= vbW - 8 && t.y0 >= 4 && t.y1 <= vbH - 6,
      `${path.basename(svgPath)} text '${t.label}' overflows canvas`,
    );
    const cx = (t.x0 + t.x1) / 2;
    const cy = (t.y0 + t.y1) / 2;
    for (const r of rects) {
      if (cx >= r.x0 && cx <= r.x1 && cy >= r.y0 && cy <= r.y1) {
        assert.ok(
          t.x0 >= r.x0 + 6 && t.x1 <= r.x1 - 6 && t.y0 >= r.y0 + 3 && t.y1 <= r.y1 - 3,
          `${path.basename(svgPath)} text '${t.label}' overflows container box [${r.x0},${r.y0}..${r.x1},${r.y1}]`,
        );
      } else {
        const intersects = t.x0 < r.x1 && t.x1 > r.x0 && t.y0 < r.y1 && t.y1 > r.y0;
        assert.ok(
          !intersects,
          `${path.basename(svgPath)} text '${t.label}' collides with external box [${r.x0},${r.y0}..${r.x1},${r.y1}]`,
        );
      }
    }
    for (const vl of vlines) {
      const crosses = t.x0 - 4 < vl.x && vl.x < t.x1 + 4 && t.y1 > vl.y0 && t.y0 < vl.y1;
      assert.ok(!crosses, `${path.basename(svgPath)} text '${t.label}' crosses vertical line x=${vl.x}`);
    }
    for (const hl of hlines) {
      const crosses = t.y0 - 2 < hl.y && hl.y < t.y1 + 2 && t.x1 > hl.x0 && t.x0 < hl.x1;
      assert.ok(!crosses, `${path.basename(svgPath)} text '${t.label}' crosses horizontal line y=${hl.y}`);
    }
  }

  for (let i = 0; i < texts.length; i += 1) {
    const a = texts[i]!;
    for (let j = i + 1; j < texts.length; j += 1) {
      const b = texts[j]!;
      const collides = a.x0 < b.x1 + 4 && a.x1 + 4 > b.x0 && a.y0 < b.y1 + 2 && a.y1 + 2 > b.y0;
      assert.ok(
        !collides,
        `${path.basename(svgPath)} text collision between '${a.label}' and '${b.label}'`,
      );
    }
  }
}

describe("DESIGN.md spec, zero-overlap SVGs, Setup Studio, and Astro Starlight website", () => {
  it("conforms to Google Labs DESIGN.md spec, verifies zero SVG overlaps, and hosts Starlight docs without raw GitHub .md links", () => {
    const root = process.cwd();
    const designMd = fs.readFileSync(path.join(root, "DESIGN.md"), "utf8");
    const readme = fs.readFileSync(path.join(root, "README.md"), "utf8");
    const astroConfig = fs.readFileSync(path.join(root, "website", "astro.config.mjs"), "utf8");
    const landingAstro = fs.readFileSync(
      path.join(root, "website", "src", "pages", "index.astro"),
      "utf8",
    );
    const pagesWorkflow = fs.readFileSync(
      path.join(root, ".github", "workflows", "pages.yml"),
      "utf8",
    );

    // 1. Google Labs DESIGN.md spec check (front matter + canonical section headings in order)
    assert.match(designMd, /^---\nversion: alpha\n/);
    assert.ok(designMd.includes('primary: "#E32A01"'));
    assert.ok(designMd.includes('on-primary: "#FFFFFF"'));
    assert.ok(designMd.includes("fontFamily: IBM Plex Sans"));
    assert.ok(designMd.includes("fontFamily: Commit Mono"));
    const canonicalHeadings = [
      "## Overview",
      "## Colors",
      "## Typography",
      "## Layout",
      "## Elevation & Depth",
      "## Shapes",
      "## Motion & Micro-interaction",
      "## Voice & Content Strategy",
      "## Components",
      "## Do's and Don'ts",
    ];
    let prevIdx = -1;
    for (const h of canonicalHeadings) {
      const idx = designMd.indexOf(h);
      assert.ok(idx > prevIdx, `DESIGN.md missing or out-of-order section: ${h}`);
      prevIdx = idx;
    }

    // 2. Zero em-dashes (R-02) across DESIGN.md, README.md, landing page, and Starlight docs
    assert.ok(!designMd.includes("\u2014"), "DESIGN.md must not contain em-dashes (R-02)");
    assert.ok(!readme.includes("\u2014"), "README.md must not contain em-dashes (R-02)");
    assert.ok(!landingAstro.includes("\u2014"), "website/src/pages/index.astro must not contain em-dashes (R-02)");
    assert.ok(astroConfig.includes("@astrojs/starlight"));
    assert.ok(pagesWorkflow.includes("design-slop-cop"));
    assert.ok(pagesWorkflow.includes("actions/deploy-pages@v4"));

    // 3. Mathematical zero-overlap check on all 14 light & dark blueprint SVGs
    const svgFiles = fs
      .readdirSync(path.join(root, "docs", "assets"))
      .filter((f) => f.endsWith(".svg"));
    assert.equal(svgFiles.length, 14);
    for (const svgFile of svgFiles) {
      verifySvgZeroOverlaps(path.join(root, "docs", "assets", svgFile));
    }
    const customCss = fs.readFileSync(
      path.join(root, "website", "src", "styles", "custom.css"),
      "utf8",
    );
    assert.ok(customCss.includes(".liftoff-themed-diagram"));
    assert.ok(customCss.includes(".diagram-dark"));

    // 4. Starlight docs exist natively and landing page has zero raw GitHub .md links
    const docsDir = path.join(root, "website", "src", "content", "docs");
    const docFiles = fs.readdirSync(docsDir).filter((f) => f.endsWith(".md"));
    assert.ok(docFiles.length >= 12);
    const docSlugs = new Set(docFiles.map((f) => path.basename(f, ".md")));
    for (const docFile of docFiles) {
      const content = fs.readFileSync(path.join(docsDir, docFile), "utf8");
      assert.ok(!content.includes("\u2014"), `${docFile} must not contain em-dashes (R-02)`);
    }

    assert.ok(
      !/https:\/\/github\.com\/[^\s"')]+?\.md/.test(landingAstro),
      "Landing page must link to hosted Starlight docs rather than raw GitHub .md files",
    );

    for (const m of landingAstro.matchAll(/\$\{base\}\/([a-z0-9-]+)\//g)) {
      const slug = m[1]!;
      if (slug !== "assets") {
        assert.ok(docSlugs.has(slug), `Landing page links to missing Starlight doc slug: ${slug}`);
      }
    }

    // 5. Isometric architecture + isometric failover ring + isometric multi-agent pipeline (no pause-motion button)
    assert.ok(landingAstro.includes('class="iso-svg live-arch-svg"'));
    assert.ok(landingAstro.includes('class="iso-relay-svg"'));
    assert.ok(landingAstro.includes('class="iso-team-svg"'));
    assert.ok(!landingAstro.includes('id="motion-toggle"'));
    assert.ok(!landingAstro.includes('id="simulate-hop-btn"'));
    assert.ok(!/zero-trust execution pipeline|simulate live threat|isometric pipeline wafers/i.test(landingAstro));
    assert.ok(landingAstro.includes('id="trademark-disclaimer"'));
    assert.ok(landingAstro.includes('id="security-section"'));
    assert.ok(landingAstro.includes('href={`${base}/deploy/`}>Deploy</a>'));
    assert.ok(landingAstro.includes('href={`${base}/security/`}>Security</a>'));
    assert.ok(landingAstro.includes("liftoff deploy -c cloudflare"));
    assert.ok(landingAstro.includes("liftoff deploy -c azure"));
    assert.ok(landingAstro.includes("liftoff deploy -c linode"));
    assert.ok(landingAstro.includes("liftoff deploy -c aws"));
    assert.ok(landingAstro.includes("liftoff deploy -c hetzner"));
    assert.ok(landingAstro.includes("liftoff security-audit --fix"));
    assert.ok(landingAstro.includes("liftoff lockdown"));
    assert.ok(landingAstro.includes('id="sec-sim-stage"'));
    assert.ok(landingAstro.includes('class="iso-security-svg"'));
    assert.ok(landingAstro.includes('id="stack-section"'));
    assert.ok(landingAstro.includes('class="ledger-board"'));
    assert.ok(landingAstro.includes('id="connector-grid"'));
    assert.ok(landingAstro.includes('id="stack-prompt-code"'));
    assert.ok(!landingAstro.includes('class="stack-display-heading"'));
    assert.ok(!/works with (?:any|your entire) agent stack/i.test(landingAstro));
    assert.ok(!landingAstro.includes('class="sec-posture-list"'));
    assert.ok(landingAstro.includes('property="og:image"'));
    assert.ok(landingAstro.includes("https://tntengineering.github.io/liftoff/og-preview.png"));
    assert.ok(landingAstro.includes('name="twitter:card" content="summary_large_image"'));
    assert.ok(landingAstro.includes("favicon.svg"));
    assert.ok(landingAstro.includes("favicon-32x32.png"));
    assert.ok(landingAstro.includes("apple-touch-icon.png"));
    assert.ok(fs.existsSync(path.join(root, "website", "public", "favicon.svg")));
    assert.ok(fs.existsSync(path.join(root, "website", "public", "favicon-32x32.png")));
    assert.ok(fs.existsSync(path.join(root, "website", "public", "apple-touch-icon.png")));
    assert.ok(fs.existsSync(path.join(root, "website", "public", "og-preview.png")));
    assert.ok(landingAstro.includes('id="github-nav-link"'));
    assert.ok(landingAstro.includes('id="github-star-pill"'));
    assert.ok(landingAstro.includes("data-gh-stars"));
    assert.ok(landingAstro.includes('id="mobile-nav-toggle"'));
    assert.ok(landingAstro.includes('id="mobile-nav-drawer"'));
    assert.ok(!landingAstro.includes('class="trace-feed"'));
    assert.ok(!landingAstro.includes('class="spec-strip"'));
    assert.ok(landingAstro.includes('id="hero-prompt-code"'));
    assert.ok(landingAstro.includes('id="copy-prompt-btn"'));
    assert.ok(landingAstro.includes('id="install-tab-npx"'));
    assert.ok(landingAstro.includes('id="install-tab-uvx"'));
    assert.ok(landingAstro.includes('id="install-tab-go"'));
    assert.ok(landingAstro.includes('id="install-tab-cargo"'));
    assert.ok(landingAstro.includes('id="install-tab-curl"'));
    assert.ok(landingAstro.includes('class="theme-icon theme-icon-sun"'));
    assert.ok(landingAstro.includes('class="theme-icon theme-icon-moon"'));
    assert.ok(fs.existsSync(path.join(root, "pyproject.toml")));
    assert.ok(fs.existsSync(path.join(root, "python", "liftoff_runtime", "cli.py")));
    assert.ok(fs.existsSync(path.join(root, "go.mod")));
    assert.ok(fs.existsSync(path.join(root, "cmd", "liftoff", "main.go")));
    assert.ok(fs.existsSync(path.join(root, "Cargo.toml")));
    assert.ok(fs.existsSync(path.join(root, "runtimes", "rust", "src", "main.rs")));
    assert.ok(
      !/vibe[-\s]?coder|non[-\s]?technical/i.test(landingAstro),
      "Landing page must cater to both chat prompts and CLI without labeling users vibe coders or non-technicals",
    );
    assert.ok(fs.existsSync(path.join(root, "deploy", "provision-azure.sh")));
    assert.ok(fs.existsSync(path.join(root, "deploy", "provision-linode.sh")));
    assert.ok(fs.existsSync(path.join(root, "deploy", "provision-hetzner.sh")));
    assert.ok(fs.existsSync(path.join(root, "deploy", "install-open-model.sh")));

    const svgImports = [...landingAstro.matchAll(/from\s+"\.\.\/assets\/([a-z0-9-]+\.svg)"/g)].map(
      (m) => m[1]!,
    );
    assert.equal(
      svgImports.length,
      0,
      "Band 3 must render live animated Console walkthroughs instead of static screenshot SVG imports",
    );
    assert.ok(landingAstro.includes("Run your AI agents 24/7 on any cloud. Zero API token bills."));
    assert.ok(landingAstro.includes('id="wt-stage-team"'));
    assert.ok(landingAstro.includes('id="wt-stage-failover"'));
    assert.ok(landingAstro.includes('id="wt-stage-mcp"'));
    assert.ok(landingAstro.includes('id="wt-stage-setup"'));
    assert.ok(landingAstro.includes('class="wt-camera"'));
    assert.ok(landingAstro.includes('class="wt-pointer-rig"'));
    assert.ok(landingAstro.includes('class="wt-replay-btn"'));
    assert.ok(landingAstro.includes("Persistent node:sqlite + Postgres/Turso sync"));
    assert.ok(landingAstro.includes('id="recipes-section"'), "Landing page must highlight Starter Recipes");
    assert.ok(landingAstro.includes('id="recipe-tile-grid"'), "Landing page must use balanced 10-tile recipe grid");
    assert.ok(landingAstro.includes('id="lp-practice-preview"'), "Landing page must show live Practice Preview Card");
    assert.ok(landingAstro.includes("npx --yes @tntgrowth/liftoff recipes apply ad-spend-guard"));
    assert.ok(!landingAstro.includes("buildout-selfserve-note"), "Redundant bottom self-serve note must be removed");
    assert.ok(landingAstro.includes('id="work-with-us"'), "Landing page must include custom buildout lead-magnet section");
    assert.ok(landingAstro.includes('id="lead-inquiry-form"'), "Landing page must include functional inquiry form");
    assert.ok(landingAstro.includes('for="lead-name"'), "Lead form fields must have explicit <label for> (R-39)");
    assert.ok(landingAstro.includes('for="lead-email"'));
    assert.ok(landingAstro.includes('for="lead-company"'));
    assert.ok(landingAstro.includes('for="lead-focus"'));
    assert.ok(landingAstro.includes('for="lead-notes"'));
    assert.ok(landingAstro.includes(".kinetic-heading"), "Landing page must include E2B-style kinetic heading masks");
    assert.ok(landingAstro.includes(".hw-mask"));
    assert.ok(landingAstro.includes('id="ask-ai-widget"'), "Landing page must include Ask AI about LiftOff widget");
    assert.ok(landingAstro.includes("https://chatgpt.com/?q="));
    assert.ok(landingAstro.includes("https://claude.ai/new?q="));
    assert.ok(landingAstro.includes("https://www.perplexity.ai/search?q="));
    assert.ok(landingAstro.includes("https://www.google.com/search?udm=50&q="));
    assert.ok(landingAstro.includes("https://grok.com/?q="));

    const llmsTxt = fs.readFileSync(path.join(root, "llms.txt"), "utf8");
    const llmsFullTxt = fs.readFileSync(path.join(root, "llms-full.txt"), "utf8");
    assert.ok(!llmsTxt.includes("\u2014"), "llms.txt must not contain em-dashes (R-02)");
    assert.ok(!llmsFullTxt.includes("\u2014"), "llms-full.txt must not contain em-dashes (R-02)");
    assert.ok(llmsFullTxt.includes("@tntgrowth/liftoff"), "llms-full.txt must reference @tntgrowth/liftoff");
    assert.ok(fs.existsSync(path.join(root, "website", "public", "llms-full.txt")));

    const imgTags = [...landingAstro.matchAll(/<img[\s\S]*?\/>/g)].map((m) => m[0]);
    assert.ok(imgTags.length >= 14);
    for (const tag of imgTags) {
      assert.match(tag, /\bwidth=(?:\{|")/);
      assert.match(tag, /\bheight=(?:\{|")/);
    }
  });

  it("renders /setup Studio in continuous hairline grid with Light/Dark toggle, landmarks, and zero em-dashes", async () => {
    const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-antislop-wizard-"));
    try {
      fs.mkdirSync(path.join(tmpRepo, "agent"), { recursive: true });
      fs.writeFileSync(path.join(tmpRepo, "agent", "RUBRIC.md"), "# Prioritization Rules\n", "utf8");

      const config = loadConfig({
        AGENT_SLUG: "studio-check",
        AGENT_CLI: "mock",
        AGENT_REPO_DIR: tmpRepo,
        AGENT_DATA_DIR: path.join(tmpRepo, ".agent-data"),
        STORAGE_BACKEND: "local",
        UI_ENABLED: "true",
        UI_AUTH_MODE: "auto",
        UI_LOCAL_DEV_EMAIL: "dev@localhost",
      });

      const ui = await startUiServer({
        config,
        host: "127.0.0.1",
        port: 0,
        enableLocalSetupWizard: true,
      });
      try {
        const res = await fetch(`http://127.0.0.1:${ui.port}/setup`);
        assert.equal(res.status, 200);
        const html = await res.text();
        assert.ok(!html.includes("\u2014"), "/setup HTML must not contain em-dashes (R-02)");
        assert.ok(!html.includes("border-top: 3px"), "/setup must not use colored top card stripes");
        assert.ok(html.includes("IBM Plex Sans"), "/setup must use IBM Plex Sans typography");
        assert.ok(html.includes("Commit Mono"), "/setup must use Commit Mono typography");
        assert.ok(html.includes('id="theme-toggle"'), "/setup must ship a working theme toggle (R-21)");
        assert.ok(html.includes("theme-icon-sun"), "/setup theme toggle must render sun icon");
        assert.ok(html.includes("theme-icon-moon"), "/setup theme toggle must render moon icon");
        assert.ok(html.includes('class="console-sidebar"'), "/setup must render structured console sidebar");
        assert.ok(html.includes('id="studio-filter-input"'), "/setup must include live studio filter");
        assert.ok(html.includes("liftoff deploy -c cloudflare"), "/setup must include unified cloud deploy CLI");
        assert.ok(html.includes('<main id="main-content"'), "/setup must include <main> landmark (R-39)");
        assert.ok(html.includes('for="source-dir-input"'), "/setup fields must have explicit <label for> (R-39)");
        assert.ok(html.includes('for="artifact-url-input"'));
        assert.ok(html.includes('for="connector-kind-select"'));
        assert.ok(html.includes('id="step-recipes"'), "/setup must render Starter Recipes gallery");
        assert.ok(html.includes('id="practice-preview-card"'), "/setup must render Practice Preview Card");
        assert.ok(html.includes('value="web-diff"'), "/setup must include zero-API web-diff watcher option");

        const appRes = await fetch(`http://127.0.0.1:${ui.port}/`);
        assert.equal(appRes.status, 200);
        const appHtml = await appRes.text();
        assert.ok(appHtml.includes('id="app-sidebar"'), "App UI must share console sidebar shell");
        assert.ok(appHtml.includes("theme-icon-sun"), "App UI theme toggle must render sun icon");
        assert.ok(appHtml.includes("theme-icon-moon"), "App UI theme toggle must render moon icon");
        assert.ok(appHtml.includes("IBM Plex Sans"), "App UI must match landing page IBM Plex Sans");
        assert.ok(appHtml.includes("Commit Mono"), "App UI must match landing page Commit Mono");
      } finally {
        await ui.close();
      }

      const azureCost = estimateAgentInfraCost(tmpRepo, {
        envOverrides: { DEPLOY_TARGET: "azure", AZURE_VM_SIZE: "Standard_B1s" },
      });
      assert.equal(azureCost.platform, "azure");
      assert.equal(azureCost.standaloneMonthlyUsd, 7.59);

      const linodeCost = estimateAgentInfraCost(tmpRepo, {
        envOverrides: { DEPLOY_TARGET: "linode" },
      });
      assert.equal(linodeCost.platform, "linode");
      assert.equal(linodeCost.standaloneMonthlyUsd, 5.0);
    } finally {
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  });
});
