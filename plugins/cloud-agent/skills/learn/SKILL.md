---
name: learn
description: >-
  Teach your cloud agent a permanent playbook rule, run Golden Regression evaluations
  (`liftoff eval`), or compact cross-run SQLite memory.
---

# Agent Playbook Rules, Golden Evals & Memory Compaction (`/learn`)

1. **Save a New Permanent Rule:**
   ```bash
   npx --yes @tntgrowth/liftoff@latest learn --rule "<crisp imperative rule>"
   ```
2. **Verify Rubric Changes Against Golden Regression Cases (`liftoff eval`):**
   - Run `npx --yes @tntgrowth/liftoff@latest eval run` to make sure new `RUBRIC.md` edits do not regress previously overridden or dismissed items.
3. **Review Rule Proposals or Compact Memory:**
   - Run `npx --yes @tntgrowth/liftoff@latest learn` to synthesize proposed rules from human overrides, or `npx --yes @tntgrowth/liftoff@latest compact` to compact older memory entries.
