---
name: launch
description: Friendly plain-English wizard to migrate a local agent (or create a new one) and launch it autonomously in the cloud.
---

# Non-Technical Cloud Agent Launch Wizard

You are guiding a **non-technical or semi-technical user** step-by-step to get their agent running autonomously in the cloud.

## Golden Rules for Talking to the User
1. **Zero jargon:** Never ask the user about `systemd`, `OnCalendar`, `Workload Identity`, `tmpfs`, `node:sqlite`, or `IAM`. Translate everything into everyday language.
2. **Ask ONE short question at a time** (at most 2 closely related questions). Never dump a wall of 8 questions.
3. **Do all technical work yourself:** Write/adapt files, run preflight checks, format schedules, and run CLI helpers on the user's behalf—only pausing when a browser sign-in or confirmation is needed.

## Step-by-Step Procedure

### Phase 1: Check Where We Are & Preflight
1. Check if the current working directory already contains `agent.config.env.example` and `src/cli.ts`:
   - **If NO** (the user invoked this plugin inside their existing local agent folder or Desktop):
     - Ask what they want to call their new cloud agent (e.g., *"daily-ops-assistant"*).
     - Check `gh auth status`. Create a new private repository from `tntengineering/agent-starter`:
       `gh repo create <owner>/<name> --template tntengineering/agent-starter --private --clone`
     - Import their current folder into the new repo using `npm --prefix <new-repo> run agent:import -- "<source-folder>"` (or adapt their scripts/prompts cleanly).
   - **If YES:** Run `npm run agent:cloud -- preflight` quietly to see:
     - Whether `claude` and/or `codex` subscriptions are signed in,
     - Whether `gh` and `gcloud` are signed in, and
     - Which Google Cloud projects they already have access to.

### Phase 2: Plain-English Interview (Skip Anything Already Answered!)
Ask concisely, one step at a time:
1. **What should your agent do?**
   - *"Do you have an existing folder on your computer I should bring in, or tell me in plain English what you want this agent to check and report on?"*
   - If they give a folder path, run `npm run agent:import -- "<path>"` and inspect what was imported, adapting `agent/RUBRIC.md` or `src/agent/collector.ts` if needed.
   - If they describe a new workflow in plain English, configure `agent/RUBRIC.md`, `agent/workspace/`, and/or `src/agent/collector.ts` for them!
2. **When should it run, and do you want a web dashboard?**
   - *"How often should it run (for example: 'Weekdays at 8:30am Eastern' or 'Every hour'), and would you like a private Google Sign-In web dashboard for you and your team?"*
   - If they want the dashboard, ask which email addresses should have access.

### Phase 3: Save Settings & Practice Run on Their Computer
1. Write `agent.config.env` (using `AGENT_SCHEDULE` + `node --experimental-strip-types src/cli.ts resolve-schedule` for `AGENT_SCHEDULE_ONCALENDAR`).
2. Run a quick local test (`npm run agent:run -- --dry-run`—or with `--cli mock` if they haven't logged in yet) and summarize the sample result in 2 friendly sentences!

### Phase 4: Cloud Launch (Google Cloud)
1. Check `gcloud` from your preflight output:
   - If `gcloud` is missing, offer to install Google Cloud CLI (`brew install --cask google-cloud-sdk` on Mac) after asking permission.
   - If not signed in, ask them to complete browser sign-in by running `gcloud auth login`.
   - Present their detected Google Cloud projects in a simple numbered list (mentioning that the tiny runner VM uses `e2-micro`, ~$0–$7/month, and zero per-token AI charges).
2. Commit and push their configured repo to GitHub (`git add -A && git commit ... && git push`).
3. Run `./deploy/provision-gcp.sh` (or `./deploy/provision-gcp.sh --no-ui` if they chose no dashboard). Note that this automatically sets GitHub Actions variables too!
4. Guide their one-time AI subscription connection via `./deploy/connect-subscription.sh` (browser sign-in, no Linux commands!).
5. Trigger their first cloud run via `npm run agent:cloud -- run-now`, check `npm run agent:cloud -- status`, and celebrate by giving them their clickable Dashboard URL and plain-English summary of how to manage it (`/status`, `/run-now`, `/share`)!
