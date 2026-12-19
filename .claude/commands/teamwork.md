---
description: Coordinate Claude, Gemini, OpenAI Codex, and open-weight models together on one task from any CLI session
argument-hint: "<task and optional model roles, e.g. Have Claude plan, Gemini research, and Codex implement>"
---

Run a cross-CLI multi-agent team (`Orchestrator -> Specialists -> QA Reviewer`) across Claude, Gemini, Codex, or Ollama so you can trigger cross-model teamwork whether you are inside Gemini, Claude, or Codex:

1. Call the `liftoff_teamwork` MCP tool (or run `npx --yes @tntgrowth/liftoff teamwork "$ARGUMENTS"`) with the user's prompt.
2. If the user wants this cross-model team to run on a 24/7 schedule in the cloud, pass `saveToProject: true` (`--save`) so `agent/team.json` and `AGENT_MODE=team` are saved automatically.
3. Summarize each model's role (`orchestrator`, `researcher`, `implementer`, `reviewer`) and present the QA-verified output concisely.
