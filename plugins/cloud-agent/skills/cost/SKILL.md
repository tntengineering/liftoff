---
name: cost
description: >-
  Check current monthly run-rate, month-to-date infrastructure spend, co-hosted server sharing,
  and estimated AI API token savings across ANY deployment platform (GCP, DigitalOcean, Hetzner,
  AWS Lightsail, Linode, Cloudflare, Fly.io, Render, Railway, Docker, or Local).
---

# Cross-Platform Infrastructure & Subscription Cost Meter (`/cost`)

> **Non-Technical Concierge Rule:** **Run the command below quietly yourself—NEVER ask the user to type `npm run ...` or `--fleet --live` in a terminal!** If the current folder doesn't have `src/cli.ts`, check `~/CloudAgents/*` automatically so the user can ask from *any* folder. Also remind them they can view costs visually anytime in the **Agents & Cost** tab (`/agents`) of their web dashboard!

Whenever the user asks *"What does this cost right now?"*, *"How much am I spending on infra?"*, or invokes `/cost`:

1. Run the cross-platform cost estimator across their fleet with live cloud/SSH probing enabled:
   ```bash
   npm run --silent agent:cost -- --fleet --live
   ```
   *(Use `--json` as well if you want structured fields to summarize conversationally.)*
2. Present a clear, plain-English summary covering:
   - **AI Token / Model Billing:** Confirm whether it is **`$0.00 / month`** (covered by their existing flat-rate Claude, ChatGPT Codex, or Google Gemini subscription with pay-per-token API keys stripped) and highlight their **estimated API token savings** this month if they have completed runs!
   - **Infrastructure Run-Rate & Month-to-Date Spend:** State the exact platform detected (e.g., GCP `e2-micro` Always-Free Tier `$0.00/mo` vs `$6.11/mo` standard list, stopped/paused VM `$0.00/mo` compute, DigitalOcean `$6.00/mo` Droplet, Hetzner `~$4.50/mo`, AWS Lightsail `$5.00/mo`, Cloudflare R2 Free Tier `$0.00/mo`, Fly.io, or Docker `$0.00/mo`).
   - **Multi-Agent Co-Hosting Savings:** If multiple agents share the same VPS or VM, point out that the server cost is counted **once** and adding another agent via `/agents` (`--share-host`) adds **`$0.00/mo`** in extra infrastructure!
   - **Actionable Cost Tips:** Share any `savingTips` returned by the report (for example, pausing an idle GCP agent to drop compute to `$0/mo`, switching S3 sync to Cloudflare R2 Free Tier, or setting `INFRA_MONTHLY_COST_USD` in `agent.config.env` if they have a custom server discount).
