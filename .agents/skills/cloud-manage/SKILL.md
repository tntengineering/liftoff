---
name: cloud-manage
description: >-
  Day-2 plain-English operations for a deployed cloud agent: check status/logs,
  trigger an immediate cloud run, invite/remove teammates on the dashboard,
  change the schedule, or store external API secrets safely.
---

# Cloud Agent Management Skill

Use the built-in CLI helpers in `src/cli.ts` so the user never has to run cloud console commands manually:

- **Check health & live URL:** `npm run agent:doctor` and `npm run agent:cloud -- status`
- **Read recent cloud logs:** `npm run agent:cloud -- logs`
- **Trigger immediate cloud run:** `npm run agent:cloud -- run-now`
- **Invite teammate to Google Sign-In dashboard:** `npm run agent:cloud -- share <email>`
- **Remove teammate from dashboard:** `npm run agent:cloud -- revoke <email>`
- **Update schedule in plain English:** Update `AGENT_SCHEDULE` and `AGENT_SCHEDULE_ONCALENDAR` (via `node --experimental-strip-types src/cli.ts resolve-schedule --schedule "<phrase>" --timezone "<tz>"`) in `agent.config.env`, then commit & push `main`.
- **Store external secret safely:** Guide the user to pipe via hidden input into `npm run --silent agent:cloud -- add-secret <ENV_NAME>` (never write secret values into tracked files).
