import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import type { AgentConfig } from "../config.ts";
import { runWorkspaceTask, type SubscriptionCliExecutor } from "../cli-runner/index.ts";
import { scanForLeakedSecrets, scrubSecrets } from "../security/redact.ts";
import { assertNotInEmergencyLockdown } from "../security/defense-layers.ts";
import { createStorageAdapter } from "../storage/index.ts";
import { checkNames, reviewChecks } from "./code-checks.ts";
import { loadSharedTrustDialState } from "./trust-dial.ts";

interface Task {
  project: string;
  files: string[];
  task: string;
  edits: boolean;
  output: "local" | "branch" | "draft";
  repo?: string;
  checks: string[];
  required: string[];
}

const settings = (config: AgentConfig) => path.join(config.dataDir, "code-task.json");
const limit = 512 * 1024;

function run(cwd: string, file: string, args: string[], input?: string) {
  try {
    return execFileSync(file, args, {
      cwd, input, encoding: "utf8", maxBuffer: limit * 2, timeout: 60_000, stdio: "pipe",
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GH_PROMPT_DISABLED: "1" },
    });
  } catch {
    throw new Error(file + " " + args[0] + " failed. Check the project, local permissions and command output before retrying.");
  }
}

function git(dir: string, ...args: string[]) {
  return run(dir, "git", args).trim();
}

function validate(value: unknown): Task {
  if (!value || typeof value !== "object" ||
      !("project" in value) || typeof value.project !== "string" || !path.isAbsolute(value.project) ||
      !("task" in value) || typeof value.task !== "string" || !value.task.trim() || value.task.length > 2000 ||
      !("files" in value) || !Array.isArray(value.files) || !value.files.length || value.files.length > 20 ||
      !("edits" in value) || typeof value.edits !== "boolean" ||
      !("output" in value) || !["local", "branch", "draft"].some(v => v === value.output)) {
    throw new Error("Choose a Git project, a task, 1 to 20 tracked files and local, branch or draft output.");
  }
  const files: string[] = [];
  for (const name of value.files) {
    if (typeof name !== "string" || !/^[\w][\w./-]{0,220}$/.test(name) || name.split("/").some(part => !part || part.startsWith(".")) ||
        /(?:^|\/)(?:agent\.config\.env|node_modules|id_rsa|id_ed25519)(?:\/|$)|\.(?:key|env|pem|p12|db)$/i.test(name) || files.includes(name)) {
      throw new Error("Use unique, relative filenames. Hidden files, credentials and dependencies are excluded.");
    }
    files.push(name);
  }
  const output = value.output;
  if (output !== "local" && output !== "branch" && output !== "draft") throw new Error("Invalid output.");
  if (!value.edits && output !== "local") throw new Error("Branches and drafts require --allow-edits.");
  const repo = "repo" in value && typeof value.repo === "string" ? value.repo : undefined;
  if (output === "draft" && (!repo || !/^[\w-]+\/[\w.-]+$/.test(repo) || !("allowPush" in value && value.allowPush === true))) {
    throw new Error("Draft PRs require --repo OWNER/NAME and --allow-push.");
  }
  if (scanForLeakedSecrets(value.task).length) throw new Error("Remove credentials from the task.");
  const checks = checkNames("checks" in value ? value.checks : undefined, true);
  const required = checkNames("required" in value ? value.required : undefined);
  if (required.length && output !== "draft") throw new Error("--require-check needs a draft PR. Choose --output draft.");
  return { project: value.project, task: value.task, files, edits: value.edits, output, repo, checks, required };
}

export function loadCodeTask(config: AgentConfig) {
  if (!fs.existsSync(settings(config))) return;
  if (config.mode !== "workspace" && config.mode !== "hybrid") throw new Error("Choose workspace or hybrid mode, or disable the code task.");
  return validate(JSON.parse(fs.readFileSync(settings(config), "utf8")));
}

function projectHead(task: Task) {
  const root = fs.realpathSync(task.project);
  if (fs.realpathSync(git(root, "rev-parse", "--show-toplevel")) !== root || git(root, "status", "--porcelain")) {
    throw new Error("Choose a clean project root. Save or set aside your other work first.");
  }
  if (task.output === "draft") {
    const origin = git(root, "remote", "get-url", "--push", "--all", "origin").replace(/\.git$/, "");
    if (origin !== "https://github.com/" + task.repo && origin !== "git@github.com:" + task.repo) throw new Error("The push destination must match the approved GitHub repository.");
  }
  return git(root, "rev-parse", "--verify", "HEAD");
}

function sources(task: Task, base: string) {
  let bytes = 0;
  return task.files.map(file => {
    const entry = git(task.project, "ls-tree", base, "--", file);
    if (!/^100(644|755) blob /.test(entry)) throw new Error("Select a tracked regular file. Check " + file);
    const text = run(task.project, "git", ["show", base + ":" + file]);
    bytes += Buffer.byteLength(text);
    if (bytes > limit || text.includes("\0") || text.includes("\ufffd") || scanForLeakedSecrets(text).length) {
      throw new Error("Select small text files without credentials. Check " + file);
    }
    return { file, text };
  });
}

function save(file: string, content: string) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, content, { flag: "wx", mode: 0o600 });
}

function reviewPath(config: AgentConfig, id: string) {
  if (!/^[A-Za-z0-9][\w.-]{0,127}$/.test(id)) throw new Error("Invalid run ID.");
  return path.join(config.runsDir, id, "code-review");
}

export function handleCodeTask(config: AgentConfig, args: string[]) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: {
    check: { type: "string", multiple: true }, "require-check": { type: "string", multiple: true }, ci: { type: "boolean" },
    patch: { type: "string" }, project: { type: "string" }, file: { type: "string", multiple: true }, task: { type: "string" },
    output: { type: "string" }, repo: { type: "string" }, "allow-edits": { type: "boolean" }, "allow-push": { type: "boolean" },
  } });
  const [action, id] = positionals;
  if (values.ci && action !== "review") throw new Error("Use --ci with liftoff code-task review.");
  if (values.patch && action !== "check") throw new Error("Use --patch with liftoff code-task check.");
  if (action === "check") {
    const task = loadCodeTask(config);
    if (!task) throw new Error("Set the project and approved files with liftoff code-task set first.");
    if (positionals.length > 2 || Boolean(id) === Boolean(values.patch)) throw new Error("Choose a saved run ID or --patch FILE.");
    const file = id ? path.join(reviewPath(config, id), "change.patch") : path.resolve(values.patch ?? "");
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || !stat.size || stat.size > limit * 2) throw new Error("Choose a regular patch of up to 1 MiB.");
    const base = projectHead(task);
    if (id) {
      const review = fs.readFileSync(path.join(path.dirname(file), "review.txt"), "utf8");
      if (!review.startsWith([id, task.project, base, ""].join("\n"))) {
        throw new Error("The saved project or base commit differs. Review the original patch before checking it against another revision.");
      }
    }
    const original = sources(task, base);
    const work = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-recheck-"));
    try {
      for (const row of original) save(path.join(work, row.file), row.text);
      const patch = fs.readFileSync(file, "utf8");
      run(work, "git", ["apply", "--no-index", "--whitespace=nowarn", "-"], patch);
      const result = measureEdits(work, original, task.checks);
      if (!result.patch) throw new Error("No approved text changes were found.");
      if (!result.passed) throw new Error(["Patch held. Your project is unchanged.", ...result.checks].join("\n"));
      return JSON.stringify({ base, files: result.files, checks: result.checks, applied: false }, null, 2);
    } finally {
      fs.rmSync(work, { force: true, recursive: true });
    }
  }
  if (action === "set") {
    if (!values.project) throw new Error("Choose a project with --project PATH.");
    const input = {
      checks: values.check, required: values["require-check"],
      project: fs.realpathSync(values.project), files: values.file, task: values.task,
      edits: Boolean(values["allow-edits"]), output: values.output || "local", repo: values.repo, allowPush: values["allow-push"],
    };
    const task = validate(input);
    if (!["hybrid", "workspace"].includes(config.mode)) throw new Error("Use workspace or hybrid mode for code tasks.");
    if (task.edits && config.sandbox !== "workspace-write") throw new Error("Workspace writes are off. Review AGENT_SANDBOX before opting into edits.");
    sources(task, projectHead(task));
    const tmp = settings(config) + "." + process.pid;
    save(tmp, JSON.stringify(input));
    fs.renameSync(tmp, settings(config));
    return "Task saved for the next workspace run. " + (task.edits ? "Output requested · " + task.output : "Read only.") +
      " Shadow and dry runs stay read only. Review the agent schedule in Setup Studio. Saving does not start a timer.";
  }
  if (action === "clear") {
    fs.rmSync(settings(config), { force: true });
    return "Coding task removed. The usual workspace instructions and schedule apply again.";
  }
  if (action === "review") {
    const latest = id ?? (fs.existsSync(config.runsDir) ? fs.readdirSync(config.runsDir)
      .filter(d => fs.existsSync(path.join(config.runsDir, d, "code-review", "review.txt"))).sort().at(-1) : undefined);
    if (!latest) throw new Error("No coding report yet. Check the agent status and its next scheduled run.");
    const dir = reviewPath(config, latest);
    if (values.ci) return reviewChecks(dir, flags => run(config.repoDir, "gh", flags));
    const receipt = readPatch(config, latest)?.receipt;
    return ["review.txt", "output.txt", "change.patch", ...(receipt ? [receipt] : [])].map(name => path.join(dir, name))
      .filter(file => fs.existsSync(file)).map(file => fs.readFileSync(file, "utf8")).join("\n") || "No coding report for this run.";
  }
  return "liftoff code-task set --project PATH --task TEXT --file PATH [--file PATH] [--allow-edits] [--output local|branch|draft] [--check json|python|shell] [--repo OWNER/NAME --allow-push --require-check NAME]\nliftoff code-task review [run-id] [--ci]\nliftoff code-task check RUN_ID | --patch FILE\nliftoff code-task clear";
}

function checkTree(dir: string, files: string[], prefix = "") {
  for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
    const name = prefix + item.name;
    if (name === ".cli-scratch" && item.isDirectory()) continue;
    if (item.isDirectory() && files.some(file => file.startsWith(name + "/"))) {
      checkTree(path.join(dir, item.name), files, name + "/");
    } else if (!item.isFile() || !files.includes(name)) throw new Error("Unexpected file outside the approved scope. No patch was exported.");
  }
}

export function measureEdits(work: string, original: { file: string; text: string }[], requested: string[] = []) {
  const diff = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-diff-"));
  try {
    checkTree(work, original.map(row => row.file));
    git(diff, "init", "-q");
    for (const row of original) save(path.join(diff, row.file), row.text);
    git(diff, "add", "-f", "--", ...original.map(row => row.file));
    const files: string[] = [];
    let total = 0;
    for (const row of original) {
      const file = path.join(work, row.file);
      const stat = fs.lstatSync(file, { throwIfNoEntry: false });
      total += stat?.size ?? 0;
      if (!stat?.isFile() || stat.nlink !== 1 || total > limit) throw new Error("Missing, linked or oversized file. Review the task scope.");
      const text = fs.readFileSync(file, "utf8");
      if (text === row.text) continue;
      if (text.includes("\0") || text.includes("\ufffd") || scanForLeakedSecrets(text).length) throw new Error("The change contains binary or sensitive data. Patch withheld.");
      fs.writeFileSync(path.join(diff, row.file), text);
      files.push(row.file);
    }
    const patch = run(diff, "git", ["diff", "--no-ext-diff", "--no-textconv", "--no-color"]);
    if (scanForLeakedSecrets(patch).length || Boolean(patch) !== Boolean(files.length)) throw new Error("Could not safely export this diff.");
    const checks: string[] = [];
    let passed = true;
    function check(label: string, command: string, args: string[]) {
      try {
        run(diff, command, args);
        checks.push(label + " passed");
      } catch {
        checks.push(label + " failed");
        passed = false;
      }
    }
    if (patch) check("Whitespace", "git", ["diff", "--check"]);
    else checks.push("Whitespace skipped");
    const scripts = files.filter(f => /\.(?:cjs|mjs|js)$/.test(f));
    for (const file of scripts) check("JavaScript syntax " + file, process.execPath, ["--check", file]);
    if (!scripts.length) checks.push("JavaScript syntax skipped");
    for (const kind of checkNames(requested, true)) {
      const matches = original.filter(({ file }) => kind === "json" ? file.endsWith(".json") :
        kind === "python" ? file.endsWith(".py") : /\.(?:sh|bash)$/.test(file));
      if (!matches.length) {
        checks.push(kind + " skipped. No approved files matched.");
        passed = false;
      }
      for (const { file } of matches) {
        if (kind === "python") check("Python syntax " + file, "python3",
          ["-I", "-S", "-c", "import ast,sys; ast.parse(open(sys.argv[1], encoding='utf-8').read())", file]);
        else if (kind === "shell") check("Bash syntax " + file, "bash", ["--noprofile", "--norc", "-n", file]);
        else {
          try {
            JSON.parse(fs.readFileSync(path.join(diff, file), "utf8"));
            checks.push("JSON syntax " + file + " passed");
          } catch {
            passed = false;
            checks.push("JSON syntax " + file + " failed");
          }
        }
      }
    }
    checks.push("Project tests skipped");
    return { patch, files, checks, passed };
  } finally {
    fs.rmSync(diff, { recursive: true, force: true });
  }
}

export async function publishCodeReview(config: AgentConfig, task: Task, base: string, patch: string, id: string) {
  if (!task.edits || task.output === "local" || config.sandbox !== "workspace-write" || !/^[A-Za-z0-9][\w.-]{0,127}$/.test(id)) {
    throw new Error("No branch was approved for this task.");
  }
  assertNotInEmergencyLockdown("coding output");
  if (projectHead(task) !== base || JSON.stringify(loadCodeTask(config)) !== JSON.stringify(task)) throw new Error("The project or task changed. Review the saved patch.");
  const { stage } = await loadSharedTrustDialState({ repoDir: config.repoDir, dbPath: path.join(config.dataDir, "agent.db"),
    storage: createStorageAdapter(config), trustMode: config.trustMode });
  if (stage === "shadow") throw new Error("Shadow mode holds all changes.");
  const branch = "liftoff/" + id;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-branch-"));
  const checkout = path.join(tmp, "project");
  git(task.project, "worktree", "add", "-b", branch, checkout, base);
  try {
    run(checkout, "git", ["apply", "--index", "-"], patch);
    const changed = git(checkout, "diff", "--cached", "--name-only", "-z").split("\0").filter(Boolean);
    if (!changed.length || changed.some(file => !task.files.includes(file))) throw new Error("Patch does not match the approved files.");
    const tree = git(checkout, "write-tree");
    git(checkout, "commit", "-m", "LiftOff coding task " + id);
    if (git(checkout, "rev-parse", "HEAD^{tree}") !== tree) {
      throw new Error("The commit differs from the reviewed patch. Inspect the local branch.");
    }
    if (git(checkout, "diff", "--name-only", "-z", base, "HEAD").split("\0").some(file => file && !task.files.includes(file))) {
      throw new Error("The commit changed additional files. Inspect the local branch.");
    }
    if (task.output !== "draft" || !task.repo) return "Local branch " + branch;
    if (stage !== "autopilot") return "Local branch " + branch + ". Draft held for approval. No push.";
    const trust = await loadSharedTrustDialState({ repoDir: config.repoDir, dbPath: path.join(config.dataDir, "agent.db"),
      storage: createStorageAdapter(config), trustMode: config.trustMode });
    if (trust.stage !== "autopilot" || projectHead(task) !== base || JSON.stringify(loadCodeTask(config)) !== JSON.stringify(task)) {
      return "Local branch " + branch + ". Settings changed. No push.";
    }
    const sha = git(checkout, "rev-parse", "HEAD");
    git(checkout, "push", "origin", sha + ":refs/heads/" + branch);
    const url = run(checkout, "gh", ["pr", "create", "--draft", "--repo", task.repo, "--head", branch,
      "--title", "LiftOff coding task " + id, "--body", "Review the scoped change. Project tests still need to run in CI."]).trim();
    if (!url.startsWith("https://github.com/" + task.repo + "/pull/")) throw new Error("Confirm the new draft on GitHub.");
    save(path.join(reviewPath(config, id), "draft.json"), JSON.stringify({ url, sha, required: task.required }));
    return url + "\nCI unconfirmed. Run liftoff code-task review " + id + " --ci";
  } finally {
    git(task.project, "worktree", "remove", "--force", checkout);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

export async function runCodeTask(config: AgentConfig, task: Task, id: string, readOnly: boolean, executor: SubscriptionCliExecutor) {
  const dir = reviewPath(config, id);
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-scope-"));
  const editable = !readOnly && config.sandbox === "workspace-write" && task.edits;
  const review = path.join(dir, "review.txt");
  try {
    const base = projectHead(task);
    const original = sources(task, base);
    for (const row of original) save(path.join(work, row.file), row.text);
    const response = await runWorkspaceTask({
      cli: config.cli,
      model: config.model,
      workspaceDir: work,
      sandbox: editable ? "workspace-write" : "read-only",
      timeoutMs: config.workspaceTimeoutMs,
      cliSettingsFile: config.cliSettingsFile,
      claudeSettingsFile: config.claudeSettingsFile,
      approvalMode: config.approvalMode,
      allowedTools: config.allowedTools.length > 0 ? config.allowedTools : undefined,
      cliExtraArgs: config.cliExtraArgs.length > 0 ? config.cliExtraArgs : undefined,
      executor,
      prompt: [task.task, "Only inspect the provided copies. Do not run git, access other directories, use the network or publish.",
        editable ? "Edit only these existing files." : "Read only. Explain what should change.",
        ...task.files, "Explain the result or why no change was needed."].join("\n"),
    });
    const result = measureEdits(work, original, task.checks);
    if (task.required.length) result.checks.push("Requires GitHub checks · " + task.required.join(", "));
    if (!editable && result.patch) throw new Error("Read-only task attempted edits. Discarded changes.");
    if (result.patch) save(path.join(dir, "change.patch"), result.patch);
    const summary = !editable ? "Read-only review. No files changed." : !result.patch ? "No changes." :
      (result.passed ? "Patch ready for review." : "Checks failed. Review the patch before continuing.");
    const note = scrubSecrets(response.summaryText.trim()).slice(0, 4000) || "No explanation returned. Review the task and retry.";
    const recovery = result.patch
      ? ["Patch saved in " + path.join(dir, "change.patch"), "Run liftoff code-task check " + id + " to recheck the saved patch on copies of approved files."]
      : [];
    save(review, [id, task.project, base, task.task, summary, "Changed files", ...result.files, ...result.checks,
      ...recovery, note].join("\n"));
    const output = async () => {
      if (!editable || !result.patch || !result.passed || task.output === "local") return;
      try {
        save(path.join(dir, "output.txt"), await publishCodeReview(config, task, base, result.patch, id));
      } catch {
        save(path.join(dir, "output.txt"), "Output unconfirmed. Check local and remote branch liftoff/" + id + " before retrying. Patch saved.");
        throw new Error("Coding output unconfirmed. Run liftoff code-task review " + id);
      }
    };
    return { summary: summary + " " + result.checks.join(". ") + ". Run liftoff code-task review " + id, output, passed: result.passed };
  } catch (err) {
    if (!fs.existsSync(review)) save(review, id + "\nTask failed. Check the approved files and runner logs. No output published.\n" +
      scrubSecrets(err instanceof Error ? err.message : "Unknown error").slice(0, 500));
    throw err;
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

function readPatch(config: AgentConfig, id: string) {
  const dir = reviewPath(config, id);
  const patch = path.join(dir, "change.patch");
  if (!fs.existsSync(patch)) return;
  for (const parent of [path.dirname(dir), dir]) {
    if (!fs.lstatSync(parent).isDirectory()) throw new Error("Invalid review directory.");
  }
  const note = path.join(dir, "review.txt");
  for (const file of [patch, note]) {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || !stat.size || stat.size > limit * 2) throw new Error("Check the saved coding report.");
  }
  const report = fs.readFileSync(note, "utf8");
  const diff = fs.readFileSync(patch, "utf8");
  const digest = createHash("sha256").update(JSON.stringify([id, report, diff])).digest("hex");
  const receipt = "review-" + digest + ".json";
  const decided = fs.lstatSync(path.join(dir, receipt), { throwIfNoEntry: false })?.isFile();
  return { id, digest, receipt: decided ? receipt : undefined, file: path.join(dir, receipt),
    diff: scrubSecrets(diff), base: report.split("\n", 3)[2] ?? "", hasOutput: fs.existsSync(path.join(dir, "output.txt")) };
}

export function pendingPatches(config: AgentConfig) {
  const rows = [];
  let incomplete = false;
  if (fs.existsSync(config.runsDir)) {
    for (const entry of fs.readdirSync(config.runsDir, { withFileTypes: true }).reverse()) {
      if (!entry.isDirectory() || !/^[A-Za-z0-9][\w.-]{0,127}$/.test(entry.name)) continue;
      try {
        const row = readPatch(config, entry.name);
        if (row && !row.receipt) rows.push(row);
      } catch { incomplete = true; }
      if (rows.length >= 20) {
        incomplete = true;
        break;
      }
    }
  }
  return { rows, incomplete };
}

export function decidePatch(config: AgentConfig, id: string, digest: string, decision: string, actor: string) {
  const row = readPatch(config, id);
  if (!row || row.receipt || digest !== row.digest || !["approve", "dismiss"].includes(decision)) {
    throw new Error("Refresh the inbox and review the current patch.");
  }
  if (decision === "approve") {
    if (!loadCodeTask(config)?.edits || config.sandbox !== "workspace-write" || config.trustMode === "shadow") {
      throw new Error("The current task does not allow edits.");
    }
    handleCodeTask(config, ["check", id]);
    if (readPatch(config, id)?.digest !== digest) throw new Error("The patch changed. Review it again.");
  }
  save(row.file, JSON.stringify({ decision, digest, actor, at: new Date().toISOString() }));
}
