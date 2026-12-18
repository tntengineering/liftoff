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

## 4. Retaining Context & Continuing Mid-Task When an Account Runs Out of Usage

What happens if an agent is working non-stop on a multi-step task and your account hits a 5-hour/weekly usage cap or runs out of credits mid-flight?

1. **Vendor-Neutral Continuation Checkpoints (`agent/workspace/.memory/CONTINUATION.md` + `agent.db`):**
   Native CLI session IDs (`claude --resume` / `codex resume`) are locked to a single account and a single vendor. LiftOff instead stores state outside the CLI's chat thread:
   - Completed item evaluations stay in SQLite's provider-agnostic `step_cache` (`0` re-work on resume).
   - Partial CLI stdout emitted before the usage error + modified `agent/workspace/` files are rescued into a portable **`ContinuationCheckpoint`** (`status/continuation.json` + `.memory/CONTINUATION.md`).
2. **Switch to Another Account on the *Same* Model (`codex:seat1 -> codex:seat2`) OR Another Model Entirely (`codex -> claude / ollama`):**
   - **Automatic Pool (`AGENT_FALLBACK_CLIS`):** Pre-authenticate a second seat on the same model (`liftoff accounts add codex:seat2`) or another model (`AGENT_FALLBACK_CLIS="codex:seat2,claude,gemini,ollama"`). When Seat 1 hits a cap mid-task, LiftOff injects the rescued continuation handoff and finishes the run immediately on Seat 2 without stopping.
   - **Manual Switch + Instant Resume (`--resume`):** Even with no backup pre-configured, the interrupted run saves its checkpoint automatically. Switch to another GPT account or another model and pass `--resume` to pick up right where it stopped:
     ```bash
     liftoff switch-account codex:seat2 --resume
     # Or switch to a completely different model and continue the same task:
     liftoff switch-account claude --resume
     ```
