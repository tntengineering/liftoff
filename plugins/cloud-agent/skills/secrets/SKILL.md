---
name: secrets
description: Safely add or rotate an external tool API key in LiftOff's zero-.env AES-256-GCM Vault and sync to any cloud platform (Cloudflare, AWS, GCP, Azure, DigitalOcean, Linode, Hetzner, Fly, SSH, Docker, Render, Railway).
---

# Safely Add or Rotate External Tool Keys Across Any Cloud

1. Ask which external service key they want to connect (e.g., Slack, ClickUp, Linear, GitHub, HubSpot, BigQuery, Snowflake) if not already stated, and determine a clean uppercase name like `SLACK_READ_TOKEN`.
2. **Security rule:** Never write raw secret values into `.env` files, tracked files, or Git commits!
   - Instruct the user (or open a hidden prompt in terminal) to run:
     ```bash
     read -r -s -p "Paste key: " VAL && echo "" && printf '%s' "$VAL" | npx --yes @tntgrowth/liftoff vault set SLACK_READ_TOKEN --sync && unset VAL
     ```
   - To target a specific cloud platform explicitly (`cloudflare`, `aws`, `gcp`, `azure`, `digitalocean`, `linode`, `hetzner`, `fly`, `ssh`, `docker`, `render`, or `railway`), pass `-c <cloud>`:
     ```bash
     npx --yes @tntgrowth/liftoff vault sync -c cloudflare
     ```
   - Locally, the 256-bit master key is stored in macOS Keychain, Linux Secret Service, or `~/.config/liftoff/keys/<slug>.key` (`0600` outside the repo). In the cloud, LiftOff provisions each provider's `$0.00/mo` native encrypted store (Cloudflare KMS Worker/Container Secrets, AWS SSM SecureString, Google Secret Manager, Azure Key Vault or Ubuntu `systemd-creds`, Fly Secrets, Linux `systemd-creds` kernel `ramfs`, Docker `/run/secrets`, Render, or Railway) over `stdin` with zero plaintext `.env` files on disk.
3. Offer to commit and push the encrypted `agent/secrets.vault.enc` ciphertext or updated `agent.config.env` reference if changed.
