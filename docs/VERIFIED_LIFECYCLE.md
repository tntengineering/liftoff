# Verified agent lifecycle

## Release criteria

A user can start with one local result, move to scheduled work and inspect what happened. A command may report a change only when the corresponding action succeeded. A missing dependency must explain the next step and leave the workspace unchanged. Preserve existing user data and keep cloud operations behind the existing cost and confirmation checks.

## 1. Operational correctness

- Use one registry reader and writer for Node bootstrap, fleet operations and setup. Identify folders by canonical path. Keep hidden entries when registering other folders, including projects outside `~/CloudAgents`. Refuse a malformed registry.
- Protect a server with any known cohost, including paused and hidden projects. Pause only the selected timer in that case. Reject ambiguous names and unverified server assignments.
- Make migration planning read-only. Separate preparation of a recoverable snapshot from verification and restoration. Keep the original host and schedule unchanged. Require a separate operational handoff with a verified new run and a rollback path. Never claim a remote timer stopped based on a local flag.
- Exclude historical previews and synthetic completion records from AI success. No unavailable engine, simulated action or failed check may be recorded as success.

Acceptance covers hiding an external cohost followed by bootstrap, ambiguous names, missing dependencies, unchanged files during a migration preview and a recoverable snapshot.

## 2. Agent lifecycle

Persist the requested name, slug and destination for new agents. Leave an existing identity intact. A daemon started while paused must resume without restarting. Recheck schedule and pause state before executing. Keep saved settings, observed timers and verified remote state separate. GCP provisioning must never silently replace a shared host with a new billable VM.

Acceptance covers two named agents, a paused daemon resuming in the same process, a shared deployment plan and local status without cloud credentials.

## 3. Four runtime entry points

Publish a machine-readable capability report in Node, Python, Go and Rust for bootstrap, interactive offboarding, AI execution, cloud provisioning, Setup Studio and scoped coding. Keep bootstrap and offboarding usable offline. Report planning and limited execution honestly. Direct users to the full runtime for operations the installed CLI cannot perform. Bringing all six capabilities to every runtime is a follow-up project.

Exercise all four reports and the shared failure contract in temporary workspaces in CI. Check the absence of false success when prerequisites are missing. No live provisioning, model charges or deletion are required.

## 4. Coding and review

Keep edits restricted to approved files. Allow explicit project checks, report skipped and failing checks, preserve patches for recovery and block publication after a failing check. A draft can be pushed only with the existing approvals. Check CI against the exact published commit. Report missing, failed, pending or changed results and keep the PR in draft. Never merge automatically.

Acceptance covers a real temporary Git project, failure isolation, a retained diff, a clean original branch and rejection of stale CI evidence.

## 5. Consumer experience

Give operators one health summary with the last result, next confirmed run, delivery status and a next action. Separate local examples, saved snapshots, recurring checks and AI runs. Require an observed result for completion and call out any remaining dependency before suggesting unattended operation.

Acceptance covers setup in an empty folder, a persisted result after restart, a disabled timer for pasted data, and actionable status when the scheduler, model or delivery needs attention.

## Release check

Run the shared CLI suite in GitHub Actions alongside the existing offboarding suite, Node tests, package checks and deployment script checks. Record which checks used local workspaces and which require a provider. Review deployment, deletion and billing with the provider before changing real infrastructure.

## Moving an agent

1. Run `liftoff migrate-host -c docker --dry-run` from the source folder. Substitute your target provider. Review charges before using `--allow-paid`. A preview leaves the original host untouched.
2. On Node, set `LIFTOFF_MIGRATION_PASSPHRASE` privately and keep it somewhere recoverable. Run `liftoff migrate-host -c docker --prepare` with the same target and billing flags. Copy the encrypted file to the new machine through a trusted channel.
3. Use `liftoff migrate-host --verify FILE` with the same passphrase. Then use `liftoff migrate-host --restore FILE --dir NEW_FOLDER`. LiftOff restores the rubric and any saved SQLite history in a new folder with scheduling paused and remote storage disabled. It leaves the original agent configuration alone.
4. Configure the destination separately, including its workspace, credentials, storage and schedule. Review a silent trial in shadow mode with outbound integrations disabled. Avoid running two schedules. Stop the old scheduler, verify it stopped on the host and reconcile any changes since the snapshot before enabling the replacement.
5. Confirm the new agent's first result and next run. If it fails, stop the replacement, verify it stopped and reconcile its changes before resuming the original. Keep the source until you have verified the handoff.
