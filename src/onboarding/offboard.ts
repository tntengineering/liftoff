import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { isIP } from "node:net";
import path from "node:path";
import { promisify } from "node:util";
import { parseEnvFileContent } from "../config.ts";
import { discoverFleetDirectories, removeFleetAgent } from "./fleet.ts";

type Context = { cwd?: string; homeDir?: string };
export type Scope = "remove" | "vm" | "vm-ui" | "storage";
type Command = [string, ...string[]];
interface Resource { label: string; id: string; command: Command }
const hash = (data: unknown) => createHash("sha256").update(JSON.stringify(data)).digest("hex");
const identifier = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/;
const clean = (value: string) => value.replace(/\p{Cc}/gu, "");
const execute = promisify(execFile);

function describe(dir: string) {
  const file = path.join(dir, "agent.config.env");
  const raw = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  const env = parseEnvFileContent(raw);
  const slug = env.AGENT_SLUG || path.basename(dir);
  const project = env.GCP_PROJECT_ID === "your-gcp-project-id" ? "" : env.GCP_PROJECT_ID || "";
  const ip = env.DEPLOY_SSH_HOST?.split("@").at(-1)?.toLowerCase().replace(/^\[|\]$/g, "") ?? "";
  const vendor = (env.VPS_PROVIDER || env.HOST_PROVIDER || env.DEPLOY_TARGET || (ip ? "ssh" : project ? "gcp" : "local")).toLowerCase();
  const provider = vendor === "gcp" && !project ? (ip ? "ssh" : "local") : vendor === "lightsail" ? "aws" : vendor;
  const region = env.GCP_REGION || "us-east1";
  const zone = env.GCP_ZONE || region + "-b";
  const vm = provider === "gcp" ? env.GCE_INSTANCE_NAME || slug + "-runner" :
    ["linode", "hetzner"].includes(provider) ? "liftoff-" + slug : slug + "-runner";
  const bucket = provider === "gcp" && project ? env.GCS_BUCKET || project + "-" + slug : env.S3_BUCKET;
  const app = env.FLY_APP || env.FLY_APP_NAME;
  const group = env.AZURE_RESOURCE_GROUP;
  const aws = env.AWS_REGION || env.S3_REGION;
  const aliases = [ip, project && [project, zone, vm].join("/"), app && "fly/" + app,
    provider === "aws" && "aws/" + aws + "/" + vm, group && "azure/" + group + "/" + vm].filter(Boolean);
  return { dir, name: clean(env.AGENT_NAME || slug), configured: Boolean(env.AGENT_SLUG), slug, provider, vm, project, ip, group, region, zone, aws,
    app, aliases, bucket, externalS3: Boolean(env.S3_ENDPOINT && !/^https:\/\/s3[.-][\w-]+\.amazonaws\.com$/.test(env.S3_ENDPOINT)),
    key: hash([dir, raw]) };
}

export function offboardInventory(context: Context = {}) {
  const visible = new Set(discoverFleetDirectories(context));
  const all = discoverFleetDirectories({ ...context, includeRemoved: true }).map(describe);
  return all.filter(a => visible.has(a.dir)).map(a => {
    const peers = all.filter(b => a.dir !== b.dir);
    const shared = peers.filter(b => b.aliases.some(alias => a.aliases.includes(alias))).map(b => b.name);
    const scopes: Scope[] = ["remove"];
    const safe = a.configured && [a.slug, a.vm].every(s => identifier.test(s)) && !shared.length;
    const ownsGcp = a.provider === "gcp" && !a.ip && a.vm === a.slug + "-runner" &&
      [a.project, a.region, a.zone].every(s => identifier.test(s));
    const byHost = isIP(a.ip) && (["digitalocean", "hetzner", "linode"].includes(a.provider) ||
      a.provider === "aws" && a.aws && identifier.test(a.aws) ||
      a.provider === "azure" && a.group && identifier.test(a.group));
    const fly = a.provider === "fly" && a.app && identifier.test(a.app);
    if (safe && (ownsGcp || byHost || fly)) scopes.push("vm");
    if (safe && ownsGcp) scopes.push("vm-ui");
    if (safe && a.bucket && /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(a.bucket) &&
        !peers.some(b => b.bucket === a.bucket) &&
        (ownsGcp && a.bucket === a.project + "-" + a.slug ||
          a.provider === "aws" && !a.externalS3 && a.aws && identifier.test(a.aws) && a.bucket.startsWith(a.slug + "-state-"))) {
      scopes.push("storage");
    }
    const host = a.provider === "gcp" ? [a.project, a.zone, a.vm].join("/") : a.app || a.ip || a.provider;
    const note = shared.length ? "Shared with " + shared.join(", ") + ". Keep the server and remove only this agent from the list." :
      scopes.includes("vm") ? "Review the provider ID before deleting. Check for other workloads outside this list." :
      a.provider === "local" ? "No registered cloud server." :
      "Automatic deletion unavailable. Open the hosting account, verify the server and its other users, then remove it there.";
    return { ...a, host: clean(host), shared, scopes, note };
  });
}

type Agent = ReturnType<typeof offboardInventory>[number];

export const scopeLabels: Record<Scope, string> = {
  remove: "Remove from this list only",
  vm: "Delete the server only",
  "vm-ui": "Delete the server and its dedicated dashboard",
  storage: "Delete the dedicated backup bucket and its contents",
};

async function invoke([file, ...args]: Command) {
  const { stdout } = await execute(file, args, {
    timeout: 120_000, maxBuffer: 2_000_000, windowsHide: true, env: { ...process.env, AWS_PAGER: "", CLOUDSDK_CORE_DISABLE_PROMPTS: "1" },
  });
  return stdout.trim();
}

function field(value: unknown, ...keys: string[]): unknown {
  let current = value;
  for (const key of keys) {
    if (!current || typeof current !== "object" || !Object.hasOwn(current, key)) return;
    current = Object.entries(current).find(([name]) => name === key)?.[1];
  }
  return current;
}

function resource(label: string, id: unknown, command: Command): Resource {
  if (typeof id !== "string" || !/^[a-z0-9][a-z0-9_.:/-]{1,240}$/i.test(id)) throw new Error("Missing resource ID.");
  return { label, id, command };
}

async function inspect(a: Agent, scope: Scope): Promise<Resource[]> {
  const { slug, ip, project, vm, zone, region, provider, bucket } = a;
  const projectArg = "--project=" + project;
  if (scope === "storage" && bucket) {
    if (provider === "gcp") {
      const url = "gs://" + bucket;
      const details: unknown = JSON.parse(await invoke(["gcloud", "storage", "buckets", "describe", url, projectArg, "--format=json"]));
      const number = await invoke(["gcloud", "projects", "describe", project, "--format=value(projectNumber)"]);
      if (!/^\d+$/.test(number) || String(field(details, "projectNumber") ?? field(details, "project_number")) !== number ||
          field(details, "labels", "liftoff-agent") !== slug) throw new Error();
      return [resource("All backups in " + url, number + "/" + bucket, ["gcloud", "storage", "rm", "--recursive", url, projectArg, "--quiet"])];
    }
    const account = await invoke(["aws", "sts", "get-caller-identity", "--query", "Account", "--output", "text"]);
    if (!/^\d{12}$/.test(account) || bucket !== slug + "-state-" + account) throw new Error();
    const tags: unknown = JSON.parse(await invoke(["aws", "s3api", "get-bucket-tagging", "--bucket", bucket, "--expected-bucket-owner", account, "--output", "json"]));
    const list = field(tags, "TagSet");
    if (!Array.isArray(list) || !list.some(t => field(t,"Key") === "liftoff-agent" && field(t,"Value") === slug)) throw new Error();
    return [resource("All backups in s3://" + bucket, account + "/" + bucket, ["aws", "s3", "rb", "s3://" + bucket, "--force", "--region", a.aws || ""])];
  }
  if (provider === "gcp") {
    const zoneArg = "--zone=" + zone;
    const instance = await invoke(["gcloud", "compute", "instances", "describe", vm, zoneArg, projectArg, "--format=value(id,serviceAccounts[0].email)"]);
    const [id, account] = instance.split(/\s+/);
    if (!id || !/^\d+$/.test(id) || account !== vm + "@" + project + ".iam.gserviceaccount.com") throw new Error();
    const targets: Resource[] = [];
    if (scope === "vm-ui") {
      const service = slug + "-ui";
      const regionArg = "--region=" + region;
      const ui = await invoke(["gcloud", "run", "services", "describe", service, projectArg, regionArg,
        "--format=value(metadata.uid,spec.template.spec.serviceAccountName)"]);
      const [uid, owner] = ui.split(/\s+/);
      if (owner !== service + "@" + project + ".iam.gserviceaccount.com") throw new Error();
      targets.push(resource("Cloud Run " + service, uid, ["gcloud", "run", "services", "delete", service, projectArg, regionArg, "--quiet"]));
    }
    targets.push(resource("Compute Engine " + vm, id, ["gcloud", "compute", "instances", "delete", vm, zoneArg, projectArg, "--quiet"]));
    return targets;
  }
  if (provider === "aws" && a.aws) {
    const args = ["--region", a.aws, "--instance-name", vm];
    const details: unknown = JSON.parse(await invoke(["aws", "lightsail", "get-instance", ...args, "--output", "json"]));
    if (field(details, "instance", "publicIpAddress") !== ip || field(details, "instance", "name") !== vm) throw new Error();
    return [resource("Lightsail " + vm, field(details, "instance", "arn"), ["aws", "lightsail", "delete-instance", ...args, "--output", "json"])];
  }
  if (provider === "azure" && a.group) {
    const details: unknown = JSON.parse(await invoke(["az", "vm", "show", "--show-details", "--name", vm, "--resource-group", a.group, "--output", "json"]));
    const id = field(details, "id");
    if (field(details, "publicIps") !== ip || typeof id !== "string" || !/^\/subscriptions\/[\w-]+\/resourceGroups\/[\w.-]+\/providers\/Microsoft\.Compute\/virtualMachines\/[\w.-]+$/i.test(id) ||
        !id.toLowerCase().endsWith(("/resourceGroups/" + a.group + "/providers/Microsoft.Compute/virtualMachines/" + vm).toLowerCase())) throw new Error();
    return [resource(id, field(details, "vmId"), ["az", "vm", "delete", "--ids", id, "--yes"])];
  }
  if (provider === "fly" && a.app) {
    const machines: unknown = JSON.parse(await invoke(["flyctl", "machine", "list", "--app", a.app, "--json"]));
    if (!Array.isArray(machines) || machines.length !== 1) throw new Error();
    const id = field(machines[0], "id");
    if (typeof id !== "string" || !/^[a-f0-9]+$/.test(id)) throw new Error();
    return [resource("Fly Machine " + a.app, id, ["flyctl", "machine", "destroy", id, "--app", a.app, "--force"])];
  }
  if (provider === "digitalocean") {
    const list = await invoke(["doctl", "compute", "droplet", "list", "--format", "ID,Name,PublicIPv4", "--no-header"]);
    const rows = list.split("\n").map(r => r.trim().split(/\s+/)).filter(([,name,host]) => name === vm && host === ip);
    const id = rows[0]?.[0];
    if (!id || !/^\d+$/.test(id) || rows.length !== 1) throw new Error();
    return [resource("DigitalOcean " + vm, id, ["doctl", "compute", "droplet", "delete", id, "--force"])];
  }
  if (provider === "hetzner") {
    const host: unknown = JSON.parse(await invoke(["hcloud", "server", "describe", vm, "--output", "json"]));
    const id = field(host, "id");
    if (!Number.isSafeInteger(id) || field(host, "name") !== vm || field(host, "public_net", "ipv4", "ip") !== ip) throw new Error();
    return [resource("Hetzner " + vm, String(id), ["hcloud", "server", "delete", String(id)])];
  }
  if (provider === "linode") {
    const hosts: unknown = JSON.parse(await invoke(["linode-cli", "linodes", "list", "--label", vm, "--json"]));
    if (!Array.isArray(hosts) || hosts.length !== 1) throw new Error();
    const addresses = field(hosts[0], "ipv4");
    const id = field(hosts[0], "id");
    if (!Number.isSafeInteger(id) || field(hosts[0], "label") !== vm || !Array.isArray(addresses) || !addresses.includes(ip)) throw new Error();
    return [resource("Linode " + vm, String(id), ["linode-cli", "linodes", "delete", String(id)])];
  }
  throw new Error();
}

async function prepare(ctx: Context, key: string, choice: string) {
  const agent = offboardInventory(ctx).find(a => a.key === key);
  const scope = agent?.scopes.find(item => item === choice);
  if (!agent || !scope) throw new Error("The selection changed or belongs to a shared server. Review the list again.");
  const resources = scope === "remove" ? [] : await inspect(agent, scope).catch(() => {
    throw new Error("Could not confirm the dedicated resource in " + agent.provider + ". Check the provider CLI, account, ID and ownership. Buckets need a matching liftoff-agent tag. Nothing was deleted.");
  });
  if (scope !== "remove" && !offboardInventory(ctx).some(a => a.key === key && a.scopes.includes(scope))) {
    throw new Error("Agent or host changed during verification. Review the list again.");
  }
  const token = hash([key, scope, resources]);
  const phrase = scope === "remove" ? "REMOVE " + agent.slug : scope === "storage" ? "DELETE " + agent.bucket : "DELETE " + agent.slug;
  const warning = scope === "remove" ? "Files, schedules and cloud charges remain. This only hides the agent from the list." :
    scope === "storage" ? "This removes the bucket and its contents, including backups. Stop writes first. The VM and local files stay." :
    "Server data and attached disks may be lost. Backups and local files stay. Other services, disks and addresses may still cost money.";
  return { agent, scope, resources, token, phrase, warning };
}

export async function previewOffboard(ctx: Context, key: string, scope: string) {
  const plan = await prepare(ctx, key, scope);
  return { ...plan, resources: plan.resources.map(r => r.label + " · " + r.id) };
}

export async function confirmOffboard(ctx: Context, key: string, scope: string, token: string, phrase: string) {
  const plan = await prepare(ctx, key, scope);
  if (token !== plan.token || phrase !== plan.phrase) throw new Error("Confirmation did not match the current plan. Nothing was removed.");
  if (plan.scope === "remove") {
    removeFleetAgent(plan.agent.dir, ctx);
    return "Removed from the list. Files and cloud services are unchanged.";
  }
  const accepted: string[] = [];
  for (const target of plan.resources) {
    try {
      const output = await invoke(target.command);
      if (plan.agent.provider === "aws" && scope === "vm") {
        const response: unknown = JSON.parse(output);
        const operations = field(response, "operations");
        if (!Array.isArray(operations) || !operations.length || operations.some(op => field(op, "status") === "Failed")) throw new Error();
      }
      accepted.push(target.label);
    } catch {
      throw new Error([accepted.length ? "Already requested " + accepted.join(", ") + "." : "",
        "Deletion unconfirmed for " + target.label + ". Check the provider before retrying. The agent remains listed."].join(" ").trim());
    }
  }
  return "Deletion requested for " + accepted.join(", ") + ". Verify completion and remaining charges with the provider before removing the agent from this list.";
}
