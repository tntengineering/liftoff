# What ran on this VM?

Run `liftoff evidence` on the host where the Node runner or dashboard runs. The command reads local records. It makes no provider requests, starts no jobs and changes no permissions.

For the standard VM runner, use the agent account and the same data directory as the service. Replace `<agent-slug>` with the deployed agent's identifier. If the service sets `AGENT_DATA_DIR`, use that directory instead.

```sh
liftoff evidence --dir "/var/lib/<agent-slug>/data" --json
```

Repeat for each VM and each separate dashboard. A laptop reports its own observations. The same applies to a separate host that manages the vault. Keep their records separate.

## Read the results

Every field has its own timestamp. `unobserved` means there is no local record. `unreadable` means LiftOff could not validate or read one. Neither means a control passed or failed. A process may have stopped or changed since its last observation.

| Field | What LiftOff observed |
| --- | --- |
| `trust` | The runner resolved the shared trust setting. Approval permits internal digests. Shadow holds actions and digests. Model requests can still occur. |
| `sandboxLaunch`, `workspaceLaunch` | A child process started with the recorded driver and workspace mode. A wrapper can still exit before a task succeeds. Confirm kernel enforcement separately. |
| `runnerEgress` | Whether the runner saw a host list in its environment. |
| `outboundCheck`, `privateNetworks`, `loopback` | Settings used during the most recent observed application URL check. A request can override defaults. These fields say nothing about other programs or the VM firewall. |
| `dashboardListener`, `dashboardAuthMode`, `dashboardAdminList` | The server bound to loopback or another address, with the specified authentication mode and an empty or configured administrator list. Confirm public reachability and proxy access policy separately. |
| `dashboardSignIn`, `dashboardRole` | Authentication method and role accepted by the dashboard. A method or role change refreshes these fields. They record no identity. |
| `vaultUnlock`, `vaultWrite`, `vaultKeyRotation`, `vaultRemoval` | The local key source during a runner vault unlock, save, re-encryption or removal. Rotating a vault key leaves provider credentials unchanged. Removing a local entry does not revoke a credential at its issuer. |
| `syncCommand`, `syncLocalFiles`, `simulatedSync` | A provider command completed, Docker files were prepared locally, or an injected runner simulated a command. None proves current access. A preview reports its result without writing an observation. |

LiftOff keeps the latest recorded value of each field in `control-evidence/` under the data directory, outside the shared SQLite database. Runner observations exclude dry runs, mock agents and injected executors. Setup sessions do not record dashboard controls. A regular dashboard can run alongside a simulated agent.

The scope ID hashes the host name and absolute data directory. It helps match reports, but two machines with identical names and paths can share a scope. The files are local and replaceable. Keep authoritative VM identifiers and the evidence history in your independent review record. Compare timestamps with the last deployment before relying on them.

## Check cloud permissions and credentials

Ask a reviewer with independent read access to use the provider's existing inventory and change records. For each VM and credential set, retain the following in the team's restricted evidence store.

1. Record the provider, account or project, VM identifier, workload identity and review time. Compare effective grants with the operations this agent needs. Include inherited grants.
2. Check the active sandbox, network rules, dashboard and administrative access against the intended policy. Leave anything the reviewer cannot substantiate as `unknown`.
3. Identify the key custodian, storage mechanism, authorized readers and credential version. Record the issuer's rotation and revocation events separately. Keep dates empty when no event is documented. Never include key material or tokens.
4. Save a SHA-256 digest of the supporting record. Ask the reviewer to sign the review below using their existing signing service. Keep the signing key off the VM.

### Load a signed review

Use a UTF-8 JSON object with the following fields. Use UTC timestamps in the exact format produced by JavaScript `Date.toISOString()`, including milliseconds.

| Field | Required value |
| --- | --- |
| `version` | The number `1` |
| `scopeId` | Exact value from the target's `liftoff evidence --json` |
| `provider` | One of `aws`, `azure`, `cloudflare`, `digitalocean`, `docker`, `fly`, `gcp`, `hetzner`, `linode`, `railway`, `render`, `ssh` |
| `recordSha256` | The 64 lowercase hexadecimal characters of the supporting record's SHA-256 digest |
| `reviewedAt`, `expiresAt` | When the review took place and when it expires |
| `sandbox`, `network`, `access`, `permissions` | Each independently assessed as `confirmed`, `needs-review` or `unknown` |
| `keyCustody` | `provider-managed`, `customer-managed` or `unknown` |
| `rotatedAt`, `revokedAt` | Issuer event times at or before the review, or JSON `null` for missing evidence |

Use a detached, raw 64-byte Ed25519 signature over the exact file bytes. Store it alongside the file as `review.json.sig`. Obtain the reviewer's PEM public key from an independently trusted source. Verify the signer fingerprint against that source.

```sh
liftoff evidence --dir "/var/lib/<agent-slug>/data" \
  --review review.json --review-key reviewer.pub --json
```

A missing review appears as `signedReview: null`. An invalid signature, different scope or expired review causes a nonzero exit. A valid signature authenticates the review against the supplied key. The command does not fetch provider records, compare the supporting document or establish who owns the key. Compare `recordSha256` with the retained record and check each decision. A successful command can contain `needs-review` or `unknown`.

Request a new review when access, workload identity, key custody or policy changes. `laterLocalChanges` lists local vault changes and sync activity since review. Changes made directly at the provider require independent follow-up.
