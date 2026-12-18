import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { loadConfig } from "../src/config.ts";
import { startUiServer } from "../src/server/serve.ts";

describe("antislop-ai compliance, TNT Growth DESIGN.md, Setup Studio, and GitHub Pages site", () => {
  it("enforces R-02 (no em-dashes), R-24 (valid anchors), and R-40 (sized images) across README, SVGs, and GitHub Pages", () => {
    const root = process.cwd();
    const designMd = fs.readFileSync(path.join(root, "DESIGN.md"), "utf8");
    const readme = fs.readFileSync(path.join(root, "README.md"), "utf8");
    const siteHtml = fs.readFileSync(path.join(root, "site", "index.html"), "utf8");
    const pagesWorkflow = fs.readFileSync(
      path.join(root, ".github", "workflows", "pages.yml"),
      "utf8",
    );

    assert.ok(designMd.includes("#ec5327"));
    assert.ok(pagesWorkflow.includes("actions/deploy-pages@v4"));

    // R-02 Hard Gate: zero em-dashes in user-facing copy, README, DESIGN.md, and SVG assets
    assert.ok(!designMd.includes("\u2014"), "DESIGN.md must not contain em-dashes (R-02)");
    assert.ok(!readme.includes("\u2014"), "README.md must not contain em-dashes (R-02)");
    assert.ok(!siteHtml.includes("\u2014"), "site/index.html must not contain em-dashes (R-02)");

    const svgFiles = fs
      .readdirSync(path.join(root, "docs", "assets"))
      .filter((f) => f.endsWith(".svg"));
    assert.equal(svgFiles.length, 6);
    for (const svgFile of svgFiles) {
      const svgContent = fs.readFileSync(path.join(root, "docs", "assets", svgFile), "utf8");
      assert.ok(!svgContent.includes("\u2014"), `${svgFile} must not contain em-dashes (R-02)`);
    }

    // R-24 Hard Gate: every internal #anchor link in site/index.html resolves to an existing id
    const definedIds = new Set(
      [...siteHtml.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]!),
    );
    const anchorLinks = [...siteHtml.matchAll(/href="#([^"]+)"/g)].map((m) => m[1]!);
    assert.ok(anchorLinks.length >= 12);
    for (const anchor of anchorLinks) {
      assert.ok(definedIds.has(anchor), `Missing id="${anchor}" in site/index.html (R-24)`);
    }

    // R-40 Hard Gate: every <img> in site/index.html has width, height, and resolves to docs/assets/
    const imgTags = [...siteHtml.matchAll(/<img\s+[^>]+>/g)].map((m) => m[0]);
    assert.equal(imgTags.length, 6);
    for (const tag of imgTags) {
      assert.match(tag, /\bwidth="\d+"/);
      assert.match(tag, /\bheight="\d+"/);
      const srcMatch = tag.match(/\bsrc="\.\/assets\/([^"]+)"/);
      assert.ok(srcMatch, `Expected ./assets/... src on ${tag}`);
      assert.ok(
        fs.existsSync(path.join(root, "docs", "assets", srcMatch[1]!)),
        `Missing asset docs/assets/${srcMatch[1]}`,
      );
    }
  });

  it("renders rebuilt /setup Studio with TNT Growth tokens, Light/Dark toggle, landmarks, and zero em-dashes", async () => {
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
        assert.ok(html.includes('id="theme-toggle"'), "/setup must ship a working theme toggle (R-21)");
        assert.ok(html.includes('<main id="main-content"'), "/setup must include <main> landmark (R-39)");
        assert.ok(html.includes('for="source-dir-input"'), "/setup fields must have explicit <label for> (R-39)");
        assert.ok(html.includes('for="artifact-url-input"'));
        assert.ok(html.includes('for="connector-kind-select"'));
      } finally {
        await ui.close();
      }
    } finally {
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  });
});
