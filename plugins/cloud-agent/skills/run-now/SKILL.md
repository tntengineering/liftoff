---
name: run-now
description: Trigger an immediate cloud or local run of your agent (`liftoff run-now`) and summarize the findings.
---

# Trigger an Immediate Agent Run (`/run-now`)

1. Check whether the agent is deployed in the cloud (`npx --yes @tntgrowth/liftoff@latest status`).
2. **If deployed in the cloud:** Run `npx --yes @tntgrowth/liftoff@latest run-now` and summarize the completed run, staged `/actions` (if any), and live dashboard link.
3. **If local only:** Run `npx --yes @tntgrowth/liftoff@latest run` locally and summarize the evaluated items in plain English.
