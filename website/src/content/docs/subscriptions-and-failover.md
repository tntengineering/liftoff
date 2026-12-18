---
title: Subscriptions & multi-account failover
description: Guarantee $0 per-token API billing, chain 2 to 4+ backup accounts across models, and resume interrupted runs without losing context.
---

<div class="liftoff-themed-diagram">
  <img class="diagram-light" src="/liftoff/assets/fleet-and-failover-preview.svg" alt="LiftOff /agents failover and fleet cost console" width="1200" height="540" />
  <img class="diagram-dark" src="/liftoff/assets/fleet-and-failover-preview-dark.svg" alt="LiftOff /agents failover and fleet cost console" width="1200" height="540" />
</div>

LiftOff runs headless **Claude**, **ChatGPT Codex**, and **Google Gemini** sessions using your flat-rate browser sign-in (or self-hosted open-weight models), blocks per-token API fallback by default, and preserves in-flight progress across account or model switches.

## How subscription-only billing is enforced

1. **API & Vertex key stripping (`buildSubscriptionSafeEnv`):** Before spawning `claude`, `codex`, or `gemini`, `src/cli-runner/executor.ts` strips `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, `GOOGLE_API_KEY`, and `GOOGLE_GENAI_USE_VERTEXAI` unless `ALLOW_API_KEY_BILLING=true`.
2. **RAM-only credentials (`tmpfs`):** `deploy/connect-subscription.sh` completes OAuth in your browser and stores encrypted tokens in cloud Secret Manager. During runs, credentials mount at `/run/<slug>` (`tmpfs`, mode `0600`) and wipe on exit.

## Supported model engines

| `AGENT_CLI` | Plans or runtimes | Cloud sign-in or endpoint |
|---|---|---|
| `claude` | Claude Pro, Max, Team, Enterprise | `claude setup-token` -> `<slug>-claude-oauth-token` in Secret Manager |
| `codex` | ChatGPT Plus, Pro, Team, Enterprise | `codex login --device-auth` 8-character verification code |
| `gemini` | Google Workspace Gemini, AI Pro/Ultra | Isolated temp-profile browser login -> `<slug>-gemini-oauth-creds` |
| `ollama` | Llama 3.3, Qwen 3, DeepSeek-R1, Gemma 3, Mistral | Local or private VM via `OLLAMA_HOST` (`http://127.0.0.1:11434`) |
| `openai-compat` | vLLM, LM Studio, llama.cpp, LocalAI | Any OpenAI-compatible `/v1` server (`OPENAI_COMPAT_BASE_URL`) |
| `opencode` | OpenCode CLI (`75+` model providers) | `opencode run` inside `agent/workspace/` |

## Multi-account bounce-back chains (`2` to `4+` accounts)

When an unattended run hits a 5-hour or weekly usage limit (`429`, `usage_limit_reached`, `quota exceeded`, `insufficient_quota`), native CLI session IDs cannot cross accounts or vendors. LiftOff stores continuation state outside the CLI thread:

- Completed item evaluations stay in SQLite's vendor-neutral `step_cache` (`0` duplicate evaluations on resume).
- Partial CLI output emitted across every attempted hop plus modified `agent/workspace/` files are saved into `status/continuation.json` and `agent/workspace/.memory/CONTINUATION.md`.
- Each `cli:profile` entry receives its own isolated home directory (`~/.liftoff/accounts/<cli>/<profile>` via `CODEX_HOME`, `CLAUDE_CONFIG_DIR`, or `GEMINI_CLI_HOME`).

### Configure in plain English (Claude Desktop, Codex, Claude Code)

Ask directly in chat (`liftoff_manage_accounts` MCP tool or `/switch-account`):

- *"When my ChatGPT account runs out of usage, switch to my second seat, then my third seat, then Claude automatically, and send me a Slack alert."*
- *"Have my agent pause, save its progress, and alert me before switching accounts."*
- *"Switch to my next backup account and resume what it was working on."*

### CLI equivalents

```bash
# Register additional seats on the same model or across models:
liftoff accounts add codex:seat2
liftoff accounts add codex:seat3

# Chain 2, 3, or 4+ accounts in order with automatic cascade:
liftoff accounts chain "codex:seat2,codex:seat3,claude:team,ollama" --policy automatic

# Or require human confirmation before switching (saves checkpoint, pauses, alerts Slack/Teams):
liftoff accounts policy pause

# Promote the next backup seat in the ring and resume the saved checkpoint:
liftoff switch-account --next --resume
```

## Automatic cascade vs. Pause & advise

| Policy (`AGENT_QUOTA_POLICY`) | Behavior when an account hits a usage cap |
|---|---|
| `automatic` (default) | Cascades `Account 1 -> Account 2 -> Account 3 -> Account 4` inside the same run, resumes from `CONTINUATION.md` + `step_cache`, and sends a failover alert listing every hop. |
| `pause` | Writes `ContinuationCheckpoint`, sets `AGENT_PAUSED=true`, and sends an alert naming the exhausted seat and next backup. Resume in 1 click on `/agents` or via `liftoff switch-account --next --resume`. |
