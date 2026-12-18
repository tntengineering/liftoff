import { defineConfig } from "astro/config";
import starlight from "@astrojs/starlight";

export default defineConfig({
  site: "https://tntengineering.github.io",
  base: "/liftoff",
  integrations: [
    starlight({
      title: "LiftOff",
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
            { label: "Zero-GitHub org rollout", slug: "zero-github-rollout" },
          ],
        },
        {
          label: "Core capabilities",
          items: [
            { label: "Subscriptions & failover", slug: "subscriptions-and-failover" },
            { label: "Team multiplayer & playbook", slug: "multiplayer" },
            { label: "Local AI MCP bridge", slug: "local-mcp" },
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
            { label: "SQLite runtime architecture", slug: "architecture" },
            { label: "Design system", slug: "design-system" },
          ],
        },
      ],
    }),
  ],
});
