# From an example to your own data

[Try a check on the website](https://tntengineering.github.io/liftoff/#recipes-section) without installing anything. Enter spend and budget for the same period, or describe a call outcome in English without names or contact details. These two checks run in your browser. LiftOff does not send or save the entries. You can also explore sample results.

## Try the workflow

For a saved source or recurring checks, ask a local coding assistant to “Open LiftOff Setup Studio in a new folder.” With Node 22.13 or later, you can run `npx @tntgrowth/liftoff setup` in that folder yourself. From a checkout, use `npm run setup`.

With a [full archive](RUNTIME_CERTIFICATION.md), run `liftoff setup`, `liftoff-python setup`, `liftoff-go setup` or `liftoff-rust setup` from your agent folder. Use the same command with `status` to check your progress. Keep the archive folder intact.

1. Choose **Review ad spend**, **Find leads to call back** or **Check a landing page**. The example uses built-in records and leaves your settings alone.
2. Pick one source below. Use a separate folder for each agent. Back up your work before confirming replacement of an existing agent's rules, schedule or connections.
3. Save and check the source. The result appears under **Local checks**. Confirm the source name and time of the last successful read. An empty result means the source returned no records. If a read failed, check access and try again.
4. Compare the finding with your source before acting. Open Setup Studio again in the same folder to find the saved result. LiftOff uses rules for these checks. A person still decides whether to adjust spend, call a lead or investigate a page.

## Choose your source

| Task | What to enter | What LiftOff checks |
|---|---|---|
| Campaign spreadsheet | Campaign in column A, spend in B and budget in C for the same period and currency. Use a decimal point and up to two decimal places. | How much remains or how far over budget the campaign went. Reaching the limit also flags it for review. |
| Lead spreadsheet | Lead reference in A and a short English call summary in B. Omit names, phone numbers and other personal details. | Mentions of missed calls, pricing requests or follow-up. Verify any earlier reply and permission to contact the lead. |
| Landing page | Public HTTPS address with no credentials, query parameters or fragment. | The first local check records a baseline. Later checks flag fewer forms or missing tracking markers in the HTML. Test submissions and conversion events separately in a browser. |

**Pasted rows** are a snapshot. Copy adjacent columns without headings, with one entry per line. The limit is 100 rows and 20,000 characters. LiftOff stores the rows in `.agent-data/imported-signals.json` on this computer. Use **Update rows or connect an account** to replace the snapshot and see updated findings. Repeat checks require a live source.

Use a unique name per row and keep it consistent across updates for the same reporting period and currency. LiftOff compares spreadsheet names and Meta campaign IDs for the same day. New findings appear first. A repeat issue is **Recurring**. A matching entry that now passes can show **Resolved**. Missing entries, empty reads and failed checks never establish resolution. If names repeat or the result may be incomplete, review **Past checks** directly.

## Connect an ongoing source

**Google Sheets** works for both spreadsheet layouts above. Open **Read updates from Google Sheets** and sign in. Your administrator may need to enable the Sheets API and register a web OAuth client with the callback shown in Setup Studio. Google grants read access to all spreadsheets the account can open. Use an account with limited access. Copy the selected tab's full address, including `gid=`, and check whether the first row contains headings. Each check reads up to 100 data rows from that tab with the same character limit as pasted rows.

**Meta Ads** checks one campaign. Under **Connect Meta Ads**, enter the numeric campaign ID, your daily limit in the ad account currency and a read-only token with `ads_read` access. LiftOff compares [Meta's reported spend](https://developers.facebook.com/docs/marketing-api/insights/) for today in the account time zone with your limit. It leaves campaign settings unchanged. An empty report does not establish zero spend.

**HubSpot calls** requires an app token with permission to read calls. Under **Connect HubSpot calls**, enter the token in the password field. LiftOff [searches HubSpot](https://developers.hubspot.com/docs/api-reference/latest/crm/search-the-crm) for up to 100 recent inbound calls, newest first. It uses call IDs, timestamps, outcomes and voicemail indicators. It skips phone numbers, recordings and transcripts. Calls outside that window can go unseen.

Keep tokens out of chat, screenshots, URLs and spreadsheet cells. Enter them in the local form. Pause checks before changing accounts. **Disconnect this source** removes the connection and keeps prior results. For Google Sheets, Meta and HubSpot, it also removes the saved account token from the local vault. Revoke provider permissions separately and remove any credentials supplied through the environment.

## Repeat a check

For a connected source, select a frequency, then **Start local checks**. The first check runs immediately. The next interval starts when the previous check finishes. **Keep the computer awake and Setup Studio running.** Stopping the setup process ends the timer. Open the same folder again and choose **Resume checks** to restart it.

Review the last successful read, next check and recent results on this screen. Setup Studio keeps ten checks for each source and displays up to 100 findings per check. **Pause checks** stops future reads. A read already in progress can finish. Local checks use no AI, send no alerts and require no cloud hosting. Connected services may charge for reads.

If you see **Last check failed**, the timer is still on. Fix the source and choose **Retry check**, or wait for the next retry. The last successful read stays visible until the next success.

## Check what is running

In the agent folder, run `liftoff status` with the Node CLI or any full archive command. You can reopen saved results with `liftoff setup`. The report separates saved rows, repeat checks on this computer, AI runs and delivery. A missing next run means LiftOff cannot confirm a live local timer. For a hosted agent, check the timer on that host. Run `liftoff capabilities --json` if you are unsure which runtime you installed.

## Advanced setup

After importing a team blueprint, open the imported folder and run `liftoff preview --sample` to see the first agent’s example. Import configures one agent on this computer. The other agents remain in the saved plan. Open **Connectors & MCP** in Setup Studio to add a source, then use **Check saved data**. Each hosted agent needs its own setup.

Under **Advanced setup**, enter a schedule and check the next three times in your chosen time zone. You can also run `liftoff resolve-schedule --schedule "every evening at 7" --timezone America/New_York --json`. The preview covers up to 100 days. Enter `manual` to run only on demand.

LiftOff accepts evenly spaced calendar intervals such as 15 minutes, 30 minutes or an hour. It rejects intervals such as 45 minutes that would produce uneven gaps. If an older timer differs from the saved text, compare the current times with the proposed times before confirming a replacement. Restart the runner to load the saved settings.

Review **Before you run this agent** or run `liftoff trust status` in the runner's folder. Check workspace edits, approvals, digest destinations and CLI billing. An enabled destination may still need credentials. Approval mode can send digests automatically. API key billing settings apply to supported CLI tools. Hosting, subscriptions and external services may have separate charges.

Advanced AI runs have their own schedule and may send records to the selected model. Confirm the account, data, time zone and destinations before starting a runner. For a local agent, choose **Run silently** under **Optional AI trial**. Confirm that the saved mode says **shadow**. To try the model now, review the first three results, allow one request and select **Explain my results**. The explanation stays in the running Setup Studio session. For a shared agent, ask a team editor to select Shadow Mode under Team or use `liftoff trust set shadow` on the runner. The model still evaluates records and LiftOff saves findings. Review them before switching to Approval Required.

For work that must continue while your computer sleeps, [review hosting costs](FLEET_AND_COST.md) and choose a source the host can access. Local snapshots and Setup Studio timers stay on this computer.

### Feeds and webhooks

Choose **Connect an automatic feed instead** for an HTTPS endpoint returning a JSON array. Each record needs a unique `id`, a `title` and a `description`. For spend checks, format the description like `spent 1250 budget 1000`. For calls, include a redacted outcome. Store a private feed's bearer token in the vault as `LIFTOFF_FEED_TOKEN` and enable feed authentication.

For **Use a signed webhook**, configure `INBOUND_WEBHOOK_SECRET` on the receiver. Have your sender sign records containing `id`, `title` and `summary`. Send campaigns to `/api/webhooks/inbound/ad-metrics` and calls to `/api/webhooks/inbound/ctm-calls`. The sender controls when events arrive.

### Terminal and automation

Use these commands separately in the intended workspace. Replace the placeholder with your own feed address. Back up settings before using `--replace`.

```sh
liftoff preview ad-spend-guard --sample
liftoff recipes apply ad-spend-guard --source-url '<HTTPS feed URL>' --source-auth
liftoff preview --json
```

Use `call-lead-scorer` for calls. Use `landing-page-qa` with `--source-url` and no authentication flag for a public page. The `liftoff_starter_recipes` MCP tool accepts `action`, `recipe_id`, `sample`, `source_url`, `source_auth` and `replace`.

## Review notification delivery

An AI run can finish even if a notification fails. **Accepted** means the service acknowledged the request. It cannot tell you whether a person saw the message.

In **Review agent notifications** in Setup Studio, check each affected destination and run. For a hosted agent, use `liftoff delivery list` in its configured workspace, then `liftoff delivery show <run>` for the destination ID and attempt number.

- **Unconfirmed** means the service may already have received the message. Look for the run ID at the destination. If the sender may still be active, wait at least two minutes and check again. Choose **Mark received** if it arrived or **Mark missing** only after confirming it did not. Leave the request unresolved if you cannot tell.
- **Failed** means you can review the cause. After correcting the problem, choose **Send to this destination** for an eligible request or **Close without sending**. A changed destination, a missing original run or a bridge carrying live actions can prevent retry.

In the CLI, replace the placeholders with values from the latest report. Choose one action at a time. Resolving a request never sends it. A retry sends only to the selected destination and creates a new attempt.

```text
liftoff delivery resolve <run> <destination> <attempt> received
liftoff delivery resolve <run> <destination> <attempt> missing
liftoff delivery retry <run> <destination> <attempt>
liftoff delivery resolve <run> <destination> <attempt> dismiss
```

## Overnight coding

Use a dedicated agent in workspace or hybrid mode and a clean Git project on the same computer as the runner. Choose a schedule such as `daily at 10pm` and check the time zone in Setup Studio. For local scheduling, keep `liftoff daemon` running. The task takes the place of the usual workspace briefing. It runs on each scheduled or manual agent run until you clear it.

Start with a read-only review. Replace the project path and filename with your own. Repeat `--file` for each approved file.

```sh
liftoff code-task set --project /path/to/project --file src/greeting.js --task "Check how the greeting handles empty names"
liftoff code-task review
```

For edits, enable `AGENT_SANDBOX=workspace-write` on this dedicated agent, then repeat `set` with `--allow-edits`. The model receives copies of up to 20 tracked text files totaling at most 512 KiB. Only changes to those existing files qualify for export. Shadow mode and dry runs stay read-only.

| Output | Result |
|---|---|
| `--output local` (default) | Keep a patch on the runner. The working branch stays untouched. |
| `--output branch` | Commit a passing patch to a new local `liftoff/<run-id>` branch. Configure Git author details first. |
| `--output draft --allow-push --repo OWNER/NAME` | With Autopilot, push that branch to the matching GitHub origin and use `gh` to open a draft PR. Approval mode keeps the branch local. |

Run `liftoff code-task review` in the agent folder to see the latest report, changed files, checks, output and diff. Add a run ID to review an earlier task. Reports live under `.agent-data/runs/<run-id>/code-review/` by default. LiftOff checks whitespace and JavaScript syntax where applicable. Add `--check json`, `--check python` or `--check shell` to `set` for syntax checks on approved files. Repeat the flag to combine checks. A failure or a requested check with no matching files holds the patch for review. Project test scripts stay in CI.

For draft PRs, add `--require-check "JOB NAME"` for each required GitHub check. Run `liftoff code-task review RUN_ID --ci` to compare the current PR commit with the one LiftOff pushed. The command uses `gh` and leaves the PR in draft. Missing required jobs, incomplete runs and failures block a passing report. Skipped checks block it too, except for unnamed jobs when you explicitly select the required jobs. Review the diff before merging.

For a held change, read the report and use `liftoff code-task check RUN_ID`. LiftOff compares the saved project and base commit, then retries the checks on temporary copies of the approved files. To check a separate patch against the current commit, use `liftoff code-task check --patch PATH_TO_PATCH`. Both commands leave the original files and branches alone. Before applying a patch yourself, run `git apply --check PATH_TO_PATCH` in the original project. This checks whether the patch applies cleanly. It leaves your files alone.

`liftoff code-task clear` restores normal workspace runs. Restore read-only mode when edits are no longer needed.
