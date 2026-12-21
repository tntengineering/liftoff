# Launch Your 24/7 Cloud Agent in 3 Clicks

<walkthrough-Metadata>
  <walkthrough-tutorial-duration duration="5"></walkthrough-tutorial-duration>
</walkthrough-Metadata>

Welcome! This interactive guide sets up your private, 24/7 LiftOff cloud agent directly inside your browser. You do not need to install anything on your laptop, create developer API keys, or keep this browser tab open once setup finishes.

Click **Start** (or run the 3 steps below) to go live in about 5 minutes.

## Step 1: Start Your $0.00/mo Always-Free VM in Autopilot Mode

Select your Google Cloud project if prompted:

<walkthrough-project-setup billing="true"></walkthrough-project-setup>

Click the **Copy to Cloud Shell** button on the command below and press **Enter**. This enables **Autopilot Mode** (including token-saver compression, human approval staging, and `22:00-07:00` quiet hours) and provisions an Always-Free `e2-micro` VM (`$0.00/mo` within Google Cloud Free Tier limits):

```bash
npx --yes @tntgrowth/liftoff@latest autopilot enable && npx --yes @tntgrowth/liftoff@latest deploy -c gcp
```

When it finishes, your terminal prints your live HTTPS agent address (`https://<vm-host>/mcp`). Keep that link handy for Step 3.

## Step 2: Connect Slack, Google Ads, or Workspace MCPs

Connect the apps you want your agent to watch or report to. Your sign-in tokens are stored encrypted with `0600` permissions on your VM and are never exposed in chat transcripts.

Pick the app you want to connect and click **Copy to Cloud Shell**:

### Connect Slack (Digests and Approvals)

```bash
npx --yes @tntgrowth/liftoff@latest connect slack
```

### Connect Google Ads (Spend Pacing and CPA Guard)

```bash
npx --yes @tntgrowth/liftoff@latest connect google-ads --mcp
```

### Connect Notion or Linear (Workspace MCP)

```bash
npx --yes @tntgrowth/liftoff@latest connect notion --mcp
```

## Step 3: Add Your `/mcp` Link to `claude.ai`, ChatGPT, or Local Coding Agents

Print your live remote MCP connector address if you have not copied it yet:

```bash
npx --yes @tntgrowth/liftoff@latest status
```

To auto-register your cloud agent in local coding tools (Claude Code, Codex CLI, Gemini CLI):

```bash
npx --yes @tntgrowth/liftoff@latest install-mcp --url https://<vm-host>/mcp
```

Or connect your agent directly inside `claude.ai` or ChatGPT:

1. Open **claude.ai -> Settings -> Connectors** (or **ChatGPT -> Settings -> Connectors**).
2. Click **Add custom connector** and paste your `https://<vm-host>/mcp` URL.
3. Complete the quick browser sign-in prompt.

<walkthrough-conclusion-trophy></walkthrough-conclusion-trophy>

**You are all set!** Close this Google Cloud Shell tab whenever you are ready. Your Always-Free VM continues running 24/7 on its own schedule and answers live inside `claude.ai`, ChatGPT, and the Claude mobile app.
