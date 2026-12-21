---
name: status
description: Check the health, schedule, recent runs, watchdog alerts, token telemetry, and live dashboard link of your cloud agent in plain English.
---

# Check Agent Status, Logs & Telemetry (`/status`)

1. Run `npx --yes @tntgrowth/liftoff@latest doctor` and `npx --yes @tntgrowth/liftoff@latest status` (plus `npx --yes @tntgrowth/liftoff@latest logs` if the last run failed or held).
2. Summarize in 3 to 4 plain-English bullet points:
   - Whether the cloud runner is online, healthy, or paused
   - The active schedule (for example `Tue,Thu 00:15 America/New_York` or `always-on`) and active AI seat/failover chain
   - Recent run outcome, token telemetry (`liftoff telemetry status`), and clickable dashboard URL (if `UI_ENABLED=true`)
   - Any Watchdog warning or 1-tap `/reauth` action needed, offering to fix it automatically.
