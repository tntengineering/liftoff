---
name: teamwork
description: Cross-CLI multi-agent teamwork orchestrator for Gemini, Claude Code, OpenAI Codex, and Ollama. Activate whenever the user says "/teamwork", "use teamwork", or asks multiple AI models (e.g. Gemini + Claude + Codex) to collaborate on a task or cloud workflow.
---

# Cross-CLI Teamwork (`liftoff teamwork`)

Lets any AI session (Gemini CLI, Claude Code, Codex, or Antigravity) dispatch a 3-stage `Orchestrator -> Specialists -> QA Reviewer` pipeline across multiple subscription CLIs (`claude`, `gemini`, `codex`, `ollama`) sharing one persistent SQLite state database.

## How to Run

1. **Via MCP (preferred inside chat):** Call `liftoff_teamwork` with `prompt` (for example, `"Have Claude plan the campaign audit, Gemini research the landing pages, and Codex check the tracking scripts"`).
2. **Via CLI:**
   - Node: `npx --yes @tntgrowth/liftoff teamwork "<prompt>" [--orchestrator claude] [--researcher gemini] [--implementer codex] [--reviewer claude] [--save]`
   - Python: `uvx --from git+https://github.com/tntengineering/liftoff liftoff teamwork "<prompt>"`
   - Go / Rust: `liftoff teamwork "<prompt>"`
3. Add `--save` (`saveToProject: true`) when the user wants this cross-model team persisted to `agent/team.json` (`AGENT_MODE=team`) for unattended 24/7 runs.
