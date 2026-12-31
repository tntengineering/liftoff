# Run now and pre-run files

The dashboard queues a request in `status/trigger.json`. The watcher reads it, starts the runner and acknowledges the request. An acknowledgement means the runner accepted the request. Check the run history for the outcome. With a configured SSH host or GCE runner, `liftoff run-now` starts the service directly. A successful SSH run alone does not verify the dashboard. With shared storage on a daemon, the command queues a request. If a container uses local storage, use its dashboard or run `liftoff trigger` inside that container.

## Choose how the runner reaches storage

The dashboard and watcher need the same bucket or local data directory. Give each agent its own bucket. Anyone who can open the storage socket can read and change LiftOff objects in that bucket. Use separate hosts for teams that need isolation from one another.

| Storage | Managed VM behavior |
|---|---|
| GCS | Setup installs the storage service automatically. Set `STORAGE_BACKEND=gcs` and match `GCS_BUCKET` to the dashboard. The service needs access to the bucket through the existing machine identity or a supported host credential. |
| S3 or compatible storage | Set `STORAGE_BACKEND=s3`, `S3_BUCKET`, `S3_REGION` and the provider's HTTPS `S3_ENDPOINT`. To isolate authentication, install `/etc/liftoff/<slug>/storage.env` as root with mode `0600` before setup. Put `S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY` there, plus `S3_SESSION_TOKEN` for temporary credentials. Rotate these through your secret manager and restart the storage service after changes. Without this file the existing direct S3 adapter needs credentials in each client. |
| Local | Keep the UI and runner on the same host and data directory. No storage service is required. |
| None | The VM installer disables the trigger watcher. Use the timer or direct service start. |

The standard Cloud Run dashboard uses GCS. A VM configured with local storage cannot see its triggers. Review what will be uploaded before switching an existing local runner to a remote bucket. LiftOff does not grant extra cloud permissions for either helper. Keep host credentials out of the agent environment and repository.

## Prepare data before a run

An administrator can install one executable per agent. The installer starts it through a dedicated non-root service. The program can use the machine identity when the provider makes one available. A different Linux user does not narrow the cloud permissions of that identity. Grant only the access your export needs. For dedicated credentials, configure `LoadCredential=` on the prepare service and read the file from `CREDENTIALS_DIRECTORY`.

1. Write a program that reads approved sources and writes only the files the agent needs to `LIFTOFF_OUTPUT_DIR`. For two warehouse tables, write two files and exit successfully only after both exports finish. Install any required client on the host. The program receives no arguments, prompts or agent environment. It gets a temporary home and a fixed executable search path. Standard output and error are discarded.
2. On the VM, set `slug` to your agent name from `AGENT_SLUG`. Install the reviewed executable from outside the agent checkout.

```sh
sudo install -d -o root -g root -m 0755 /etc/liftoff "/etc/liftoff/$slug"
sudo install -o root -g root -m 0755 ./pre-run "/etc/liftoff/$slug/pre-run"
```

3. Redeploy the managed runner with the updated LiftOff bundle. The shared installer covers GCE and the SSH installers for Azure, Lightsail, DigitalOcean, Hetzner and Linode. On a dedicated GCE runner, redeploying updates the instance startup script. Preserve any local customizations first. If you previously used `ExecStartPre` for the same export, remove that duplicate step when switching.
4. To disable the hook, remove the installed executable and rerun setup. Until then, a missing configured program stops the run.

The hook runs once per pipeline attempt before model sign-in, including scheduled, manual and shadow runs. A retry can repeat the export, so make it safe to repeat. Paused runs, dry runs and mock previews skip it. A program failure, timeout after 60 seconds, empty output directory or invalid file stops the run. Each attempt gets a fresh directory.

Write up to 32 nonempty UTF-8 files totaling at most 8 MiB. Use letters, digits, underscores and hyphens in the name, start with a letter or digit and use `.json`, `.jsonl`, `.csv` or `.txt`. Directories and links are rejected. LiftOff redacts recognized secrets and writes private copies under `runs/<run-id>/inputs-*/`. The workspace prompt points to that directory. The workspace must have permission to read it. Your model may process the contents. Export only approved fields.

To supply pipeline items, write `signals.json` in the [collector's signal format](../src/agent/collector.ts). This reserved file replaces the usual input source for that run. Other filenames leave collection unchanged. Arbitrary table files do not become pipeline items automatically.

## Other container and daemon deployments

A host that supports separate workloads and a shared Unix socket directory can run `node /app/dist/host-runner.js` in a dedicated non-root container for each role. Use distinct identities and directories per agent. Give the helper write access to the socket directory, give the runner only access to connect through the shared group, and keep machine credentials off the runner. Disable the image's web health check for these socket-only processes.

| Helper settings | Runner settings |
|---|---|
| `LIFTOFF_LISTEN_SOCKET` and the GCS or S3 storage settings | Set `LIFTOFF_STORAGE_SOCKET` to the mounted socket path and `STORAGE_BACKEND` to the same backend. |
| A different `LIFTOFF_LISTEN_SOCKET` and `LIFTOFF_PRE_RUN_PROGRAM` pointing to a trusted executable | Set `LIFTOFF_PRE_RUN_SOCKET` to this second socket path. |

Use absolute paths. Protect the executable and its parent directories from agent writes. Start the helpers first. Storage transfers through the socket are limited to 128 MiB per message. A platform that cannot isolate identities or share a Unix socket needs a separate export job or a managed VM for this feature. The installer does not create sidecars on hosted platforms.

## Workspace permissions, timeouts, and sandbox binds on managed VMs

Managed VMs keep `/opt/<slug>` (including `/opt/<slug>/agent/workspace`) owned by `root:root` (`go-w`) by default so an agent run cannot modify host or pre-run scripts stored in the workspace tree. Before dropping privileges to `agent`, `run-agent-vm.sh` and `setup-runner-vm.sh` pre-create only `<workspace>/.memory` and `<workspace>/.cli-scratch` owned by `agent` (unless you explicitly opt in to `AGENT_WORKSPACE_CHOWN=true`). If a container or custom host mounts `<workspace>` read-only, LiftOff skips `.memory` writes when `AGENT_MEMORY_ENABLED=false` and falls back to `AGENT_DATA_DIR` or `/tmp` instead of failing with `EACCES`.

| Setting in `/etc/default/<slug>` or `agent.config.env` | Behavior |
|---|---|
| `AGENT_WORKSPACE_TIMEOUT_MS` | Controls workspace execution timeout (milliseconds such as `14400000`, durations such as `4h` or `90m`, or `0` for unlimited; defaults to `600000` / 10 minutes). `setup-runner-vm.sh` scales `TimeoutStartSec` on `<slug>-run.service` automatically so multi-hour runs are not cut short by `systemd`. |
| `AGENT_CLI_SETTINGS_FILE` | Provider-agnostic settings file/directory or inline JSON mapped automatically to each CLI (`claude --settings`, `GEMINI_CLI_SYSTEM_SETTINGS_PATH`, staged `$CODEX_HOME/config.toml`, `OPENCODE_CONFIG`, Copilot `--config-dir` / `--additional-mcp-config`, `$GROK_HOME/settings.json`, `HERMES_CONFIG`). Per-CLI overrides (`AGENT_<CLI>_SETTINGS_FILE`, including `AGENT_CLAUDE_SETTINGS_FILE`) and multi-CLI JSON envelopes (`{"claude":{...},"gemini":{...},"codex":{...}}`) are also supported. |
| `AGENT_APPROVAL_MODE` & `AGENT_ALLOWED_TOOLS` | Provider-agnostic headless tool permissions (`read-only`, `auto-edit`, or `full-auto` for non-interactive shell/tool execution inside the OS sandbox) and comma-separated tool allow-lists mapped across Claude, Gemini, Codex, Copilot, Grok, Muse, Qwen, and Kiro. |
| `AGENT_CLI_EXTRA_ARGS` | Extra CLI arguments (JSON array or shell tokens, plus per-CLI `AGENT_<CLI>_EXTRA_ARGS`) forwarded to the active CLI binary. |
| `AGENT_SANDBOX_WRITE_DIRS` | Comma- or colon-separated host data directories (for example `/var/lib/my-engine`) bound read-write inside `bwrap` and OpenShell `read_write` policy for deterministic child scripts, **without** passing `--add-dir` to the AI CLI's built-in `Edit`/`Write` tools. |
| `AGENT_CLI_ADD_DIRS` | Comma- or colon-separated directories explicitly exposed to the AI CLI's built-in tools (`--add-dir` on Claude/GLM/Kimi/Codex/Copilot, `--include-directories` on Gemini/Qwen; per-CLI `AGENT_<CLI>_ADD_DIRS` also supported). |
| `AGENT_WORKSPACE_CHOWN` | Defaults to `false` (keeps `/opt/<slug>/agent/workspace` owned by `root:root` with only `.memory` and `.cli-scratch` owned by `agent`). Set `true` only when the entire packaged workspace folder should be mutable by `agent`. |
| `AGENT_WORKSPACE_STORAGE_ACCESS` & `AGENT_WORKSPACE_STORAGE_PREFIXES` | Spawns an ephemeral, secret-scanning Unix socket bridge inside `bwrap` so workspace scripts calling `createStorageAdapter(loadConfig())` save through the host storage service across GCS, S3, Cloudflare R2, and Local without cloud tokens (`none` \| `read-only` \| `publish` \| `scoped` \| `full`; setting `AGENT_WORKSPACE_STORAGE_PREFIXES="latest/,desk/"` auto-enables `scoped` mode while keeping `trust-stage.json`, `trigger.json`, and `reauth/sessions/*` protected). |
| `AGENT_CLI_KEEP_ENV` | Comma-separated allow-list of connector tokens (for example `CLICKUP_API_TOKEN,SLACK_READ_TOKEN`) preserved for workspace collector scripts while keeping metered AI billing keys (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`) and LiftOff control-plane vault/signing keys stripped. |
| `AGENT_WORKSPACE_PROMPT` & `AGENT_WORKSPACE_PROMPT_FILE` | Custom prompt string or prompt file path for `workspace` / `hybrid` runs. In pure `workspace` mode with zero pipeline items, LiftOff runs `AGENTS.md` / `CLAUDE.md` / `GEMINI.md` directly without injecting `"Evaluated Items (0)"`. |
| `GOOGLE_OAUTH_ACCESS_TOKEN_FILE` | File path re-read on every `GcsStorageAdapter` request when rotating short-lived GCS access tokens outside the `LIFTOFF_STORAGE_SOCKET` sidecar. |
| Custom `/etc/default/<slug>` variables | `run-agent-vm.sh` forwards all non-root environment variables from `/etc/default/<slug>` across `sudo -u agent` (and `setup-runner-vm.sh` preserves custom keys on re-provision), so non-secret app variables do not need to be placed in `secrets.env`. |

On GCE and IPv6 cloud VMs, `liftoff-block-metadata` inserts UDP/TCP port `53` `ACCEPT` rules ahead of the `169.254.169.254` `REJECT` rule so `agent` retains VM DNS resolution while HTTP metadata token endpoints remain blocked. Under `bwrap`, `/run` is mounted as an isolated `tmpfs` to hide runtime secrets and host sockets, while `/run/systemd/resolve` (and any `/run/...` symlink target of `/etc/resolv.conf`) is bound back read-only so VM DNS resolution continues to work.

## Verify a rollout

Use an approved test agent. On the VM, check the applicable units with `slug` set as above.

```sh
sudo systemctl is-active liftoff-block-metadata.service
sudo systemctl status "$slug-trigger-watcher.service" "$slug-host-storage.socket"
sudo systemctl status "$slug-host-prepare.socket"
sudo journalctl -u "$slug-trigger-watcher" -u "$slug-host-storage" -u "$slug-host-prepare" -u "$slug-run" -n 60 --no-pager
```

1. Check that the watcher runs as `agent`. Leave the metadata block in place. Socket services start on the first request.
2. Click **Run now** once. Confirm one request is handled and the run reaches a final state. Watch two more polling intervals for repeat submissions or credential errors.
3. For a configured export, verify both file names and freshness in the new run directory. Repeat with a timer run. Check the provider's audit log for the expected identity and source reads.
4. On an isolated test runner, have the program exit unsuccessfully. Verify the run fails before model sign-in and never consumes files from the prior run.
