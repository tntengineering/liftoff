---
name: handoff
description: >-
  Generate a formatted VM Handoff Summary Card + copy-paste prompt (`liftoff handoff`),
  scan and install third-party SKILL.md bundles (`liftoff skills add <owner/repo>`), or
  export a shareable Claude + OpenAI Codex remote connector plugin (`liftoff plugin export`)
  for teammates.
---

# VM Handoff Cards, Verified Third-Party Skills & Team Connector Plugins (`/handoff`)

Run these helpers on the user's behalf and return clean, copyable results:

1. **Formatted Cloud VM Handoff Card (for GitHub Actions, CI, or Secondary Repos):**
   - Call `liftoff_vm_handoff` (or run `npx --yes @tntgrowth/liftoff@latest handoff --save [--repo owner/repo]`).
   - Always output the complete Handoff Summary Card (`VM_NAME`, `GCP_PROJECT_ID`, `GCP_PROJECT_NUMBER`, `GCP_ZONE`, OS user `agent`, Secret Manager secret names, and installed toolpack binaries) inside a fenced code block so users in **Claude Code Desktop** or **OpenAI Codex Desktop** can paste it straight into another repository's agent.

2. **Scan & Install Third-Party `SKILL.md` Bundles (`npx skills add` Compatible):**
   - Audit before installing (blocks prompt injection, Trojan Unicode, secret exfiltration, cloud metadata SSRF, and RCE pipes):
     ```bash
     npx --yes @tntgrowth/liftoff@latest skills add <owner/repo> --sync-vm
     ```

3. **Export a 1-Click Remote Connector Plugin for Teammates (Claude + Codex + ChatGPT):**
   - Once an agent or Team Brain is live at `https://<agent-domain>`, generate a distributable plugin bundle wired to `https://<agent-domain>/mcp`:
     ```bash
     npx --yes @tntgrowth/liftoff@latest plugin export --url https://<agent-domain> --out ./release/team-desk-plugin
     ```
   - Or connect a local machine directly with `npx --yes @tntgrowth/liftoff@latest join https://<agent-domain>/mcp`.
