# Help someone set up LiftOff

[Try a budget check or review a call note in your browser](https://tntengineering.github.io/liftoff/#recipes-section). No installation or sign-in is required. Leave out personal details. LiftOff does not save or send these entries. You can also explore sample results for other tasks.

To keep results or schedule checks, ask Claude Code or Codex on your computer to “Read ONBOARDING.md, open Setup Studio in a new folder and help me try one check.”

## Instructions for the assistant

Start with the person's task. Ask one short question at a time and use their answers to do the setup work. If they already chose a task or provided a workspace, start there. Explain what you verified in plain language. Keep logs and credentials out of chat.

### 1. Show a first result

Ask “What would you like to check?” For a one-off budget comparison or a short English call note, offer the website above. For saved data, open Setup Studio with `npx @tntgrowth/liftoff setup` in a new folder using Node 22.13 or later. From this checkout, use `npm run setup`. Open the local URL the command prints.

Walk through the matching example before connecting real data. Explain the finding and one useful next step. A local rule check needs no AI account or cloud server.

### 2. Connect one source

Use [the guided setup instructions](docs/GUIDED_SETUP.md). Ask before replacing existing rules, schedules or connections. Use a separate folder if they want to keep the existing agent.

| Task | First option | Ongoing source |
|---|---|---|
| Review ad spend | Paste campaign, spend and budget columns for the same currency and period. | Read a Google Sheet, or compare one Meta campaign's reported spend today with the user's own daily limit in the ad account currency. LiftOff leaves the campaign budget alone. |
| Find leads to call back | Paste a lead reference and short call notes without personal details. | Read a Google Sheet or check up to 100 recent inbound HubSpot calls for missed calls and voicemail. Confirm someone still needs to respond. |
| Check a landing page | Enter a public HTTPS address without query parameters or fragments. | Compare the HTML with earlier readings for missing form elements or tracking markers. Test submissions and conversion events separately. |

For spreadsheets, use up to 100 data rows and 20,000 characters. Pasted rows stay the same until replaced. For Google Sheets, explain that sign-in grants read access to all spreadsheets the account can open. Have the user select the tab, copy its address including `gid=` and confirm the headings option. A team administrator may need to register the Google OAuth client first.

For Meta or HubSpot, have the user enter a read-only token in Setup Studio on their computer. Keep secrets out of messages and command arguments. Pause checks before switching accounts. **Disconnect this source** preserves past results. The user may also need to revoke access at the provider.

### 3. Confirm the check works

Save the source and read the result under **Local checks**. Reopen Setup Studio to confirm the result is still there. Verify the source label, last successful read, record count and an actual finding. Explain what an empty result means. A missing Meta report does not establish zero spend. If a read fails, check account access and source formatting, then retry.

For pasted rows, show **Update rows or connect an account** and explain that the saved result completes setup. For a connected source, ask whether the person wants to repeat the check. If so, choose a frequency and select **Start local checks**. Verify that the next check appears. The first check runs immediately. Each interval begins after the previous check finishes.

Keep the machine awake and Setup Studio running. If the process stops, reopen it in the same folder and select **Resume checks**. Show the person **Pause checks** and **Past checks** when available. Results stay in Setup Studio. These checks use no AI or outbound notifications. Providers may charge for reads.

For a silent trial, choose **Run silently** under **Optional AI trial**. Confirm Shadow mode appears after reopening. Get permission before sending up to three findings to the selected model. Explain that switching back to approval mode permits automatic internal summaries.

## Remove an agent or server

Open **Remove an agent** in Setup Studio. Help the person choose the correct folder and host. Explain which resources stay and which charges may continue. Use the [removal guide](docs/FLEET_AND_COST.md#remove-an-agent-or-server) to review the exact resources. Have the person enter the confirmation themselves. Verify the result with the provider before reporting that billing has stopped.

## Advanced setup for technical teams

Continue here when someone requests an AI workflow, a migration, team access, alerts or unattended hosting. These features run separately from Setup Studio's local timer.

### Check prerequisites and import existing work

Use `liftoff_prepare_computer` with `action: "check_all"` or run `node --experimental-strip-types src/cli.ts prepare --json` from this checkout. Explain which required tools or accounts are missing. Ask before installing a helper or opening sign-in with `liftoff prepare <target> --install --login`. Set up only the services they choose.

- For an existing project, run `npm run agent:import -- "<folder>"`. Inspect the imported prompts, skills, scripts and MCP configuration in `agent/workspace/`. Check required environment variable names without displaying values. Use workspace or hybrid mode for an imported coding workflow.
- For a connector, use `npm run agent:connect -- <provider>` and check `agent/connectors.json`. For a feed or signed webhook, follow [the source guide](docs/GUIDED_SETUP.md#feeds-and-webhooks). Customize `src/agent/collector.ts` only when the existing sources cannot handle the job.
- For an existing HTML or React artifact, use `npm run agent:artifact -- "<path>"`. Verify the page and data before sharing access.
- For a custom agent, put evaluation rules in `agent/RUBRIC.md` and project instructions in `agent/workspace/`. For a team of agents, configure `AGENT_MODE="team"`, `agent/team.json` and `agent/roles/*.md`. Check available memory before adding workers.

### Verify the AI workflow

1. Explain which records may reach the model. Confirm the account and its usage limits. LiftOff defaults to subscription sign-in.
2. Ask when the job should run and confirm the time zone. Use `node --experimental-strip-types src/cli.ts resolve-schedule --schedule "<phrase>" --timezone "<timezone>"`. A saved preference alone does not start a runner.
3. For a shared queue, confirm who may view results and who may edit them. Review authentication and `UI_ADMIN_EMAILS`. For a background job without a dashboard, set `UI_ENABLED="false"` and use `--no-ui` when deploying.
4. Explain that Approval mode holds proposed actions for review and still allows automatic internal digests. For a silent first evaluation, choose `liftoff trust set shadow`. Shadow holds both actions and digests. Confirm the effective mode and destinations with `liftoff trust status` before starting the runner.
5. After confirming data access, run `npm run agent:run -- --dry-run`. Report the observed result, any skipped steps and any blocking checks. A dry run can still call the model. Confirm destinations before enabling notifications.

### Choose where the runner lives

Ask “Should this keep running while your computer sleeps?” If so, consider an existing Docker or SSH host. Confirm the host can reach the data. Pasted rows and Setup Studio timers stay on the original machine.

For a new server, show the estimate from `liftoff deploy -c <cloud> --dry-run`. A billing warning can appear during a dry run. Check current prices, storage, network usage, credits and [hosting assumptions](docs/FLEET_AND_COST.md). The CLI estimates about $3.65 for 730 hours of [Google Cloud public IPv4](https://cloud.google.com/vpc/network-pricing#ipaddress) before credits. It counts a $5 monthly base plan per account plus usage for [Cloudflare Containers](https://developers.cloudflare.com/containers/platform/pricing/). R2 storage alone cannot run a job.

Only after explicit approval, remove `--dry-run` and add `--allow-paid` for billable hosting. Respect `strict-free`. Confirm that the runner is active before describing it as scheduled. Share the verified dashboard link if enabled, the next run time and how to pause it. Offer `npm run --silent agent:mcp-install` if they want local assistants to read results.

### Recover a missed notification

Check analysis and delivery separately. Use **Review agent notifications** in Setup Studio for local history or `liftoff delivery list` in the configured runner workspace. Verify unconfirmed requests with the receiving service before marking them received or missing. A timeout can occur after delivery. Retry only a confirmed failure for the intended destination after the user authorizes sending. [See recovery steps and commands](docs/GUIDED_SETUP.md#review-notification-delivery).
