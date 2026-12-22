import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { identity } from "./registry.ts";
import { removeFleetAgent } from "./fleet.ts";
import { type Context, hash, offboardInventory, type Scope } from "./inventory.ts";

export { offboardInventory, type Scope } from "./inventory.ts";

const execute = promisify(execFile);
type Command = [string, ...string[]];
interface Resource { label: string; id: string; command: Command }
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

export async function verifyCloudResource(repoDir: string) {
  const dir = identity(repoDir);
  const ctx = { cwd: dir };
  const target = offboardInventory(ctx).find(item => identity(item.dir) === dir);
  if (!target?.scopes.includes("vm")) {
    throw new Error("Cannot verify a dedicated VM for this folder. Review the host assignment and shared workloads with your provider.");
  }
  const { resources } = await prepare(ctx, target.key, "vm");
  const [server] = resources;
  if (!server || resources.length !== 1) throw new Error("Could not identify a unique server.");
  return {
    provider: target.provider, agent: target.slug, resource: server.label, id: server.id,
    verifiedAt: new Date().toISOString(), identityVerified: true, runnerVerified: false,
    next: "On a LiftOff Linux runner, run liftoff cloud runner-status " + target.slug + " to check timers and completed runs.",
  };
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
