import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { loadConfig } from "../src/config.ts";
import {
  computeBlueprintIntegritySha256,
  CURATED_BLUEPRINTS,
} from "../src/onboarding/blueprints.ts";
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
      assert.ok(content.startsWith("---\ntitle:"), `${docFile} must start with ---\\ntitle: YAML frontmatter`);
      assert.ok(!content.includes("\u2014"), `${docFile} must not contain em-dashes (R-02)`);
      assert.ok(!content.includes("\u2013"), `${docFile} must not contain en-dashes (R-02)`);
    }
    assert.ok(docSlugs.has("blueprints-and-day2-ops"), "Starlight docs must include blueprints-and-day2-ops.md");
    assert.ok(docSlugs.has("claude-and-codex-plugins"), "Starlight docs must include claude-and-codex-plugins.md");
    assert.ok(
      astroConfig.includes('slug: "blueprints-and-day2-ops"'),
      "website/astro.config.mjs sidebar must wire blueprints-and-day2-ops",
    );
    assert.ok(
      astroConfig.includes('slug: "claude-and-codex-plugins"'),
      "website/astro.config.mjs sidebar must wire claude-and-codex-plugins",
    );
    assert.ok(landingAstro.includes('id="hb-tab-plugin"'), "Landing page hero console must expose #hb-tab-plugin");
    assert.ok(landingAstro.includes('id="nl-goal-input"'), "Landing page Build-Your-Own modal must expose #nl-goal-input");
    assert.ok(landingAstro.includes('id="nl-stitch-btn"'), "Landing page Build-Your-Own modal must expose #nl-stitch-btn");
    assert.ok(landingAstro.includes("liftoff request-connector"), "Landing page must expose missing-connector CLI flagging");
    assert.ok(
      astroConfig.includes('PageTitle: "./src/components/PageTitle.astro"'),
      "website/astro.config.mjs must wire PageTitle: \"./src/components/PageTitle.astro\"",
    );

    const pageTitleAstroPath = path.join(root, "website", "src", "components", "PageTitle.astro");
    const docsAiIndexPath = path.join(root, "website", "src", "pages", "docs-ai-index.json.ts");
    const cleanMdRoutePath = path.join(root, "website", "src", "pages", "md", "[slug].md.ts");
    assert.ok(fs.existsSync(pageTitleAstroPath), "website/src/components/PageTitle.astro must exist");
    assert.ok(fs.existsSync(docsAiIndexPath), "website/src/pages/docs-ai-index.json.ts must exist");
    assert.ok(fs.existsSync(cleanMdRoutePath), "website/src/pages/md/[slug].md.ts must exist");

    const pageTitleAstro = fs.readFileSync(pageTitleAstroPath, "utf8");
    const docsAiIndexTs = fs.readFileSync(docsAiIndexPath, "utf8");
    const cleanMdRouteTs = fs.readFileSync(cleanMdRoutePath, "utf8");
    assert.ok(!pageTitleAstro.includes("\u2014"), "website/src/components/PageTitle.astro must not contain em-dashes (R-02)");
    assert.ok(!docsAiIndexTs.includes("\u2014"), "website/src/pages/docs-ai-index.json.ts must not contain em-dashes (R-02)");
    assert.ok(!cleanMdRouteTs.includes("\u2014"), "website/src/pages/md/[slug].md.ts must not contain em-dashes (R-02)");
    assert.ok(pageTitleAstro.includes('id="docs-ask-ai-bar"'), "PageTitle.astro must render #docs-ask-ai-bar");
    assert.ok(pageTitleAstro.includes('id="docs-open-ask-ai-btn"'), "PageTitle.astro must render #docs-open-ask-ai-btn");
    assert.ok(pageTitleAstro.includes('id="docs-ask-ai-dialog"'), "PageTitle.astro must render <dialog id=\"docs-ask-ai-dialog\">");
    assert.ok(docsAiIndexTs.includes("liftoff.docs-ai-index.v1"), "docs-ai-index.json.ts must emit liftoff.docs-ai-index.v1");

    assert.ok(
      !/https:\/\/github\.com\/[^\s"')]+?\.md/.test(landingAstro),
      "Landing page must link to hosted Starlight docs rather than raw GitHub .md files",
    );

    for (const m of landingAstro.matchAll(/\$\{base\}\/([a-z0-9-]+)\//g)) {
      const slug = m[1]!;
      if (slug !== "assets" && slug !== "blueprints") {
        assert.ok(docSlugs.has(slug), `Landing page links to missing Starlight doc slug: ${slug}`);
      }
    }

    const runGraphic = fs.readFileSync(path.join(root, "website/src/components/RunIllustration.astro"), "utf8");
    const teamGraphic = fs.readFileSync(path.join(root, "website/src/components/TeamIllustration.astro"), "utf8");
    assert.ok(landingAstro.includes("<RunIllustration />") && landingAstro.includes("<TeamIllustration "));
    for (const graphic of [runGraphic, teamGraphic]) {
      assert.ok(graphic.includes("prefers-reduced-motion: no-preference"));
      assert.ok(!graphic.includes("<text"), "The examples need readable HTML captions at phone widths.");
    }
    assert.ok(landingAstro.includes('aria-label="Team examples"'));
    assert.ok(landingAstro.includes("You set the revision limit."));
    assert.ok(landingAstro.includes("Separate checks cover report validation"));
    assert.doesNotMatch(landingAstro, /before anything ships|1-pass revision|QA &amp; SECRET GATE/i);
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
    assert.ok(landingAstro.includes('id="sec-scroll-viewport"'), "Security section must render E2B-style continuous scroll viewport");
    assert.ok(landingAstro.includes('id="sec-scroll-track"'), "Security section must render #sec-scroll-track");
    assert.ok(landingAstro.includes('id="sec-carousel-prev"'), "Security section must render Previous step control");
    assert.ok(landingAstro.includes('id="sec-carousel-next"'), "Security section must render Next step control");
    assert.equal(
      [...landingAstro.matchAll(/<figure class="sec-scene">/g)].length,
      6,
      "Expected 6 bespoke story-driven security scene diagrams (.sec-scene) covering Layers 01-12",
    );
    assert.ok(!landingAstro.includes('id="sec-sim-stage"'), "Cluttered stacked 4-tower simulator must be removed");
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
    assert.ok(landingAstro.includes('id="install-tab-plugin"'));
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
    assert.ok(fs.existsSync(path.join(root, "app.json")));
    assert.ok(fs.existsSync(path.join(root, "render.yaml")));
    assert.ok(fs.existsSync(path.join(root, "railway.json")));
    assert.ok(fs.existsSync(path.join(root, ".do", "deploy.template.yaml")));
    assert.ok(fs.existsSync(path.join(root, "deploy", "aws-lightsail.cfn.yaml")));
    assert.ok(fs.existsSync(path.join(root, "deploy", "azuredeploy.json")));
    assert.equal(JSON.parse(fs.readFileSync(path.join(root, "app.json"), "utf8")).name, "liftoff-agent");
    assert.ok(JSON.parse(fs.readFileSync(path.join(root, "railway.json"), "utf8")).deploy.startCommand.includes("daemon"));
    assert.ok(JSON.parse(fs.readFileSync(path.join(root, "deploy", "azuredeploy.json"), "utf8")).parameters.vmSize.defaultValue === "Standard_B1s");
    assert.ok(landingAstro.includes('id="host-browser-launch-btn"'), "Deploy section must include dynamic multi-cloud 1-click browser deploy button");

    const svgImports = [...landingAstro.matchAll(/from\s+"\.\.\/assets\/([a-z0-9-]+\.svg)"/g)].map(
      (m) => m[1]!,
    );
    assert.equal(
      svgImports.length,
      0,
      "Band 3 must render live animated Console walkthroughs instead of static screenshot SVG imports",
    );
    assert.ok(landingAstro.includes('id="hero-shift-heading"'), "Hero h1 must render animated shift heading");
    assert.ok(landingAstro.includes('aria-label="Run AI agents on a schedule."'));
    assert.ok(landingAstro.includes("every morning."));
    assert.ok(landingAstro.includes("every hour."));
    assert.ok(landingAstro.includes("overnight."));
    assert.ok(!landingAstro.includes("on $0 free tiers."));
    assert.ok(landingAstro.includes('id="hero-pixel-canvas"'), "Hero h1 must render pixel-explosion canvas");
    assert.ok(!/Canva\s*(?:&amp;|&)\s*SaaS/i.test(landingAstro), "Hero & surface copy must stay tool-agnostic rather than singling out Canva");
    assert.ok(!landingAstro.includes("shell.cloud.google.com"), "Hero console must stay cloud-agnostic rather than linking directly to GCP Cloud Shell");
    assert.ok(!/Zero-terminal browser launch|Zero-leakage OAuth/i.test(landingAstro), "Hero Web AI console must avoid stacked AI-slop headings");
    assert.ok(landingAstro.includes('id="choose-cloud-btn"'), "Hero Web AI console must render cloud-agnostic #choose-cloud-btn");
    assert.ok(landingAstro.includes('id="hero-zero-token-callout"'), "Hero summary must highlight the outcome");
    assert.ok(landingAstro.includes('id="custom-recipe-builder"'), "Recipes section must include interactive Custom Recipe Builder");
    const discovery = landingAstro.slice(landingAstro.indexOf('id="recipes-section"'), landingAstro.indexOf('id="iso-scroll-runway"'));
    assert.ok(discovery.includes('id="describe-task"') && discovery.includes('id="byo-nl-inline-input"'));
    assert.equal(landingAstro.match(/id="byo-nl-inline-form"/g)?.length, 1);
    assert.ok(!landingAstro.includes("Need a workflow outside these templates?"));
    assert.ok(!landingAstro.includes('id="recipe-custom-tab-btn"'), "Old Build your own filter tab button must be removed from #recipes-section");
    assert.ok(landingAstro.includes('id="custom-recipe-modal"'), "Centered Build Your Own CTA must open <dialog id='custom-recipe-modal'>");
    assert.ok(landingAstro.includes('id="cb-alert-select"'), "Build Your Own modal must decouple Cloud host (#cb-cloud-select) and Alerts (#cb-alert-select)");
    assert.ok(landingAstro.includes('value="none" data-title="None yet (add later)"'), "Build Your Own Data source dropdown must support None yet (add later)");
    assert.ok(landingAstro.includes('value="glm-vm"') && landingAstro.includes('value="glm"'), "Build Your Own AI model dropdown must support both open-source GLM-4 9B VM and Z.ai GLM Coding Plan");
    assert.ok(
      landingAstro.includes('value="qwen-coder"') &&
        landingAstro.includes('value="deepseek-r1"') &&
        landingAstro.includes('value="hermes3"') &&
        landingAstro.includes('value="kimi"'),
      "Build Your Own AI model dropdown must include specific open-source and coding models beyond generic Ollama",
    );
    assert.ok(landingAstro.includes('value="always-on"'), "Build Your Own Schedule dropdown must include Always-on (no schedule)");
    assert.ok(landingAstro.includes('value="none" data-title="No alerts"'), "Build Your Own Alerts dropdown must include No alerts option");
    assert.ok(
      landingAstro.includes('value="custom-open"') && landingAstro.includes('id="cb-open-model-input"'),
      "Build Your Own modal must let users enter any arbitrary Ollama or GGUF open-source model tag",
    );
    assert.ok(
      landingAstro.includes('class="surf-iso-browser"') &&
        landingAstro.includes('class="liftoff-ui-rail"') &&
        landingAstro.includes('class="surf-route-tags"'),
      "Alternating #surfaces-section splits must render isometric LiftOff UI browser mockups and scroll-reveal route sub-tags",
    );
    assert.ok(landingAstro.includes('id="byo-open-builder-btn"'), "Centered Build Your Own CTA section must include primary #byo-open-builder-btn");
    assert.ok(landingAstro.includes('id="byo-formula-pill"'), "Centered Build Your Own CTA section must include live cycling #byo-formula-pill");
    assert.ok(landingAstro.includes('id="byo-formula-progress"'), "Try stack box must include 60fps progress sweep bar");
    assert.ok(landingAstro.includes('id="byo-stage-canvas"'), "Centered Build Your Own CTA section must include converging #byo-stage-canvas");
    assert.ok(landingAstro.includes('id="cloud-cost-calculator"'), "Deploy section must include interactive Cloud Cost Calculator");
    assert.ok(landingAstro.includes('id="cloud-cost-modal"'), "Cloud Cost Calculator must open inside a modal dialog");
    assert.ok(landingAstro.includes('id="modal-host-prompt-code"'), "Cloud Cost Calculator modal must provide AI harness prompt alongside CLI");
    assert.ok(landingAstro.includes('id="modal-copy-prompt-btn"'), "Cloud Cost Calculator modal must provide Copy prompt button");
    assert.ok(landingAstro.includes('id="calc-open-model-btn"'), "Cloud Cost Calculator modal must provide 1-click free open-model toggle");
    assert.ok(landingAstro.includes('id="webai-tab-prompt"'), "Hero Web AI tab must default to copyable AI Prompt");
    assert.ok(landingAstro.includes('id="copy-webai-reuse-btn"'), "Hero Web AI tab must include Copy prompt button");
    const faq = landingAstro.slice(landingAstro.indexOf('id="readiness-section"'), landingAstro.indexOf('id="launch-closer-section"'));
    assert.ok(faq.includes('id="readiness-heading">Before you start</h2>'));
    assert.match(faq, /<details class="run-details" open>\s*<summary>What will I pay\?<\/summary>/);
    assert.equal(faq.match(/<summary>/g)?.length, 4);
    assert.ok(!faq.includes("Copy prompt"));
    assert.ok(landingAstro.includes('id="sec-tab-skills"'), "Security dock must include Skill Scanner tab");
    assert.ok(landingAstro.includes('id="sec-tab-vault"'), "Security dock must include Zero-.env Vault tab");
    assert.ok(landingAstro.includes('id="sec-tab-dbguard"'), "Security dock must include DB & API Guard tab");
    assert.ok(landingAstro.includes('id="wm-ember-canvas"'), "Footer wordmark must include subtle hover micro-pixel canvas");
    assert.ok(landingAstro.includes('id="open-cost-modal-btn"'), "Deploy section must include button to open cost modal");
    assert.ok(landingAstro.includes("initIsometricDropdowns"), "All selects on page must render bespoke isometric glimmer dropdowns");
    assert.ok(!/>[^<]*Day-2[^<]*</i.test(landingAstro), "Visible landing-page copy must avoid 'Day-2' DevOps jargon");
    assert.ok(docSlugs.has("coding-agents-and-ides"), "Starlight docs must include coding-agents-and-ides.md");
    assert.ok(landingAstro.includes("grok.com/connectors"));
    assert.ok(landingAstro.includes("Meta Muse"));
    assert.ok(landingAstro.includes("liftoff brain migrate"));
    assert.ok(
      landingAstro.includes('<section class="band reveal-band" id="surfaces-section"'),
      "Band 3 (#surfaces-section) must span full container width without .section-pad side margins",
    );
    assert.ok(landingAstro.includes('class="surfaces-ledger"'), "Band 3 must render full-bleed .surfaces-ledger");
    assert.ok(landingAstro.includes('id="surf-split-chat"'), "Band 3 must render Split 1 (#surf-split-chat)");
    assert.ok(landingAstro.includes('id="surf-split-mcp"'), "Band 3 must render Split 2 (#surf-split-mcp)");
    assert.ok(landingAstro.includes('id="surf-split-computer"'), "Band 3 must render Split 3 (#surf-split-computer)");
    assert.ok(!landingAstro.includes('class="surf-eyebrow"'), "Band 3 must not use numbered uppercase AI-slop eyebrows");
    assert.equal(
      [...landingAstro.matchAll(/class="surf-iso-browser"/g)].length,
      3,
      "Band 3 must render 3 self-cycling isometric LiftOff UI browsers (1 per split)",
    );
    assert.ok(!landingAstro.includes('class="surf-beat-row"'), "Band 3 must auto-cycle states without bottom step tabs");
    assert.ok(!landingAstro.includes('class="surface-tabs"'), "Old 7-tab strip must be removed from Band 3");
    assert.ok(!landingAstro.includes('class="wt-camera"'), "Old whole-box .wt-camera zoom rig must be removed from Band 3");
    assert.ok(landingAstro.includes('id="comparison-scoreboard"'), "Band 4 must render unified instant-scan #comparison-scoreboard");
    assert.ok(landingAstro.includes('class="comp-col-liftoff"'), "Band 4 scoreboard must spotlight .comp-col-liftoff column");
    assert.ok(!landingAstro.includes('class="outgrow-grid"'), "Duplicate .outgrow-grid cards above comparison table must be removed");
    assert.ok(fs.existsSync(path.join(root, "oxlint.config.ts")), "oxlint.config.ts for dmmulroy/anti-slop must exist");
    assert.ok(fs.existsSync(path.join(root, "tools", "oxlint", "anti-slop", "UPSTREAM.md")), "tools/oxlint/anti-slop/UPSTREAM.md provenance file must exist");
    assert.ok(landingAstro.includes('id="stack-active-iso"'), "Integration dock must mirror active card's functional isometric icon");
    assert.ok(landingAstro.includes('id="stack-filter-same-btn"'), "Integration dock must provide functional category filter action");
    assert.ok(landingAstro.includes("Persistent node:sqlite + Postgres/Turso sync"));
    assert.ok(landingAstro.includes('id="recipes-section"'), "Landing page must highlight Starter Recipes");
    const quickStart = landingAstro.indexOf('<div id="quick-preview"');
    const modeStart = landingAstro.indexOf('id="quick-modes"');
    assert.ok(modeStart > landingAstro.indexOf('id="recipe-active-title"') && modeStart < landingAstro.indexOf('id="lp-finding-list"'));
    assert.ok(quickStart > modeStart && !landingAstro.includes("Try this check in your browser"));
    const quickChecks = landingAstro.slice(quickStart, landingAstro.indexOf('<div class="recipe-launch-pane"', quickStart));
    assert.equal(quickChecks.match(/<form [^>]*autocomplete="off"/g)?.length, 2);
    for (const id of ["quick-used", "quick-limit", "quick-note"]) {
      assert.ok(quickChecks.includes(`<label for="${id}"`));
    }
    assert.doesNotMatch(quickChecks, /\b(?:name|action|formaction)=/);
    const quickScript = landingAstro.match(/<script>\s*import \{ evaluateRecipeItem, parseBudgetPair \}[\s\S]*?<\/script>/)?.[0] ?? "";
    assert.match(quickScript, /event\.preventDefault\(\)/);
    assert.match(quickScript, /output\.replaceChildren\(label/);
    assert.doesNotMatch(quickScript, /fetch\(|sendBeacon|XMLHttpRequest|localStorage|sessionStorage|\.innerHTML|\.cookie|console\./);
    assert.ok(landingAstro.includes('id="recipe-tile-grid"'), "Landing page must use balanced 11-tile recipe grid");
    assert.ok(landingAstro.includes('id: "portal-browser-ops"'), "Landing page starterRecipes must include portal-browser-ops");
    assert.ok(landingAstro.includes('id: "synter-cross-channel-ads"'), "Landing page starterRecipes must include synter-cross-channel-ads");
    assert.ok(landingAstro.includes('id="bp-book-setup-link"'), "Blueprints section must offer selective TNT Growth setup call link");
    assert.ok(landingAstro.includes('id="closer-book-setup-link"'), "Closer section must offer selective architecture review call link");
    assert.ok(landingAstro.includes("https://tntgrowth.com/book-a-call"), "Selective concierge links must point to TNT Growth book-a-call");
    assert.ok(readme.includes('href="#computer-use-agents"'), "README top anchor bar must link to #computer-use-agents");
    assert.ok(readme.includes('<a id="computer-use-agents"></a>'), "README must include #computer-use-agents section");
    assert.ok(readme.includes('href="#shareable-blueprints"'), "README top anchor bar must link to #shareable-blueprints");
    assert.ok(readme.includes('<a id="shareable-blueprints"></a>'), "README must include #shareable-blueprints section");
    assert.ok(fs.existsSync(path.join(root, "website", "src", "content", "docs", "computer-use.md")));
    assert.ok(fs.existsSync(path.join(root, "website", "src", "content", "docs", "blueprints-and-day2-ops.md")));
    assert.ok(
      landingAstro.includes('<html lang="en" data-theme="dark" data-motion="running">'),
      "Landing page must default to dark theme out of the box",
    );
    assert.ok(landingAstro.includes('id="blueprints-section"'), "Landing page must render Shareable Multi-Agent Blueprints section");
    assert.ok(
      landingAstro.includes('<h2 id="blueprints-heading">Preview a team of agents</h2>'),
      "Landing page must render #blueprints-heading",
    );
    assert.ok(landingAstro.includes('id="blueprint-inspector"'), "Landing page must render live #blueprint-inspector");
    assert.ok(landingAstro.includes('id="blueprint-download-link"'), "Landing page must render direct .liftoff.json #blueprint-download-link");
    assert.ok(landingAstro.includes("Import sets up the first agent on your computer and saves the full plan."));
    assert.ok(landingAstro.includes("Copy preview prompt"));
    assert.ok(!landingAstro.includes("1-prompt chat install"));
    assert.ok(!landingAstro.includes('id="closer-blueprint-dl"'), "Keep the download with the selected blueprint");
    assert.ok(landingAstro.includes('href="#blueprints-section"'), "Topbar and mobile nav must link to #blueprints-section");
    assert.ok(landingAstro.includes('"department desk"'), "Kinetic headings decodePhrases must include 'department desk'");
    assert.ok(landingAstro.includes('id="topbar-demo-cta" href="#sample-day"'));
    assert.ok(landingAstro.includes('id="hero-trust-note"'), "Hero must render #hero-trust-note below .cta-row");
    const hosting = landingAstro.slice(landingAstro.indexOf('id="deploy-heading"'), landingAstro.indexOf('id="cloud-cost-modal"'));
    assert.equal(hosting.match(/role="tablist"/g)?.length, 1);
    assert.ok(!hosting.includes("<details"), "Hosting choices must be visible on arrival");
    assert.ok(hosting.includes('aria-controls="host-detail-panel"'));
    const providers = landingAstro.slice(landingAstro.indexOf("const hostingProviders"), landingAstro.indexOf("const connectors:"));
    const ids = Array.from(providers.matchAll(/cloudId: "([a-z]+)"/g), match => match[1]);
    assert.equal(ids.length, 12);
    assert.equal(new Set(ids).size, ids.length, "Each hosting logo needs a distinct selection");
    assert.ok(landingAstro.includes('"What would you hand off?",'));
    assert.ok(landingAstro.includes('href="#sample-day">See what LiftOff can do</a>'));
    const launch = fs.readFileSync(path.join(root, "website/src/components/DayLaunch.astro"), "utf8");
    assert.ok(!launch.includes("<button"));
    assert.ok(launch.includes("prefers-reduced-motion: no-preference"));
    const sampleDay = fs.readFileSync(path.join(root, "website/src/components/SampleDay.astro"), "utf8");
    const examples = Array.from(sampleDay.matchAll(/id: "([a-z-]+)", name:/g), (match) => match[1]);
    assert.deepEqual(examples, ["web-competitor", "inbox-vip", "call-lead-scorer", "sla-watchdog", "workspace"]);
    const walkthroughs = landingAstro.slice(landingAstro.indexOf("const walkthroughs ="), landingAstro.indexOf("const starterRecipes ="));
    assert.deepEqual(Array.from(walkthroughs.matchAll(/id: "([a-z-]+)"/g), m => m[1]), examples);
    for (const id of examples.filter(id => id !== "workspace")) {
      assert.ok(landingAstro.includes(`id: "${id}"`), `Missing template for ${id}`);
    }
    assert.match(sampleDay, /Ask before enabling workspace-write or scheduling runs/);
    assert.match(sampleDay, /without committing, pushing or merging/);
    assert.ok(landingAstro.indexOf("<DayLaunch />") > landingAstro.indexOf('id="launch-closer-section"'));
    assert.ok(landingAstro.includes('id="launch-closer-section"'), "Landing page must render final #launch-closer-section PLG closer");
    assert.ok(landingAstro.includes('id="closer-deploy-btn"'), "Closer band must render #closer-deploy-btn");
    assert.ok(landingAstro.includes('id="copy-closer-btn"'), "Closer band must render #copy-closer-btn");

    const orderedSectionMarkers = [
      'id="hero-section"',
      'id="sample-day"',
      'id="recipes-section"',
      'id="iso-scroll-runway"',
      'id="stack-section"',
      'id="deploy-section"',
      'id="build-your-own-cta-section"',
      'id="surfaces-section"',
      'id="security-section"',
      'id="blueprints-section"',
      'id="failover-team-section"',
      'id="comparison-section"',
      'id="readiness-section"',
      'id="launch-closer-section"',
      'id="docs-section"',
    ];
    let prevSectionPos = -1;
    for (const marker of orderedSectionMarkers) {
      const pos = landingAstro.indexOf(marker);
      assert.ok(pos > prevSectionPos, `Landing page funnel section missing or out of order: ${marker}`);
      prevSectionPos = pos;
    }

    const expectedBlueprintIds = [
      "paid-media-command-desk",
      "inbound-call-and-revops-desk",
      "retention-and-vip-ops-desk",
      "no-api-portal-and-finops-desk",
      "engineering-release-and-security-desk",
    ];
    assert.equal(CURATED_BLUEPRINTS.length, 5, "Expected 5 curated shareable blueprints");
    for (const bpId of expectedBlueprintIds) {
      assert.ok(landingAstro.includes(`id: "${bpId}"`), `Landing page must render blueprint ${bpId}`);
      const pubPath = path.join(root, "website", "public", "blueprints", `${bpId}.liftoff.json`);
      assert.ok(fs.existsSync(pubPath), `Missing public hosted blueprint JSON: ${pubPath}`);
      const rawBp = fs.readFileSync(pubPath, "utf8");
      assert.ok(!rawBp.includes("\u2014") && !rawBp.includes("\u2013"), `${bpId}.liftoff.json must not contain em/en-dashes`);
      const parsedBp = JSON.parse(rawBp);
      assert.equal(parsedBp.schemaVersion, "liftoff.blueprint.v1");
      assert.equal(parsedBp.id, bpId);
      assert.equal(parsedBp.integritySha256, computeBlueprintIntegritySha256(parsedBp));
    }
    assert.ok(landingAstro.includes('id="lp-practice-preview"'), "Landing page must show live Practice Preview Card");
    assert.ok(landingAstro.includes("npx --yes @tntgrowth/liftoff preview ad-spend-guard --sample"));
    assert.ok(landingAstro.includes('id="hb-panel-launch" role="tabpanel" aria-labelledby="hb-tab-launch" hidden>'));
    assert.ok(landingAstro.includes('id="hb-tab-live" aria-selected="true"'));
    assert.ok(landingAstro.includes('href="#build-your-own-cta-section">Advanced setup'));
    assert.ok(!landingAstro.includes("buildout-selfserve-note"), "Redundant bottom self-serve note must be removed");
    assert.ok(!landingAstro.includes('id="work-with-us"'), "Custom buildout section must be removed");
    assert.ok(!landingAstro.includes('id="lead-inquiry-form"'), "Lead inquiry form must be removed");
    assert.ok(!landingAstro.includes('href="#work-with-us"'), "No dead anchor links to removed #work-with-us (R-24)");
    assert.ok(landingAstro.includes(".kinetic-heading"), "Landing page must include E2B-style kinetic heading masks");
    assert.ok(landingAstro.includes(".hw-mask"));
    assert.ok(landingAstro.includes('id="ask-ai-widget"'), "Landing page must include Ask AI about LiftOff widget");
    assert.ok(landingAstro.includes("https://chatgpt.com/?q="));
    assert.ok(landingAstro.includes("https://claude.ai/new?q="));
    assert.ok(landingAstro.includes("https://www.perplexity.ai/search?q="));
    assert.ok(landingAstro.includes("https://www.google.com/search?udm=50&q="));
    assert.ok(landingAstro.includes("https://grok.com/?q="));

    const ogCardAstro = fs.readFileSync(
      path.join(root, "website", "src", "pages", "og-card.astro"),
      "utf8",
    );
    const llmsTxt = fs.readFileSync(path.join(root, "llms.txt"), "utf8");
    const llmsFullTxt = fs.readFileSync(path.join(root, "llms-full.txt"), "utf8");
    const publicLlmsTxt = fs.readFileSync(
      path.join(root, "website", "public", "llms.txt"),
      "utf8",
    );
    const publicLlmsFullTxt = fs.readFileSync(
      path.join(root, "website", "public", "llms-full.txt"),
      "utf8",
    );

    assert.ok(!ogCardAstro.includes("\u2014"), "website/src/pages/og-card.astro must not contain em-dashes (R-02)");
    assert.ok(!llmsTxt.includes("\u2014"), "llms.txt must not contain em-dashes (R-02)");
    assert.ok(!llmsFullTxt.includes("\u2014"), "llms-full.txt must not contain em-dashes (R-02)");
    assert.ok(!publicLlmsTxt.includes("\u2014"), "website/public/llms.txt must not contain em-dashes (R-02)");
    assert.ok(!publicLlmsFullTxt.includes("\u2014"), "website/public/llms-full.txt must not contain em-dashes (R-02)");
    assert.equal(llmsTxt, publicLlmsTxt, "llms.txt and website/public/llms.txt must stay identical");
    assert.equal(llmsFullTxt, publicLlmsFullTxt, "llms-full.txt and website/public/llms-full.txt must stay identical");
    assert.ok(llmsFullTxt.includes("@tntgrowth/liftoff"), "llms-full.txt must reference @tntgrowth/liftoff");
    assert.ok(llmsFullTxt.includes("liftoff computer-use"), "llms-full.txt must document liftoff computer-use");
    assert.ok(llmsFullTxt.includes("liftoff swarm"), "llms-full.txt must document liftoff swarm");
    assert.ok(llmsTxt.includes("/liftoff/blueprints-and-day2-ops/"), "llms.txt must link to blueprints-and-day2-ops guide");
    assert.ok(llmsTxt.includes("paid-media-command-desk.liftoff.json"), "llms.txt must index hosted .liftoff.json blueprints");
    assert.ok(
      llmsTxt.includes("https://tntengineering.github.io/liftoff/docs-ai-index.json"),
      "llms.txt must advertise Machine-Readable Docs Index JSON",
    );
    assert.ok(
      llmsTxt.includes("https://tntengineering.github.io/liftoff/md/<slug>.md") &&
        llmsTxt.includes("https://tntengineering.github.io/liftoff/md/security.md"),
      "llms.txt must advertise Per-Page Clean Markdown Mirrors",
    );
    assert.ok(
      llmsFullTxt.includes("https://tntengineering.github.io/liftoff/docs-ai-index.json") &&
        llmsFullTxt.includes("https://tntengineering.github.io/liftoff/md/security.md"),
      "llms-full.txt must advertise Machine-Readable Docs Index JSON and Clean Markdown Mirrors",
    );
    assert.ok(llmsFullTxt.includes("liftoff blueprint"), "llms-full.txt must document liftoff blueprint");
    assert.ok(llmsFullTxt.includes("liftoff migrate-host"), "llms-full.txt must document liftoff migrate-host");
    assert.ok(llmsFullTxt.includes("liftoff replay"), "llms-full.txt must document liftoff replay");
    assert.ok(llmsFullTxt.includes("liftoff roi"), "llms-full.txt must document liftoff roi");
    assert.ok(llmsFullTxt.includes("liftoff skills"), "llms-full.txt must document liftoff skills");

    assert.ok(landingAstro.includes('id="page-ambient-bg"'), "Landing page must keep #page-ambient-bg outer website parallax background");
    assert.ok(landingAstro.includes('id="top-glyph-stage"'), "Landing page must render Airbyte-inspired top-of-page glyph wave stage");
    assert.ok(landingAstro.includes('id="top-glyph-canvas"'), "Landing page must render #top-glyph-canvas fading downward");
    assert.ok(!landingAstro.includes('id="hero-ambient-stage"'), "Cluttered hero-internal SVG overlay must be removed");
    assert.ok(landingAstro.includes("right: calc(50% + 620px);"), "Left website background wing must be mathematically clamped outside 1240px frame");
    assert.ok(landingAstro.includes("left: calc(50% + 620px);"), "Right website background wing must be mathematically clamped outside 1240px frame");
    assert.ok(landingAstro.includes('id="hero-browser-window"'), "Hero right pane must render #hero-browser-window");
    assert.ok(landingAstro.includes('id="hb-tab-launch"'), "Hero browser window must render #hb-tab-launch");
    assert.ok(landingAstro.includes('id="hb-tab-live"'), "Hero browser window must render #hb-tab-live");
    assert.ok(landingAstro.includes('id="iso-scroll-runway"'), "Keep the existing architecture anchor.");
    assert.ok(!landingAstro.includes("min-height: 182vh"), "Architecture should size to its content.");
    assert.ok(landingAstro.includes('<ol class="run-timeline"'));
    assert.deepEqual(Array.from(runGraphic.matchAll(/data-screen="([a-z-]+)"/g), match => match[1]), examples);
    assert.match(landingAstro, /read-only until you allow the agent to edit files/);
    assert.match(walkthroughs, /decide whether to commit it/);
    assert.ok(landingAstro.includes('id="run-setup"'));
    assert.ok(!landingAstro.includes('class="iso-seg-btn"'));
    assert.ok(
      landingAstro.includes('<h2 id="recipes-heading">Pick a task to try</h2>'),
      "The task picker should describe its action",
    );
    assert.ok(landingAstro.includes("What happens after setup?"));
    assert.ok(walkthroughs.includes("saved copy") && walkthroughs.includes("Scheduled checks"));
    assert.doesNotMatch(walkthroughs, /\$39|\$49|12 clinics|35 people|Friday’s renewal/);
    assert.ok(!landingAstro.includes("A dedicated virtual machine runs one job at a time"));
    assert.ok(landingAstro.includes("run several agents on one host"));
    assert.ok(landingAstro.includes("keep the data directory or configure storage sync"));
    assert.ok(landingAstro.includes("local SQLite database"), "Explain how LiftOff remembers earlier results.");
    assert.ok(
      !/scroll or select|boundary plane/i.test(landingAstro),
      "Band 2 must not contain redundant instructional labels or 'boundary plane' jargon",
    );
    assert.ok(landingAstro.includes('id="footer-wordmark"'), "Footer must render #footer-wordmark outlined LiftOff wordmark");
    assert.ok(
      !/body::before\b/i.test(landingAstro),
      "Landing page must not use body::before CSS background gradients or patterns",
    );
    assert.ok(!landingAstro.includes('id="motion-toggle"'), "Landing page must not add #motion-toggle");

    // Verify all .pbg-* autonomous website background animations are gated inside prefers-reduced-motion: no-preference
    // + html:not([data-motion="paused"]), run once (non-infinite), and settle in < 5000ms (R-39).
    const pbgAnimMatches = [
      ...landingAstro.matchAll(
        /([^{}\n]*\.pbg-[a-z0-9-]+)\s*\{\s*animation:\s*([^;]+);/gi,
      ),
    ].filter((m) => !/^\s*none\b/i.test(m[2]!));
    assert.ok(pbgAnimMatches.length >= 3, "Expected .pbg-* website background ignition animation rules");
    for (const m of pbgAnimMatches) {
      const selector = m[1]!.trim();
      const animSpec = m[2]!.trim();
      assert.ok(
        selector.includes('html:not([data-motion="paused"])'),
        `Selector "${selector}" must guard against data-motion="paused"`,
      );
      assert.ok(
        !/\binfinite\b/i.test(animSpec),
        `Website background animation "${animSpec}" on "${selector}" must not loop infinitely`,
      );
      const timeTokensMs = [...animSpec.matchAll(/(\d+(?:\.\d+)?)(ms|s)\b/gi)].map((tm) =>
        tm[2]!.toLowerCase() === "s" ? Number(tm[1]) * 1000 : Number(tm[1]),
      );
      const durationMs = timeTokensMs[0] ?? 0;
      const delayMs = timeTokensMs[1] ?? 0;
      assert.ok(
        durationMs > 0 && durationMs + delayMs < 5000,
        `Website background animation "${animSpec}" must settle in < 5000ms (got ${durationMs + delayMs}ms)`,
      );
    }
    assert.match(
      landingAstro,
      /html\[data-motion="paused"\][\s\S]*?\.pbg-pulse[\s\S]*?animation:\s*none\s*!important/,
    );
    assert.ok(
      landingAstro.includes('<h2 id="security-heading">Defense layers built to clear engineering security review</h2>'),
      "#security-heading must say 'Defense layers built to clear engineering security review' without hardcoded Twelve",
    );
    assert.ok(
      landingAstro.includes('class="wt-cu-grid"'),
      "#surf-split-computer must render live simulated headless browser + click-guard approval grid (.wt-cu-grid)",
    );
    assert.ok(
      landingAstro.includes("ledger-iso-hover-lift") &&
        /\.ledger-cell:hover\s+\.ledger-icon\s+\.iso-ic-lift[\s\S]{0,220}infinite/.test(landingAstro),
      "Integration icons in #connector-grid must animate continuously (infinite) while hovered",
    );
    assert.ok(
      !landingAstro.includes('class:list={["hw-word", accent && "hw-word-accent"]}'),
      "Hero h1 must keep red strictly off headline words so primary and launch buttons stand out",
    );

    // R2: De-jargoned hero tagline, meta descriptions, OG card, and 38-entry #connector-grid
    const heroSummaryMatch = landingAstro.match(/<p\s+class="hero-summary">([\s\S]*?)<\/p>/);
    assert.ok(heroSummaryMatch, "Landing page must render .hero-summary");
    const heroSummaryText = heroSummaryMatch[1]!.replace(/\s+/g, " ").trim();
    assert.ok(
      heroSummaryText.includes("what needs attention") && !heroSummaryText.includes("$0"),
      ".hero-summary must describe the result without promising free infrastructure",
    );
    assert.ok(
      landingAstro.includes('class="chisel-marker-svg"'),
      "Hero preview callout must use the chisel-marker SVG highlight",
    );
    assert.ok(
      ["inbox", "every morning", "website"].every((term) => heroSummaryText.includes(term)),
      ".hero-summary should explain recurring tasks with familiar examples",
    );
    assert.ok(
      !/caveman|cosmos\s*db|qdrant/i.test(heroSummaryText),
      ".hero-summary must not contain 'Caveman', 'Cosmos DB', or 'Qdrant' jargon",
    );

    const metaDescMatch = landingAstro.match(/<meta\s+name="description"\s+content="([^"]+)"\s*\/>/);
    assert.ok(metaDescMatch, "Landing page must include <meta name=\"description\">");
    assert.ok(metaDescMatch[1]!.includes("local example"));
    assert.ok(metaDescMatch[1]!.includes("your own infrastructure"));
    assert.ok(!/caveman/i.test(metaDescMatch[1]!));

    assert.ok(ogCardAstro.includes("Pluggable database memory"));
    assert.ok(!/caveman/i.test(ogCardAstro));

    const connectorsArrayMatch = landingAstro.match(/const connectors(?:\s*:[^=]+)?\s*=\s*\[([\s\S]*?)\n\];/);
    assert.ok(connectorsArrayMatch, "Landing page must define connectors array for #connector-grid");
    const connectorsBlock = connectorsArrayMatch[1]!;
    const connectorCount = (connectorsBlock.match(/\bcategory:\s*"/g) ?? []).length;
    assert.equal(connectorCount, 50, "Expected 50 connectors (2 two-col featured + 48 single-col = 13 flush 4-col rows)");
    assert.ok(connectorsBlock.includes('name: "Synter Ad-Ops MCP"'));
    assert.ok(connectorsBlock.includes('name: "LinkedIn & Microsoft Ads"'));
    assert.ok(connectorsBlock.includes('name: "TikTok & Reddit Ads"'));
    assert.ok(connectorsBlock.includes('name: "Stripe & Billing MCP"'));
    assert.ok(connectorsBlock.includes('name: "Langfuse"'));
    assert.ok(connectorsBlock.includes('name: "Arize Phoenix"'));
    assert.ok(connectorsBlock.includes('name: "OpenTelemetry OTLP"'));
    assert.ok(connectorsBlock.includes('name: "Golden Eval & Slimmer"'));
    assert.ok(connectorsBlock.includes('name: "Built-in Token-Saver"'));
    assert.ok(!connectorsBlock.includes("Caveman Token-Saver"));
    assert.ok(connectorsBlock.includes('name: "Google BigQuery"'));
    assert.ok(connectorsBlock.includes('name: "Databricks"'));
    assert.ok(connectorsBlock.includes('name: "ClickHouse"'));
    assert.ok(connectorsBlock.includes('name: "dbt Cloud & Core"'));
    assert.ok(connectorsBlock.includes('name: "PostHog"'));
    assert.ok(connectorsBlock.includes('name: "Snowflake"'));
    assert.ok(connectorsBlock.includes('name: "ClickUp"'));
    assert.ok(connectorsBlock.includes('name: "GitHub Copilot & Antigravity"'));
    assert.ok(connectorsBlock.includes('name: "Computer-Use Portals"'));
    assert.ok(connectorsBlock.includes('name: "Map-Reduce Swarm"'));
    assert.ok(connectorsBlock.includes('name: "OpenBot Workspace Bridge"'));
    assert.ok(connectorsBlock.includes('name: "GLM & Kimi Coding Plans"'));
    assert.ok(connectorsBlock.includes('name: "Nous Hermes & Amazon Ergo"'));
    assert.ok(connectorsBlock.includes('name: "OpenClaw Safe Importer"'));
    assert.ok(connectorsBlock.includes('brandLogo: "googlebigquery"'));
    assert.ok(connectorsBlock.includes('brandLogo: "snowflake"'));
    assert.ok(connectorsBlock.includes('brandLogo: "clickup"'));
    assert.ok(connectorsBlock.includes('brandLogo: "postgresql"'));
    assert.ok(connectorsBlock.includes('brandLogo: "cloudflare"'));
    assert.ok(connectorsBlock.includes('brandLogo: "zai"'));
    assert.ok(connectorsBlock.includes('brandLogo: "nous"'));
    assert.ok(connectorsBlock.includes('brandLogo: "copilotkit"'));
    assert.ok(connectorsBlock.includes('brandLogo: "openclaw"'));
    assert.ok(landingAstro.includes("--lattice-on-primary:"));
    assert.ok(landingAstro.includes("--lattice-btn-surface:"));
    assert.ok(landingAstro.includes("--lattice-card-tint:"));
    assert.ok(landingAstro.includes("twinkle-hover-canvas"), "Interactive buttons and cards must mount live twinkling micro-pixel canvas");
    assert.ok(landingAstro.includes("clearFullPixelCanvas"), "Hero glitch burst canvas must clear full device-pixel backing buffer");
    assert.ok(landingAstro.includes('id="beta-release-tag"'), "Landing page topbar must display Public Beta v0.9-beta pill");

    const pkgJson = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
    assert.match(pkgJson.version, /^0\.9\.\d+-beta\.\d+$/, "package.json must declare unified Public Beta version 0.9.x-beta.x");
    const securityMd = fs.readFileSync(path.join(root, "SECURITY.md"), "utf8");
    const changelogMd = fs.readFileSync(path.join(root, "CHANGELOG.md"), "utf8");
    assert.ok(!securityMd.includes("\u2014") && !securityMd.includes("\u2013"), "SECURITY.md must not contain em/en-dashes");
    assert.ok(!changelogMd.includes("\u2014") && !changelogMd.includes("\u2013"), "CHANGELOG.md must not contain em/en-dashes");
    assert.ok(securityMd.includes("0.9.x-beta"), "SECURITY.md must document Public Beta support policy");
    assert.ok(changelogMd.includes("[0.9.0-beta.1]"), "CHANGELOG.md must document 0.9.0-beta.1 Public Beta");
    for (const docEntry of fs.readdirSync(path.join(root, "docs"))) {
      if (!docEntry.endsWith(".md")) continue;
      const docBody = fs.readFileSync(path.join(root, "docs", docEntry), "utf8");
      assert.ok(!docBody.includes("\u2014"), `docs/${docEntry} must not contain em-dashes`);
    }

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
