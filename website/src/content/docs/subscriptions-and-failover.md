---
title: Subscriptions & multi-account failover
description: Guarantee $0 per-token API billing, chain 2 to 4+ backup accounts across models, and resume interrupted runs without losing context.
---

<div class="liftoff-themed-diagram">
  <img class="diagram-light" src="/liftoff/assets/fleet-and-failover-preview.svg" alt="LiftOff /agents failover and fleet cost console" width="1200" height="540" />
  <img class="diagram-dark" src="/liftoff/assets/fleet-and-failover-preview-dark.svg" alt="LiftOff /agents failover and fleet cost console" width="1200" height="540" />
</div>

Leaving an autonomous agent running overnight on metered API keys can generate hundreds of dollars in unexpected token bills, while running on a single flat-rate ChatGPT, Claude, or Gemini seat stalls your workflow the moment a 5-hour or weekly usage limit hits. LiftOff runs headless sessions using your flat-rate browser sign-in (or self-hosted open-weight models), blocks per-token API fallback by default, and preserves in-flight progress across account or model switches.

Use this page when connecting flat-rate AI subscriptions, configuring open-weight fallbacks, compressing output tokens to stretch seat limits, or chaining `2` to `4+` backup accounts so unattended runs never stall.

## How subscription-only billing is enforced

When an AI CLI sees both a browser OAuth login and a pay-per-token `ANTHROPIC_API_KEY` or `OPENAI_API_KEY` in the shell environment, several CLIs silently charge the metered API key. LiftOff prevents surprise token charges with two runtime controls (plus optional output compression via `liftoff token-saver`):

1. **API & Vertex key stripping (`buildSubscriptionSafeEnv`):** Before spawning `claude`, `codex`, or `gemini`, `src/cli-runner/executor.ts` strips `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, `GOOGLE_API_KEY`, `GOOGLE_GENAI_USE_VERTEXAI`, `XAI_API_KEY`, and `META_API_KEY` unless `ALLOW_API_KEY_BILLING=true`.
2. **RAM-only credentials (`tmpfs`):** `liftoff connect-subscription` (and `deploy/connect-subscription.sh`) completes OAuth in your browser and stores encrypted tokens in cloud Secret Manager or `liftoff vault`. During runs, credentials mount at `/run/<slug>` (`tmpfs`, mode `0600`) and wipe on exit.

**Plain-English Chat Prompt (Claude, Codex, Gemini, Antigravity, or Cursor):**

```text
Connect my flat-rate Claude subscription for cloud runs, turn on caveman token-saver mode so our weekly seat quota stretches 3x further, and run liftoff doctor to confirm $0 per-token API billing.
```

**CLI commands, flags, and sample output:**

```bash
# Sign in with your flat-rate browser subscription (macOS, Linux, or Windows):
liftoff connect-subscription --cli claude

# Stretch subscription usage limits 3-4x by compressing verbose prose (~65% fewer output tokens):
liftoff token-saver caveman

# Confirm API keys are stripped and OAuth credentials are ready:
liftoff doctor
```

```text
[ok] Zero per-token LLM API keys in environment (subscription-only billing)
[ok] Subscription CLI "claude" authenticated (Claude Max OAuth session active)
[ok] Token-saver mode set to "caveman" (~65% fewer output tokens).
```

## Supported model engines

Use commercial subscriptions when you want frontier reasoning with predictable monthly seat pricing, or pair them with self-hosted `ollama` / `openai-compat` endpoints when you want `$0` unlimited fallback capacity:

| `AGENT_CLI` | Plans or runtimes | Cloud sign-in or endpoint |
|---|---|---|
| `claude` | Claude Pro, Max, Team, Enterprise | `claude setup-token` -> `<slug>-claude-oauth-token` in Secret Manager |
| `codex` | ChatGPT Plus, Pro, Team, Enterprise | `codex login --device-auth` 8-character verification code |
| `gemini` | Google Workspace Gemini, AI Pro/Ultra | Isolated temp-profile browser login -> `<slug>-gemini-oauth-creds` |
| `ollama` | Llama 3.3, Qwen 3, DeepSeek-R1, Gemma 3, Mistral | Local or private VM via `OLLAMA_HOST` (`http://127.0.0.1:11434`) |
| `openai-compat` | vLLM, LM Studio, llama.cpp, LocalAI | Any OpenAI-compatible `/v1` server (`OPENAI_COMPAT_BASE_URL`) |
| `opencode` | OpenCode CLI (`75+` model providers) | `opencode run` inside `agent/workspace/` |

**Plain-English Chat Prompt:**

```text
Switch my primary agent harness to ChatGPT Codex and keep our local Ollama qwen3:0.6b model ready as the final zero-cost fallback.
```

**CLI commands:**

```bash
liftoff set-agent codex
liftoff connect-subscription --cli codex
```

## Multi-account bounce-back chains (`2` to `4+` accounts)

When an unattended run hits a 5-hour or weekly usage limit (`429`, `usage_limit_reached`, `quota exceeded`, `insufficient_quota`), native CLI session IDs cannot cross accounts or vendors. Without an external checkpoint, switching accounts forces the next model to start over from zero.

LiftOff stores continuation state outside the CLI thread so your team can chain multiple seats on the same vendor (`codex:seat1 -> codex:seat2 -> codex:seat3`) or bounce across vendors (`claude:team -> gemini:ops -> ollama`):

- Completed item evaluations stay in SQLite's vendor-neutral `step_cache` (`0` duplicate evaluations on resume).
- Partial CLI output emitted across every attempted hop plus modified `agent/workspace/` files are saved into `status/continuation.json` and `agent/workspace/.memory/CONTINUATION.md`.
- Each `cli:profile` entry receives its own isolated home directory (`~/.liftoff/accounts/<cli>/<profile>` via `CODEX_HOME`, `CLAUDE_CONFIG_DIR`, or `GEMINI_CLI_HOME`).

### Configure in plain English (Claude, Codex, Gemini, Antigravity, or Cursor)

Ask directly in chat (`liftoff_manage_accounts` MCP tool or `/switch-account`):

- *"When my ChatGPT account runs out of usage, switch to my second seat, then my third seat, then Claude automatically, and send me a Slack alert."*
- *"Have my agent pause, save its progress, and alert me before switching accounts."*
- *"Switch to my next backup account and resume what it was working on."*

### CLI commands, flags, and sample output

```bash
# List configured account profiles and active failover ring:
liftoff accounts list

# Register additional seats on the same model or across models:
liftoff accounts add codex:seat2
liftoff accounts add codex:seat3

# Chain 2, 3, or 4+ accounts in order with automatic cascade:
liftoff accounts chain "codex:seat2,codex:seat3,claude:team,ollama" --policy automatic

# Promote the next backup seat in the ring and resume the saved checkpoint:
liftoff switch-account --next --resume
```

```text
Active Failover Chain (policy=automatic):
  Primary:  codex:default
  Backups:  codex:seat2 -> codex:seat3 -> claude:team -> ollama
[OK] Rotated active seat to codex:seat2 and resumed checkpoint run-20261221-1830 (14/18 items cached in step_cache).
```

## Automatic cascade vs. Pause & advise

Choose `automatic` for time-sensitive SLA, incident, or speed-to-lead desks that must finish every run without waiting on a human. Choose `pause` when seats belong to different departments and you want a Slack or Microsoft Teams confirmation before rotating accounts:

| Policy (`AGENT_QUOTA_POLICY`) | Behavior when an account hits a usage cap |
|---|---|
| `automatic` (default) | Cascades `Account 1 -> Account 2 -> Account 3 -> Account 4` inside the same run, resumes from `CONTINUATION.md` + `step_cache`, and sends a failover alert listing every hop. |
| `pause` | Writes `ContinuationCheckpoint`, sets `AGENT_PAUSED=true`, and sends an alert naming the exhausted seat and next backup. Resume in 1 click on `/agents` or via `liftoff switch-account --next --resume`. |

**Plain-English Chat Prompt:**

```text
Set our quota exhaustion policy to pause so LiftOff saves a continuation checkpoint and alerts us in Slack before switching to our backup Claude Team seat.
```

**CLI commands:**

```bash
# Require human confirmation before switching (saves checkpoint, pauses, alerts Slack/Teams):
liftoff accounts policy pause

# Switch back to zero-touch automatic cascade at any time:
liftoff accounts policy automatic
```
