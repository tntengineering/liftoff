---
name: cloud-migrate
description: >-
  Migrate an existing GitHub repository or laptop script (Python, Node, Go, Rust, or AI CLI
  workflow) into an unattended LiftOff cloud agent with plain-code data pulls, silent shadow
  runs, side-by-side baseline comparisons, multi-seat usage failover, encrypted vault secrets,
  owner watchdog alerts, and a hosted team desk.
---

# Migrate an Existing Repo or Laptop Agent to the Cloud

Follow `plugins/cloud-agent/skills/migrate-repo/SKILL.md` to guide the user one plain-English question at a time:
1. Scaffold safely (`liftoff bootstrap`) and import code (`liftoff import`, skipping `.env` files).
2. Keep data pulls in plain Python/Node/SQL connectors so the subscription AI CLI only scores and writes.
3. Start in silent shadow mode (`--no-alerts`) with side-by-side baseline diffing and `liftoff eval` checks.
4. Configure `liftoff vault`, `liftoff accounts chain` multi-seat failover, and owner-only `liftoff watchdog` alerts.
5. Deploy on their schedule (`liftoff deploy`), host any `.html`/`.jsx` desk on `/team`, and provide the cutover checklist.
