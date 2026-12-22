import { defineConfig } from "astro/config";
import starlight from "@astrojs/starlight";

export default defineConfig({
  site: "https://tntengineering.github.io",
  base: "/liftoff",
  integrations: [
    starlight({
      title: "LiftOff",
      favicon: "/favicon.svg",
      head: [
        {
          tag: "link",
          attrs: { rel: "llms-txt", href: "/liftoff/llms-full.txt" },
        },
        {
          tag: "link",
          attrs: { rel: "icon", type: "image/png", sizes: "32x32", href: "/liftoff/favicon-32x32.png" },
        },
        {
          tag: "link",
          attrs: { rel: "apple-touch-icon", sizes: "180x180", href: "/liftoff/apple-touch-icon.png" },
        },
        {
          tag: "meta",
          attrs: { property: "og:image", content: "https://tntengineering.github.io/liftoff/og-preview.png?v=2" },
        },
        {
          tag: "meta",
          attrs: { property: "og:image:secure_url", content: "https://tntengineering.github.io/liftoff/og-preview.png?v=2" },
        },
        {
          tag: "meta",
          attrs: { property: "og:image:type", content: "image/png" },
        },
        {
          tag: "meta",
          attrs: { property: "og:image:width", content: "1200" },
        },
        {
          tag: "meta",
          attrs: { property: "og:image:height", content: "630" },
        },
        {
          tag: "meta",
          attrs: { property: "og:image:alt", content: "LiftOff: Run your AI agents 24/7 on any cloud with zero API token bills" },
        },
        {
          tag: "meta",
          attrs: { name: "twitter:card", content: "summary_large_image" },
        },
        {
          tag: "meta",
          attrs: { name: "twitter:image", content: "https://tntengineering.github.io/liftoff/og-preview.png?v=2" },
        },
      ],
      description:
        "Open-source Node, Python, Go, and Rust runtime, SQLite memory, and MCP server for 24/7 cloud AI agents on flat-rate subscriptions or open-weight models.",
      social: [
        {
          icon: "github",
          label: "GitHub",
          href: "https://github.com/tntengineering/liftoff",
        },
      ],
      customCss: ["./src/styles/custom.css"],
      components: {
        ThemeProvider: "./src/components/ThemeProvider.astro",
        ThemeSelect: "./src/components/ThemeSelect.astro",
        SiteTitle: "./src/components/SiteTitle.astro",
        PageTitle: "./src/components/PageTitle.astro",
      },
      expressiveCode: {
        styleOverrides: {
          borderRadius: "2px",
          frames: {
            frameBoxShadowCssValue: "none",
            tabActiveTopBorderColor: "transparent",
          },
        },
      },
      sidebar: [
        {
          label: "Start here",
          items: [
            { label: "Overview", slug: "overview" },
            { label: "Quickstart & onboarding", slug: "getting-started" },
            { label: "Claude & Codex plugins", slug: "claude-and-codex-plugins" },
            { label: "Web AI (/mcp) & Team Brain", slug: "claude-web-and-team-brain" },
            { label: "Copilot, Antigravity, Devin & CLIs", slug: "coding-agents-and-ides" },
            { label: "Blueprints & daily controls", slug: "blueprints-and-day2-ops" },
            { label: "Zero-GitHub org rollout", slug: "zero-github-rollout" },
          ],
        },
        {
          label: "Core capabilities",
          items: [
            { label: "Subscriptions & failover", slug: "subscriptions-and-failover" },
            { label: "Team multiplayer & playbook", slug: "multiplayer" },
            { label: "Local AI MCP bridge", slug: "local-mcp" },
            { label: "Computer-use browser agents", slug: "computer-use" },
            { label: "Connectors, SQL & Artifacts", slug: "connectors-and-artifacts" },
            { label: "Multi-agent teams", slug: "multi-agent-teams" },
            { label: "Fleet, capacity & cost", slug: "fleet-and-cost" },
          ],
        },
        {
          label: "Operations & architecture",
          items: [
            { label: "Multi-cloud deploy & failsafe", slug: "deploy" },
            { label: "Security & secret isolation", slug: "security" },
            { label: "Migrating a local agent", slug: "migrating" },
            { label: "Google Cloud operations", slug: "gcp-operations" },
            { label: "Portable UI & multi-cloud", slug: "ui-deployment" },
            { label: "Runtimes & 12-store persistence", slug: "architecture" },
            { label: "Design system", slug: "design-system" },
          ],
        },
      ],
    }),
  ],
});
