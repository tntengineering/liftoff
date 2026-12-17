---
name: learn
description: >-
  Teach your cloud agent a new permanent rule in plain English, review/approve
  self-improvement rule proposals, or compact its cross-run memory.
---

# Agent Memory & Self-Improvement (`/learn`)

1. If the user gave a specific correction or rule in plain English (for example: *"Always treat billing webhook retries over 3% as critical"*):
   - Run:
     ```bash
     node --experimental-strip-types src/cli.ts learn --rule "<their rule in crisp imperative English>"
     ```
   - This saves the rule into `agent.db` as an **Active Learned Rule** and syncs it to cloud storage so the cloud runner uses it automatically on every future run!
2. If the user asked to review or generate improvements from recent overrides:
   - Run `node --experimental-strip-types src/cli.ts learn` to synthesize proposed rules from recent human overrides, and let them review/approve in chat or on `/memory` in their dashboard.
3. If the user asked to compact long-term memory:
   - Run `node --experimental-strip-types src/cli.ts compact`.
