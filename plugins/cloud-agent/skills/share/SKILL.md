---
name: share
description: Invite a teammate, executive, or client by email as an Editor or Viewer on your shared dashboard (or remove access).
---

# Share Multiplayer Workspace Access (`/share`)

> **Tip for Non-Technical Users:** Teammates can also be invited in **1 click right inside the web browser** on the **`Team & Playbook` (`/team`)** tab—choosing **Editor** (can assign items, teach rules, and edit the shared playbook) or **Viewer** (clean read-only view for execs/clients with zero AI subscription seat required)!

If the user asks to share or revoke access in chat:
1. Ask which email address they'd like to invite (and whether they should be a **Viewer** or **Editor**) if not already stated.
2. Run `npm run agent:cloud -- share <email>` quietly (or `revoke <email>` to remove Google Sign-In IAP access on GCP).
3. Confirm in one friendly sentence with their live dashboard URL and mention they can adjust **Editor vs. Viewer** roles anytime on the **`Team & Playbook`** tab!
