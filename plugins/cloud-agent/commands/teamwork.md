---
description: Coordinate Claude, Gemini, OpenAI Codex, and open-weight models together on one task from any CLI session
argument-hint: "<task and optional model roles, e.g. Have Claude plan, Gemini research, and Codex implement>"
---

Run a cross-CLI multi-agent team (`Orchestrator -> Specialists -> QA Reviewer`) across Claude, Gemini, Codex, or Ollama:

1. Call the `liftoff_teamwork` MCP tool (or run `npx --yes @tntgrowth/liftoff teamwork "$ARGUMENTS"`).
2. Pass `saveToProject: true` (`--save`) if the user wants this cross-CLI team saved to `agent/team.json` for scheduled cloud runs.
3. Report the role assignments and verified output cleanly.
