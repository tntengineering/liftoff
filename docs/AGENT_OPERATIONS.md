# Agent operations

## Start with the agent that needs you

Open **Operations** in the dashboard at `/operations`. Use **Refresh** to get a new snapshot. A saved schedule means the agent has instructions for when to run. A confirmed next start requires a live timer.

- **Health** shows the current agent and, for admins, other agents registered on this computer. A hosted agent may have only a local record. Check its host before relying on a stale status. Open that agent’s dashboard for its own approvals.
- **Runs** shows up to 50 recent attempts for this agent. Open a row for duration, evaluation counts, notifications and the report if available. When consecutive completed runs have item data, LiftOff compares IDs, status, priority, attention, owner and next step. A missing item may simply have left the source. Earlier failures without a saved report cannot be reconstructed. Admins can also see the last ten checks for the selected Setup Studio source.
- **Approvals** shows pending actions and draft previews. Editors and admins can dismiss or approve. Approval can send an external request immediately. A connected publishing tool with a logical destination records readiness for promotion. Shadow mode continues to hold outbound actions. The inbox checks the reviewed version again before deciding. If a result is unconfirmed, verify the destination and past actions before retrying.
- **Usage** shows evaluation counts, cache hits, account or model switches and any open checkpoint. A timeout or expired sign-in can interrupt a run too. The model name reflects configuration and the CLI reflects the run record. For actual charges and remaining credits, check the provider. Admins see monthly hosting estimates based on saved settings, including the split for shared machines.

The inbox reads up to 100 pending actions per database and up to 20 saved coding changes per page. Finish those reviews and refresh to see more. An admin can check a patch against its saved base and approved files. LiftOff records the reviewer, time, decision and patch fingerprint. Run `liftoff code-task review RUN_ID` to see the receipt. The decision leaves the project unchanged. Existing branch or draft output retains its original policy. Remote patches need to be available on the dashboard host.

## Recover one missed run

Recovery starts off. In **Health**, expand **Missed runs** on a dashboard served by `liftoff daemon`. An admin can enter 1 to 1440 minutes, enable recovery, change the window or turn it off. Choose a window in which a late result would still be useful. A recovered run uses the usual permissions and may send notifications.

You can also run these commands in the agent folder.

```sh
liftoff recovery enable 60
liftoff recovery status
liftoff recovery disable
```

The built-in daemon checks on startup and every 20 seconds. It remembers its last observation and reserves each due minute in `schedule.db` in the agent data directory. Keep that directory on persistent storage. After downtime it attempts only the newest eligible minute under the same schedule. A current run takes priority. Enabling recovery starts a fresh observation window. A pause observed by the daemon or saved through LiftOff resets it. Avoid changing a schedule or pause flag back and forth outside LiftOff while the daemon is down.

A busy runner can retry an unstarted slot. An interrupted, failed or unconfirmed attempt requires review. Reservations are kept for 32 days. This protects processes sharing the same scheduler database. Use one scheduler per agent. Independent hosts with separate disks cannot coordinate this way. LiftOff’s systemd run timer already uses `Persistent=true`. The queue poller and Setup Studio checks keep their existing timer policies.

## Switch the engine

Run `liftoff upgrade plan` in the agent folder. Review the active version and npm target, then use the exact command the plan prints. To check a specific version use `liftoff upgrade plan VERSION`. Before switching a production agent, check release compatibility and keep a [verified backup](VERIFIED_LIFECYCLE.md).

```sh
liftoff upgrade status
liftoff upgrade apply VERSION
liftoff --version
liftoff upgrade rollback
```

Replace `VERSION` with a published version. New downloads come from the npm registry. LiftOff compares the archive to the registry’s SHA-512 integrity value, unpacks with `tar` and checks the release version and pipeline capability in a temporary home. It switches the selection only after checks pass. Rollback reselects the previous release or the bundled engine on the first switch. Keep the original installation in place. The engine manager stays available even if the selected release predates this command.

The selection belongs to the current OS user and agent folder under `~/.liftoff/engines`. Managed runners use the installation folder in `/opt`. Preserve that home across restarts. A switch affects new invocations. Restart a long-running dashboard, watcher or daemon when ready. Rollback changes the executable only. It leaves later database writes, schema changes, external actions and edits in place.

For managed Linux runners with this manager already installed, add `--vm` to **each** upgrade command. Use `liftoff upgrade status --vm` to verify the remote selection. The agent folder must identify the slug and either the SSH host or the exact GCP project, zone and instance name. The command uses noninteractive SSH or gcloud and runs as the remote `agent` user through sudo. The remote host needs Node, tar and registry access for new downloads. Older runners need a compatible base installation first.

The Node CLI and full runtime archives use this engine. Standalone Python, Go and Rust packages keep their own command sets.

## Plan and acceptance criteria

1. **Health**. Show agents that need intervention first, distinguish a saved schedule from a running timer and give the operator a specific next step. Use the existing fleet registry. Limit cross-agent data to administrators.
2. **Execution history**. List recent runs with duration, changes since the preceding completed run, cache hits and failures. Exclude previews from production comparisons. Report missing history honestly.
3. **Missed schedules**. For the built-in daemon, persist each scheduled minute across processes. Let operators opt into a bounded lookback. Recover at most the most recent eligible slot. Never replay a known failure, an uncertain start, a pause or a changed schedule. Keep native systemd timers separate.
4. **Guided upgrades**. Show the exact current and target versions before switching. Verify an official archive, test its CLI, and switch the engine independently of SQLite, settings and the workspace. Retain the previous version. Support local installs and managed Linux runners through an explicit remote command. No changes to running servers during development.
5. **Approval inbox**. Bring pending actions, publishing drafts and saved coding patches into one review list. Respect existing roles, checks and execution gates. Record coding decisions against the exact patch. Approval alone must never push code or merge a PR.
6. **Costs and usage**. Show shared infrastructure estimates separately from observed workload. Show CLI and model usage where recorded, cache reuse, failovers and open quota checkpoints. Do not infer provider balances or actual charges from local data.

## Verification

Run `node --experimental-strip-types --test tests/agent-operations.test.ts` from the repo root with Node 24. The tests use temporary directories and a loopback server. For a registry check, use a separate temporary home and agent folder, save a checksum of the closed agent database, switch between two published releases with the pipeline capability and roll back. Check `liftoff --version` at each step and compare the checksum before running an agent.

Use isolated directories, a real SQLite database, temporary Git projects and a loopback dashboard. Check empty states, viewer permissions, duplicate schedule attempts, restart catch-up, disabled and paused schedules, failed upgrade checks and rollback. Exercise the real registry archives separately. CI owns typechecks and builds. VM rollout, external publication and paid inference require separate live acceptance.
