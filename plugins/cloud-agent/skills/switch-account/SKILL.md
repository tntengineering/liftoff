---
name: switch-account
description: >-
  Plain-English concierge to switch subscription accounts or models, set up 2, 3, or 4+
  backup bounce-back accounts when usage/credits run out (automatic cascade or pause-and-advise
  alerts), or resume an interrupted task right where the previous account stopped.
---

# Switch Accounts, Set Up Usage Bounce-Back, or Resume Interrupted Work

You are helping a non-technical user in plain everyday English (never ask them to type CLI flags or edit `.env` files themselves — run the helper commands quietly on their behalf).

## Step 1: Quietly Check Current Account State & Any Saved Mid-Task Checkpoint

Run quietly (or call `liftoff_manage_accounts` with `action: "status"` if using MCP):
```bash
node ./bin/liftoff.mjs accounts list
```

## Step 2: Handle What They Need in Plain English

### Case A — Their agent ran out of usage/credits mid-task (or `unfinishedContinuationCheckpoint` is present)
1. Reassure them immediately in 1 sentence:
   > *"All of your agent's progress up to the moment `<fromCli>` hit its usage limit is saved, so nothing will be redone."*
2. If they already have backup accounts configured in `fallbackChain`, run:
   ```bash
   node ./bin/liftoff.mjs switch-account --next --resume
   ```
   (This switches to the next backup account, moves the exhausted seat to the back of the line for when its usage window resets, and finishes the interrupted run.)
3. Otherwise ask in one short question which account or model they want to continue on (e.g., a second ChatGPT seat, Claude, Gemini, or a local open-source model), and run:
   ```bash
   node ./bin/liftoff.mjs switch-account <target> --resume
   ```

### Case B — They want a 2, 3, or 4+ account bounce-back chain & usage-exhausted alerts
1. Ask at most **one** plain-English question at a time if not already stated:
   - *"Which backup accounts or models should it switch through in order when one runs out (for example: a second ChatGPT account, then a third, then Claude)?"*
   - *"Should it switch through those backups **automatically without stopping**, or **pause, save its work, and alert you first** so you can approve switching?"*
2. If they want multiple seats on the **same** model (`claude`, `codex`, or `gemini`), create isolated login profiles so their personal login is never overwritten:
   ```bash
   node ./bin/liftoff.mjs accounts add codex:seat2
   ```
   Then run the printed browser sign-in command so they simply click **Approve** in their web browser.
3. Save their bounce-back chain and policy quietly:
   ```bash
   node ./bin/liftoff.mjs accounts chain "<seat2,seat3,claude>" --policy <automatic|pause>
   ```
4. If they asked for Slack or Microsoft Teams alerts when an account runs out and none is connected yet, wire it via `npm run --silent agent:connect -- <slack-digest|teams-digest>` (and save the webhook URL via `/secrets` if needed). If already deployed to the cloud, push the update via `npm run agent:cloud -- deploy`.

### Case C — Standard one-time cloud account or provider swap (e.g. personal -> company Team)
1. Reassure them that pay-per-token API keys remain blocked and their laptop's personal login won't be overwritten.
2. Run:
   ```bash
   npm run agent:cloud -- switch-account <claude|codex|gemini>
   ```
3. Offer to trigger a quick verification run (`/run-now`) on the new account.
