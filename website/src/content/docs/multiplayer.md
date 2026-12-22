---
title: Team multiplayer & playbook
description: Collaborate in one shared workspace with Admin, Editor, and Viewer roles, a 3-Stage Trust Graduation Dial, two-way Slack/Teams/Email replies, and client-safe scoped share links.
---

<div class="liftoff-themed-diagram">
  <img class="diagram-light" src="/liftoff/assets/dashboard-preview.svg" alt="LiftOff shared team console (/team)" width="1200" height="460" />
  <img class="diagram-dark" src="/liftoff/assets/dashboard-preview-dark.svg" alt="LiftOff shared team console (/team)" width="1200" height="460" />
</div>

Sharing a consumer chat **Artifact** and clicking **Remix / Edit** forks an isolated copy into one person's private chat thread, so priority overrides, owner assignments, and playbook fixes never reach the rest of the team. Use LiftOff's shared multiplayer console (`/team`), reply router, and scoped share links when an operations, marketing, revenue, or engineering team needs one source of truth where human feedback updates `agent.db` immediately and shapes tomorrow's scheduled run.

## 1. Roles & team access (`/team`)

Giving every stakeholder full admin settings risks accidental schedule edits, while forcing executives or account partners to buy individual AI subscriptions just to read a morning report wastes budget. Assign `Admin`, `Editor`, and `Viewer` roles behind Google Sign-In, Cloudflare Access, or token auth so every person gets only the controls their job requires at `$0` extra AI seat cost.

| Role | Typical members | Capabilities |
|---|---|---|
| **Admin** (`admin`) | Team lead, workspace owner, DevOps | Invite or revoke users, configure multi-seat failover chains, add/pause/remove agents, change Trust Dial stages, and perform all Editor actions. |
| **Editor** (`editor`) | Account managers, marketers, analysts, on-call engineers | Claim `@teammate` items, override priorities, approve or undo staged actions, edit the Shared Playbook, switch View Studio layouts, issue client share links, and trigger runs. |
| **Viewer** (`viewer`) | Executives, cross-functional leads, internal partners | Read-only access to live briefings, full historical run snapshots, and CSV exports without consuming an AI subscription seat. |

**Chat prompt:**

```text
Grant maya@company.com Editor access to our Retention Desk dashboard and give exec-team@company.com read-only Viewer access.
```

**CLI commands + sample output:**

```bash
# Share Google Sign-In / Zero Trust dashboard access or update ADMIN_EMAILS:
npx --yes @tntgrowth/liftoff@latest cloud share maya@company.com
npx --yes @tntgrowth/liftoff@latest cloud revoke former-contractor@company.com
```

```text
[OK] Granted shared dashboard access to maya@company.com on https://retention.company.com/team
```

## 2. 3-Stage Trust Graduation Dial (`Shadow Mode -> Approval Required -> Guardrailed Autopilot`)

Start a new workflow in **Shadow Mode** from `/team` or run `liftoff trust set shadow`. Review the findings before enabling notifications. The review thresholds guide your decision. You choose when to change stages.

| Stage | Outbound digests | Proposed actions | When to use & graduation gate |
|---|---|---|---|
| **1. Shadow Mode (`shadow`)** | Off | The scheduled pipeline skips new action proposals and blocks pending approvals. | Review at least 10 items across at least 3 runs. The default agreement threshold is 90%. |
| **2. Approval Required (`approval`)** | On for configured destinations | Review queued actions in `/actions`. | Use this when you want the team to receive digests while reviewing each proposed change. |
| **3. Guardrailed Autopilot (`autopilot`)** | On for configured destinations | The scheduled pipeline still queues proposals for review. | Check the execution policy of each integration before relying on automatic changes. |

Shadow Mode keeps collecting inputs, consulting the model and saving findings. It suppresses LiftOff digests, watchdog alerts and heartbeat pings. If an external monitor expects a heartbeat, pause that monitor during the trial. A run that begins in Shadow Mode stays silent until it finishes. Switching to Shadow Mode cannot recall requests already in flight.

The dashboard and runner must use the same storage. When you change the stage, LiftOff records it in SQLite and, with shared storage enabled, writes `multiplayer/trust-stage.json`. The shared stage takes precedence over a local database snapshot. Without a saved stage, LiftOff uses `AGENT_TRUST_MODE` or defaults to `approval`. Verify the setting with `liftoff trust status`.

### Check notification delivery

A completed analysis can still have failed notifications. Check `pipelineStatus.delivery` in `/api/status` or open `delivery.json` in the run folder. Each enabled destination has its own result.

| Result | What to do |
|---|---|
| `accepted` | The destination accepted the request. Check the receiving service if the message never appeared. |
| `failed` | Read the reason. Check the destination before resending, especially after a timeout. |
| `suppressed` | Shadow Mode held the notification. |
| `skipped` | The destination only receives alerts when an item needs action. |

The summary shows `partial` when a destination accepted the request and another failed or was held. With no enabled destinations, the result is `not_configured`. LiftOff does not automatically retry a failed digest.

**Chat prompt:**

```text
Set our Client Retention agent to silent Shadow Mode, mark item renewal-acme-204 as a match, mark item renewal-globex-109 as a mismatch with note "Ignore sandbox trial accounts", and tell me how many reviews remain before graduating to Approval Required.
```

**CLI commands + sample output:**

```bash
# 1. Start in silent Shadow Mode:
npx --yes @tntgrowth/liftoff@latest trust set shadow

# 2. Record side-by-side human verdicts across runs (or click Match / Mismatch inside /team):
npx --yes @tntgrowth/liftoff@latest trust review renewal-acme-204 --verdict match
npx --yes @tntgrowth/liftoff@latest trust review renewal-globex-109 \
  --verdict mismatch \
  --note "Ignore sandbox trial accounts"

# 3. Inspect agreement rate and graduate once 10+ items across 3+ runs reach 90%+:
npx --yes @tntgrowth/liftoff@latest trust status
npx --yes @tntgrowth/liftoff@latest trust set approval
npx --yes @tntgrowth/liftoff@latest trust set autopilot
```

```text
Trust Graduation Dial: Shadow Mode (Silent)
Reviewed items: 12 across 3 shadow runs (11 match, 1 mismatch -> 92% agreement)
Status: 11/12 items matched human review across 3 shadow runs (92%): ready to graduate to Approval Required.
[OK] Trust dial stage changed from shadow to approval (Approval Required)
```

## 3. Two-way chat & email replies (`liftoff reply`)

Busy operators should not have to open a browser dashboard or remember command syntax just to approve a queued fix, pause runs for a company holiday, check urgent items from their phone, or hand a client email to the agent. Connect Slack Events/Slash webhooks, Microsoft Teams outgoing webhooks, or an inbound email webhook (Postmark, SendGrid, Mailgun) so teammates can reply directly from the tools they already have open.

| Chat or email reply | Parsed intent | What LiftOff executes |
|---|---|---|
| `"Approve"` or `"Approve act-104"` | `approve_action` | Executes staged action `act-104` (or the latest pending action) and logs a 4-hour post-action verification check. |
| `"Dismiss act-104"` | `dismiss_action` | Marks `act-104` dismissed and records feedback for Golden Eval capture. |
| `"Undo"` or `"Undo act-104"` | `undo_action` | Reverts `act-104` (or the most recent reversible executed action) using its saved pre-change baseline snapshot. |
| `"Run a fresh check on Acme right now"` | `run_now` | Queues an immediate on-demand run scoped to `focusQuery: "Acme"` without waiting for the next cron tick. |
| `"Pause runs on Monday for the holiday"` | `pause_schedule` | Pauses scheduled runs cleanly (and `"Resume"` restarts the schedule when you return). |
| `"What's urgent today?"` | `ask_status` | Queries `agent.db` immediately and replies with open `critical` and `high` action-required items. |
| `"Assign sig-108 to @maya"` | `assign_item` | Claims `sig-108` for `@maya` in `agent.db` and syncs the update to `/team`. |
| `"Learn: Always ignore staging alerts"` | `learn_rule` | Checks for polarity conflicts against active playbook rules and saves the rule to `learned_rules`. |
| Forwarding an email (`Fwd: Q4 scope change from Acme`) | `forwarded_intake` | Extracts the `Fwd:` / `Fw:` subject and body, scrubs secrets, and queues the client thread into `forwarded_intake_queue_v1` for the next evaluation pass. |

**Chat prompt:**

```text
Process this reply on our Retention Desk: "Run a fresh check on Acme right now", then show me how to pause scheduled runs on Monday for the holiday or undo action act-104 if needed.
```

**CLI commands + sample output:**

```bash
# Approve or undo staged actions:
npx --yes @tntgrowth/liftoff@latest reply "Approve act-104"
npx --yes @tntgrowth/liftoff@latest reply "Undo act-104"

# Trigger a focused on-demand check, pause for a holiday, or check urgent status:
npx --yes @tntgrowth/liftoff@latest reply "Run a fresh check on Acme right now"
npx --yes @tntgrowth/liftoff@latest reply "Pause runs on Monday for the holiday"
npx --yes @tntgrowth/liftoff@latest reply "What's urgent today?"

# Simulate or pipe a forwarded client email into the intake queue:
npx --yes @tntgrowth/liftoff@latest reply "Fwd: Acme Q4 Renewal - Legal requested net-45 payment terms before Friday."
```

```text
[OK] Intent: run_now (focusQuery="Acme") -> Queued immediate cloud run for "Acme"
[OK] Intent: pause_schedule -> Paused scheduled runs (note: "Pause runs on Monday for the holiday")
[OK] Intent: forwarded_intake -> Queued "Fwd: Acme Q4 Renewal" into forwarded_intake_queue_v1
```

## 4. Client-safe scoped share links (`/share/<token>`)

Account teams and agencies often want to send a customer a live status link without risking cross-client data leaks or exposing internal team notes, `RUBRIC.md` prompts, raw webhook payloads, or server costs. Use `liftoff share-link create` (or `liftoff_trust_dial` with `action: "create_share_link"`) whenever an external client or partner needs a clean, time-bounded read-only briefing scoped strictly to their account.

How `/share/<token>` protects internal data:

- `filterItemsForClientScope` returns only items matching `--client <scope>` and strips `raw` connector payloads, internal `annotations` and team notes, `RUBRIC.md` judging criteria, and infrastructure or token cost figures.
- Only `sha256(rawToken)` is stored in SQLite (`client_share_links_v1`), verified via `crypto.timingSafeEqual`, with a configurable `1` to `90` day expiration (`--ttl`, default `7` days) and instant revocation (`liftoff share-link revoke <shareId>`).
- Responses ship as self-contained HTML with `Referrer-Policy: no-referrer`, `<meta name="robots" content="noindex, nofollow" />`, and zero client-side JavaScript.

**Chat prompt:**

```text
Create a 14-day read-only client share link scoped strictly to Acme Corp so their VP of Operations can view live renewal milestones without seeing internal team notes, rubric rules, or other clients.
```

**CLI commands + sample output:**

```bash
# Issue a client-scoped read-only link (default TTL: 7 days, configurable 1 to 90 days):
npx --yes @tntgrowth/liftoff@latest share-link create \
  --client acme \
  --name "Acme Corp" \
  --ttl 14 \
  --base-url https://retention.company.com

# List active and expired links, or revoke access immediately:
npx --yes @tntgrowth/liftoff@latest share-link list
npx --yes @tntgrowth/liftoff@latest share-link revoke 9f4c2a10b8e1
```

```text
[OK] Issued 14d client-safe scoped share link (shareId: 9f4c2a10b8e1):
  - Client scope: acme (Acme Corp)
  - Stripped:     other clients, internal annotations, RUBRIC.md, raw JSON, cost telemetry
  - Share URL:    https://retention.company.com/share/shr_9f4c2a10b8e1.k8V2mQp9xL4nR7tW1yZ6bC3d
```

## 5. Shared Playbook, View Studio & outbox quarantine

When priorities shift mid-quarter, waiting on an engineer to edit code slows the whole desk down. Use `/team` and `liftoff outbox` so operators can update scoring rules directly while blocking accidental external emails:

- **Shared Playbook (`multiplayer/playbook.json`):** Editors update scoring criteria in the browser with version history, 7-day historical backtesting (`liftoff replay`), and 1-click rollback.
- **Shared View Studio (`/team#view-studio`):** Switch the shared workspace layout between the Triage Table, Kanban Board, or Executive Scorecard with instant version restore.
- **External Client Outbox Quarantine (`liftoff outbox`):** Automatically intercepts outbound emails or messages addressed outside your internal company domain and holds them in `/actions` for human review.

**Chat prompt:**

```text
Check whether sending this renewal update to vp@acmecorp.com triggers the external client outbox quarantine, and stage it in /actions for review first.
```

**CLI command + sample output:**

```bash
npx --yes @tntgrowth/liftoff@latest outbox check \
  --to "vp@acmecorp.com" \
  --subject "Acme Q4 Renewal Milestones" \
  --text "All three onboarding blockers are resolved." \
  --stage
```

```text
[QUARANTINED] External recipient detected (vp@acmecorp.com) -> Staged in /actions for human approval.
```
