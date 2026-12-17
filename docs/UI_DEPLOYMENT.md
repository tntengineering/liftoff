# Optional UI Deployment Guide (GCP Cloud Run, Anywhere Else, or Disabled)

The runner and the UI are **strictly decoupled** through object storage (`db/agent.db`, `annotations/*.json`, `status/pipeline.json`, `status/trigger.json`, and `latest/data.json`). The UI holds **zero external API secrets** and **zero LLM credentials**.

Choose whichever UI topology fits your project:

---

## Option 1: Headless Runner Only (No UI)

If your agent sends Slack/email digests, opens GitHub PRs, or updates an external tool directly and needs no web dashboard:

1. Set `UI_ENABLED="false"` in `agent.config.env`.
2. Provision GCP without Cloud Run or IAP:
   ```bash
   ./deploy/provision-gcp.sh --no-ui
   ```
3. Set GitHub Actions repository variable `UI_ENABLED=false` so `.github/workflows/deploy.yml` only builds and pushes the runner artifact image.

---

## Option 2: GCP Cloud Run + Google Cloud IAP (Turnkey Default)

1. Keep `UI_ENABLED="true"`, `STORAGE_BACKEND="gcs"`, and `GCP_ENABLE_IAP="true"` in `agent.config.env`.
2. Run `./deploy/provision-gcp.sh`.
3. Cloud Run runs `node /app/dist/cli.js serve` (`256Mi` RAM, scales to zero when idle) behind Google Sign-In via IAP (`X-Goog-Authenticated-User-Email`).

---

## Option 3: Deploy the Built-In UI Container Anywhere (Fly.io, Render, Railway, VPS)

Using the zero-SDK S3/R2 adapter (`src/storage/s3.ts`), neither the runner nor the UI is locked into GCP:

1. Create an **S3-compatible bucket** (e.g., **Cloudflare R2** free tier, **AWS S3**, **Fly.io Tigris**, or **Backblaze B2**).
2. Configure both your runner VM and your UI container host with:
   ```ini
   STORAGE_BACKEND=s3
   S3_ENDPOINT=https://<account-id>.r2.cloudflarestorage.com
   S3_REGION=auto
   S3_BUCKET=my-agent-state
   S3_ACCESS_KEY_ID=...
   S3_SECRET_ACCESS_KEY=...
   ```
3. Secure the UI using either **Cloudflare Zero Trust Access** or **Token Auth**:
   - **Behind Cloudflare Access:** set `UI_AUTH_MODE=cloudflare-access` and `UI_ADMIN_EMAILS=you@yourdomain.com`.
   - **Token / Basic Auth:** set `UI_AUTH_MODE=token` and `UI_AUTH_TOKEN=<strong-random-secret>` (prompts browsers via HTTP Basic Auth and accepts `Authorization: Bearer <token>` for API requests).
4. Deploy the root [`Dockerfile`](../Dockerfile) directly to Fly.io (`fly launch`), Render, Railway, Coolify, or any Docker host.

---

## Option 4: Custom Frontend on Vercel / Next.js / Cloudflare Pages

If you want to build a bespoke React, Next.js, Astro, or SvelteKit frontend on Vercel or Cloudflare Pages:

1. **Via the Built-In JSON API:**
   - Set `UI_AUTH_MODE=token`, `UI_AUTH_TOKEN=<secret>`, and `UI_CORS_ORIGIN=https://your-frontend.vercel.app` on `agent-starter serve`.
   - Fetch from your frontend server routes or client:
     - `GET /api/status` — live runner state, storage generation, and latest run summary
     - `GET /api/runs` — recent run history
     - `GET /api/runs/:runId` — full evaluated items for a run
     - `POST /trigger` — queue an immediate run on the VM
     - `POST /annotations` — submit JSON operator overrides/notes
2. **Or Directly From Object Storage:**
   - Every completed run publishes `latest/data.json` and `latest/report.html` to your GCS or S3/R2 bucket, which a Next.js / Cloudflare Worker route can read directly with read-only bucket credentials.
