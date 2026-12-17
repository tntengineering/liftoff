---
name: secrets
description: Safely add or rotate an external tool API key (Slack, Linear, ClickUp, GitHub, etc.) in Google Secret Manager without exposing it in Git.
---

# Safely Add or Rotate External Tool Keys

1. Ask which external service key they want to connect (e.g., Slack, ClickUp, Linear, GitHub, HubSpot) if not already stated, and determine a clean uppercase name like `SLACK_READ_TOKEN`.
2. **Security rule:** Never write raw secret values into tracked files or Git commits!
   - Instruct the user (or open a hidden prompt in terminal) to run:
     ```bash
     read -r -s -p "Paste key: " VAL && echo "" && printf '%s' "$VAL" | npm run --silent agent:cloud -- add-secret SLACK_READ_TOKEN && unset VAL
     ```
   - This stores the secret directly in Google Cloud Secret Manager (`0600` RAM-only `tmpfs` during runs) and records only the safe secret *name* in `agent.config.env`!
3. Offer to commit and push the updated `agent.config.env` reference if changed.
