---
name: share
description: Invite a teammate's email address to view your private Google Sign-In agent dashboard (or remove access).
---

# Share Dashboard Access With a Teammate

1. If the user didn't include an email address in their message, ask: *"Which Google / work email address would you like to give dashboard access to?"*
2. Run `npm run agent:cloud -- share <email>` (or `revoke <email>` if they asked to remove someone).
3. If they also want that teammate to be able to click **"Trigger Run Now"** or save overrides inside the dashboard, add the email to `UI_ADMIN_EMAILS` in `agent.config.env` and run `npm run agent:cloud -- deploy` so Cloud Run updates directly (zero GitHub needed!).
4. Confirm in one friendly sentence with the dashboard link they can send to their teammate!
