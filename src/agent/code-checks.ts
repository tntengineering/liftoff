import fs from "node:fs";
import path from "node:path";

export function checkNames(input: unknown, local = false) {
  if (input === undefined) return [];
  if (!Array.isArray(input) || input.length > 20) throw new Error("Choose up to 20 checks.");
  const names: string[] = [];
  for (const name of input) {
    if (typeof name !== "string" || !name.trim() || name.length > 160 || name.trim() !== name ||
      /[\r\n\t]/.test(name) || names.includes(name)) throw new Error("Choose unique check names, one per flag.");
    if (local && !["json", "python", "shell"].includes(name)) throw new Error("Choose --check json, python or shell.");
    names.push(name);
  }
  return names;
}

type Check = { name: string; result: string };

function readCheck(value: unknown): Check {
  if (value && typeof value === "object") {
    if ("name" in value && typeof value.name === "string" && "status" in value && typeof value.status === "string") {
      if (value.status === "COMPLETED") {
        if ("conclusion" in value && typeof value.conclusion === "string" && value.conclusion) {
          return { name: value.name, result: value.conclusion };
        }
      } else return { name: value.name, result: "PENDING" };
    }
    if ("context" in value && typeof value.context === "string" && "state" in value && typeof value.state === "string") {
      return { name: value.context, result: value.state };
    }
  }
  throw new Error("GitHub returned an unreadable check. Review the pull request on GitHub.");
}

export function assessChecks(expected: string, head: string, checks: Check[], required: string[]) {
  if (!/^[a-f0-9]{40}$/.test(expected) || expected !== head) {
    throw new Error("The PR commit changed. Review the new diff and its checks on GitHub.");
  }
  const pending = required.filter(name => !checks.some(check => check.name === name));
  const results = checks.map(check => check.name + " · " + check.result);
  for (const name of pending) results.push(name + " · MISSING");
  const blocked = checks.some(check => check.result !== "SUCCESS" &&
    !(check.result === "SKIPPED" && required.length > 0 && !required.includes(check.name)));
  if (!checks.length || pending.length || blocked) {
    throw new Error(["CI unconfirmed for " + head, ...results,
      "Review failed or skipped checks on GitHub and rerun this command after CI finishes."].join("\n"));
  }
  return [(required.length ? "Required CI passed for " : "CI passed for ") + head, ...results, "Review the diff before approving the pull request."].join("\n");
}

export function reviewChecks(dir: string, readPr: (args: string[]) => string) {
  const file = path.join(dir, "draft.json");
  if (!fs.existsSync(file)) throw new Error("No draft recorded for this run. Check the coding report and branch first.");
  const draft: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
  if (!draft || typeof draft !== "object" || !("url" in draft) || typeof draft.url !== "string" ||
    !/^https:\/\/github\.com\/[\w-]+\/[\w.-]+\/pull\/[1-9]\d*$/.test(draft.url) ||
    !("sha" in draft) || typeof draft.sha !== "string" || !("required" in draft) || !Array.isArray(draft.required)) {
    throw new Error("Unable to verify the saved draft. Review it on GitHub.");
  }
  const required = checkNames(draft.required);
  const pr: unknown = JSON.parse(readPr(["pr", "view", draft.url, "--json", "headRefOid,statusCheckRollup,url"]));
  if (!pr || typeof pr !== "object" || !("url" in pr) || pr.url !== draft.url ||
    !("headRefOid" in pr) || typeof pr.headRefOid !== "string" ||
    !("statusCheckRollup" in pr) || !Array.isArray(pr.statusCheckRollup)) {
    throw new Error("Could not confirm the PR and checks. Review access with gh auth status.");
  }
  return assessChecks(draft.sha, pr.headRefOid, pr.statusCheckRollup.map(readCheck), required);
}
