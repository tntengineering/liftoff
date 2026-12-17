---
name: run-now
description: Trigger an immediate run of your agent (in the cloud if deployed, or locally if testing) and summarize the results.
---

# Trigger an Immediate Agent Run

1. Inspect `agent.config.env` (if present) to see whether `GCP_PROJECT_ID` is configured and deployed (`npm run agent:cloud -- status`).
2. **If deployed in Google Cloud:** Run `npm run agent:cloud -- run-now` and summarize what the agent found in plain English, plus share the dashboard link.
3. **If not deployed to the cloud yet:** Run `npm run agent:run` locally and summarize the evaluated items and report location in plain English.
