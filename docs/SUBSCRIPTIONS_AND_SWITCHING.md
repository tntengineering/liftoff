# Subscriptions vs. API Billing & Easy Account Switching

One of the biggest worries when moving a local agent to the cloud is: *"Will this accidentally rack up a huge pay-per-token OpenAI, Anthropic, or Google Cloud Vertex AI bill?"*

Here is how this starter **guarantees flat-rate subscription usage** and lets you **switch accounts or providers in 30 seconds**.

---

## 1. How It Uses Your Subscription (and Blocks Per-Token API Billing)

1. **Browser OAuth Instead of API Keys:**
   Just like when you run `claude`, `codex`, or `gemini` on your own laptop, the cloud runner uses your **browser sign-in session** from your existing flat-rate plan:
   - **Claude (`AGENT_CLI=claude`):** Claude Pro, Max, Team, or Enterprise
   - **ChatGPT Codex (`AGENT_CLI=codex`):** ChatGPT Plus, Pro, Business/Team, or Enterprise
   - **Google Gemini (`AGENT_CLI=gemini`):** Google One AI Pro/Ultra, Google Workspace with Gemini, or free daily Gemini CLI quota
2. **Automatic Per-Token API & Vertex Stripping (`buildSubscriptionSafeEnv`):**
   Before spawning `claude`, `codex`, or `gemini`, [`src/cli-runner/executor.ts`](../src/cli-runner/executor.ts) **actively deletes**:
   - `ANTHROPIC_API_KEY`
   - `OPENAI_API_KEY`
   - `GEMINI_API_KEY`
   - `GOOGLE_API_KEY`
   - `GOOGLE_GENAI_USE_VERTEXAI`
   Even if your laptop shell has an API key sitting in `.zshrc`—or even though your cloud runner runs on a Google Cloud VM—it **cannot** silently fall back to pay-per-token API or Vertex AI billing unless you explicitly set `ALLOW_API_KEY_BILLING=true`.
3. **Encrypted in Secret Manager, Loaded Only in RAM (`tmpfs`):**
   For Claude and Google Gemini, [`deploy/connect-subscription.sh`](../deploy/connect-subscription.sh) runs the sign-in flow in your **normal laptop browser** and uploads the OAuth token to Google Secret Manager. During each scheduled cloud run, the VM loads the credential into RAM (`/run/<agent>` `tmpfs`, mode `0600`) and **wipes it from memory the instant the run finishes**.

---

## 2. Supported Subscription & Open-Source Model Engines at a Glance

| Provider (`AGENT_CLI`) | Compatible Plans / Engines | How Cloud Sign-In or Endpoint Setup Works |
|---|---|---|
| **`claude`** | Claude Pro, Max, Team, Enterprise | Opens your laptop browser (`claude setup-token`) -> stores encrypted token in Secret Manager (`<slug>-claude-oauth-token`). |
| **`codex`** | ChatGPT Plus, Pro, Team, Enterprise | Prints a 1-click verification link + 8-letter code (`codex login --device-auth`) -> open in whichever browser profile holds your ChatGPT plan. |
| **`gemini`** | Google One AI Pro/Ultra, Google Workspace Gemini, or Gemini CLI free tier | Reuses your laptop login in 1 click OR opens Google's **"Choose an account"** screen in an isolated temp profile (without touching your laptop's `~/.gemini`!) -> stores encrypted credentials in Secret Manager (`<slug>-gemini-oauth-creds`). |
| **`ollama`** | Open-source models (`Llama 3.3`, `Qwen 3`, `DeepSeek-R1`, `Gemma 3`, `Mistral`, `Phi-4`) | **$0/token local or private VM inference** via `OLLAMA_HOST` (`http://127.0.0.1:11434` by default) — zero cloud vendor account needed. |
| **`openai-compat`** | `vLLM`, `LM Studio`, `llama.cpp`, `LocalAI`, `OpenRouter`, or custom enterprise gateways | Point `OPENAI_COMPAT_BASE_URL` (and optional `OPENAI_COMPAT_API_KEY`) to any self-hosted or OpenAI-compatible `/v1` server. |
| **`opencode`** | OpenCode CLI (`75+` local & open-weight model providers) | Runs `opencode run` directly inside your workspace with `AGENT_MODEL`. |

---

## 3. Switching Accounts or Switching AI Providers Anytime

Common real-world scenarios:
- You tested on your **personal** Claude / ChatGPT / Gmail account and now want the cloud agent to run on your **company Team / Workspace** account.
- One seat reached its weekly usage cap and you want to switch to another team seat.
- You want to switch an existing cloud agent from **Claude -> Google Gemini** or **Codex -> Claude**.

### Option A: Ask in Plain English (Inside Claude, Codex, or Gemini CLI)
Just type:
```text
/switch-account
```
or say:
> *"Switch my cloud agent to our work Google Gemini account."*

### Option B: Run the 1-Line Helper Directly
```bash
# Switch to a different account on your current provider:
npm run agent:cloud -- switch-account

# Or switch to a specific provider (claude | codex | gemini) AND sign in:
npm run agent:cloud -- switch-account gemini
npm run agent:cloud -- switch-account claude
npm run agent:cloud -- switch-account codex
```

What happens automatically:
1. Opens your normal web browser so you can pick the new account (for Gemini, it uses an isolated temporary directory so your personal laptop `~/.gemini` login is never overwritten; for Codex, it cleanly logs out the old VM session first).
2. Saves the new credential version in Google Secret Manager (and updates `AGENT_CLI` on the cloud VM immediately if you changed providers).
3. Your very next scheduled or `/run-now` execution uses the new subscription!

---

## 4. Multi-Account Bounce-Back Chains, Usage Alerts & Mid-Task Continuation

What happens if an agent is working non-stop on a multi-step task and an account hits a 5-hour/weekly usage cap or runs out of credits mid-flight?

### In Claude, Codex, or Gemini (Plain English) — or Your Web Browser (`/agents`)
You never need to edit `.env` files or memorize flags:
- **In Chat (`/switch-account` or `liftoff_manage_accounts` MCP):**
  - *"When my ChatGPT account runs out of usage, switch to my second seat, then my third seat, then Claude automatically, and send me a Slack alert."*
  - *"Have my agent pause, save its progress, and alert me before switching accounts."*
  - *"Switch to my next backup account and finish what it was working on."*
- **In Your Browser (`/agents` or `/setup`):**
  - Pick **Automatic Cascade** or **Pause & Advise Me Before Switching**, enter your backup chain, or click **Switch to Next Account & Resume Unfinished Work** on the paused usage banner.

### How It Works Under the Hood

1. **Vendor-Neutral Continuation Checkpoints (`agent/workspace/.memory/CONTINUATION.md` + `agent.db`):**
   Native CLI session IDs (`claude --resume` / `codex resume`) are locked to a single account and a single vendor. LiftOff instead stores state outside the CLI's chat thread:
   - Completed item evaluations stay in SQLite's provider-agnostic `step_cache` (`0` re-work on resume).
   - Partial CLI stdout emitted before the usage error + modified `agent/workspace/` files are rescued into a portable **`ContinuationCheckpoint`** (`status/continuation.json` + `.memory/CONTINUATION.md`).
2. **Chain 2, 3, or 4+ Accounts Across the Same Model or Multiple Models (`AGENT_FALLBACK_CLIS`):**
   Each `cli:profile` entry gets its own isolated credential directory (`~/.liftoff/accounts/<cli>/<profile>` via `CODEX_HOME`, `CLAUDE_CONFIG_DIR`, or `GEMINI_CLI_HOME`), so you can chain multiple seats on the same model followed by cross-model or open-source fallbacks:
   ```bash
   liftoff accounts add codex:seat2
   liftoff accounts add codex:seat3
   liftoff accounts chain "codex:seat2,codex:seat3,claude:team,ollama" --policy automatic
   ```
3. **Usage-Exhausted Alerts & Selectable Policy (`AGENT_QUOTA_POLICY="automatic" | "pause"`):**
   - **`automatic` (Default):** Cascades through `Account 1 -> Account 2 -> Account 3 -> Account 4` automatically inside the same run, finishes the task from the checkpoint, and posts a usage failover alert to Slack, Microsoft Teams, or `WATCHDOG_ALERT_WEBHOOK_URL` showing every hop (`codex:seat1 -> codex:seat2 -> claude:team`).
   - **`pause` (Pause & Advise):** Saves the `ContinuationCheckpoint`, sets `AGENT_PAUSED="true"`, and dispatches an actionable usage-exhausted alert telling you which account hit its cap and which backup is next in line. Click **Switch to Next Account & Resume Unfinished Work** in `/agents` or run:
     ```bash
     # Promotes the next backup in AGENT_FALLBACK_CLIS, moves the exhausted seat to the back of the ring, and resumes:
     liftoff switch-account --next --resume

     # Or switch to any explicit account/model and resume the checkpoint:
     liftoff switch-account codex:seat2 --resume
     liftoff switch-account claude --resume
     ```
