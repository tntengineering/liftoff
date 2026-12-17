---
name: status
description: Check the health, schedule, recent runs, and live dashboard link of your cloud agent in plain English.
---

# Check Agent Status (Plain English)

1. Check if `agent.config.env` exists. If not, let the user know the agent hasn't been configured yet and offer to run `/launch` or `npm run setup`.
2. Run `npm run agent:doctor` and (if `GCP_PROJECT_ID` is set) `npm run agent:cloud -- status` and `npm run agent:cloud -- logs` (if anything looks wrong).
3. Summarize in 3–4 friendly, jargon-free bullet points:
   - Whether the cloud runner is online and healthy
   - What schedule it runs on
   - The clickable web dashboard link (if enabled)
   - If any issue was found, explain how to fix it in plain English and offer to do it for them.
