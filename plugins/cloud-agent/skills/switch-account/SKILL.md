---
name: switch-account
description: >-
  Switch which subscription account powers your cloud agent (for example, moving
  from a personal account to a company Team account) OR switch AI providers between
  Claude, ChatGPT Codex, and Google Gemini.
---

# Switch Subscription Account or AI Provider

You are helping a non-technical or technical user switch either:
- **Which account** powers their cloud agent (e.g., personal `@gmail.com` -> company `@company.com` Team seat), OR
- **Which AI subscription** powers their cloud agent (**Claude**, **ChatGPT Codex**, or **Google Gemini**).

## Procedure

1. If the user hasn't already said which provider they want to use (**Claude**, **ChatGPT Codex**, or **Google Gemini**), ask in one short question:
   > *"Would you like to sign into a different account on your current provider, or switch between **Claude**, **ChatGPT Codex**, and **Google Gemini**?"*
2. Reassure them in 1 sentence:
   > *"Your personal login on this computer won't be overwritten, and pay-per-token API keys remain blocked so this strictly uses the flat-rate subscription you sign into."*
3. Run or guide them to run:
   ```bash
   npm run agent:cloud -- switch-account <claude|codex|gemini>
   ```
   *(Under the hood, this runs `./deploy/connect-subscription.sh --switch --cli <provider>`, opens their normal web browser to choose the new account, stores the token encrypted in GCP Secret Manager / updates the cloud VM, and immediately activates the new subscription!)*
4. Offer to run `/run-now` afterward to verify a live run on the newly connected account!
