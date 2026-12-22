# LiftOff runtime certification

## Choose an installation

For the guided setup, choose a full `liftoff-VERSION-PLATFORM.tar.gz` archive when one is attached to the matching [GitHub release](https://github.com/tntengineering/liftoff/releases). The intended platforms are Linux and macOS on x64 and arm64. A Windows Go executable is a standalone CLI. The full archive includes the Node executable and LiftOff engine used by all four commands. Python also needs `python3` version 3.10 or newer.

1. Download the archive and its `.sha256` file from the same release. In that folder run `shasum -a 256 -c ARCHIVE.tar.gz.sha256` with the actual filename. Stop if verification fails.
2. Extract with `tar -xzf ARCHIVE.tar.gz`. Keep `bin`, `engine` and `release.json` together. Add the extracted `bin` directory to your PATH.
3. Open a new folder for your agent. Choose one command below. Keep the terminal open until you finish setup. Use the same command with `status` to check what is saved and whether a timer is running.

| Command | Execution |
|---|---|
| `liftoff setup` | Included Node engine |
| `liftoff-python setup` | Python launcher and included Node engine |
| `liftoff-go setup` | Go launcher and included Node engine |
| `liftoff-rust setup` | Rust launcher and included Node engine |

Use `capabilities --json` in place of `setup` to inspect your installation. `bundled` identifies features executed by the shared engine. The individual Python wheel, Go binary and Rust binary retain their standalone feature sets. A full archive needs no global Node installation. Model access, cloud provider tools, Git and an authorized GitHub CLI are separate requirements for the tasks that use them.

## Scope and release gates

A standalone CLI and an installation with the full execution engine are different deliverables. Each must report exactly what it can do on that machine. A preview, a command being present, or the exit code of a provisioning script cannot certify production execution.

1. **Release integrity.** Resolve one version before packaging. Match the npm metadata, Python distribution, Rust manifest, Go executable and installed CLI output. Test installations outside the repository. A binary release must identify its source commit and include checksums. Keep the established npm publisher and avoid a second npm publish for binary distribution.
2. **Runtime execution.** Run the actual pipeline from each entry point. Exercise SQLite history, schedule activation, pause and resume, failure recovery and subscription billing defaults. Separate tests that use the local engine from a measured model run.
3. **Cloud lifecycle.** Use the existing cost gates, show plans without creating resources, distinguish a successful provider command from observed deployment evidence, and protect cohosts. Confirm resource identity and scope before destruction. A real lifecycle test needs a designated provider project, a budget and explicit deletion scope.
4. **Autonomous coding.** Apply the same tracked-file, sandbox, approval and secret checks. Verify scoped work on a temporary Git project and retain patch recovery. Only a user-approved repository and explicit push permissions can exercise draft creation. Evaluate live CI against the recorded head.
5. **Setup Studio.** Open the loopback-only wizard from every full installation. Check a first result, reopen saved data, and confirm whether a timer actually exists. Keep credential entry in the local setup flow.
6. **Certification.** Test four installed commands from clean directories. Require a nonzero exit on a missing dependency or failed check. Preserve the standalone suite. Separate offline results from model, provider and GitHub evidence. Publish only the artifacts that passed the installation checks.

## Evidence boundaries

The CI environment must not provision live infrastructure, publish customer data, create test pull requests or charge a model account. Live acceptance uses an explicitly approved environment. Record the commit, package version, platform, observed result and verification time. A failure or missing observation leaves that scenario uncertified.

## How to verify a change

- `node scripts/release-version.mjs` checks the source manifests and version constants. The Python package uses forms such as `0.9.0b14` for `0.9.0-beta.14`. The CLI reports the same version string in every language.
- `node scripts/verify-runtime.mjs --source` exercises the Node source in temporary directories. It does not certify an archive.
- GitHub Actions selects the package version before building. The main workflow can advance the source version if the registry already has that release. Each platform builds its launchers with that version and reuses the tested npm archive.
- `node scripts/verify-runtime.mjs ARCHIVE.tar.gz liftoff.tgz` expects the adjacent checksum, the exact npm tarball, and a checkout at the recorded commit and version. The suite runs without global Node on the launcher's PATH. It checks setup over loopback, SQLite integrity, a live scheduler pause and resume, missing authentication, billing limits, encrypted migration, local removal and scoped patch validation. It also removes the private Node executable from its temporary copy to check that the launchers stop.
- Only main CI can publish the tested npm package. For a binary release, use the matching version tag on the same commit after that workflow succeeds. The release job requires the main run artifacts and checks their commit, version, platform, checksums and npm registry digest. If an artifact has expired, stop release and qualify a new build.

## Live acceptance still required

Use the same scenarios for each entry point and record failures separately from missing evidence.

| Scenario | Required evidence |
|---|---|
| Scheduled AI run | A completed run using an approved model, a persisted result after restart and a second run that reuses the expected history |
| Recovery | An interrupted run, the saved checkpoint and a resumed result without duplicate publication |
| Cloud lifecycle | A dedicated test resource, matching provider ID, observed service states, a completed run, confirmed pause and resume, then provider confirmation of removal. Keep a shared host outside the deletion scope. |
| Coding | A scoped edit in an approved test repository, a retained patch on failure, an authorized draft and the required GitHub checks on the recorded commit |
| Guided onboarding | A first-time user finishes setup, finds their result, and confirms when the next check will run or why the schedule is inactive |
