---
title: Team multiplayer & playbook
description: Collaborate in one live workspace with Editor and Viewer roles, @teammate assignments, a shared Playbook, and 1-click version rollback.
---

<div class="liftoff-themed-diagram">
  <img class="diagram-light" src="/liftoff/assets/dashboard-preview.svg" alt="LiftOff shared team console (/team)" width="1200" height="460" />
  <img class="diagram-dark" src="/liftoff/assets/dashboard-preview-dark.svg" alt="LiftOff shared team console (/team)" width="1200" height="460" />
</div>

Sharing a consumer chat **Artifact** and clicking **Remix / Edit** forks a disconnected personal copy into one person's chat. LiftOff hosts a single shared workspace (`/team`) where human decisions write back to `agent.db` and train tomorrow's scheduled run.

## Roles & access (`/team`)

| Role | Typical members | Capabilities |
|---|---|---|
| **Admin** (`admin`) | Team lead / operator | Invite or remove users, manage backup accounts, add/pause/remove agents, plus all Editor actions. |
| **Editor** (`editor`) | Engineers, ops leads, on-call staff | Claim `@teammate` items, override priorities, approve staged actions, edit the Shared Playbook, customize the Shared View, and trigger runs. |
| **Viewer** (`viewer`) | Leadership, cross-functional partners, clients | Read-only access to live findings, full historical snapshots, and CSV exports with zero extra AI subscription seats. |

## Shared Playbook & View Studio

- **Shared Playbook (`multiplayer/playbook.json`):** Editors update prioritization criteria in plain English right in the browser. Changes take effect on the next run with full version history and 1-click rollback.
- **Shared View Studio (`/team#view-studio`):** Switch the team's home layout between the Triage Table, Kanban Board, or Executive Scorecard (or customize styling) on the single shared URL, with instant version restore.
- **Human-in-the-loop action queue (`/actions`):** Outbound mutations (webhook POSTs, ticket updates) can stage for 1-click human **Approve & Execute** before firing.
