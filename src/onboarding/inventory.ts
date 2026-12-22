import { createHash } from "node:crypto";
import fs from "node:fs";
import { isIP } from "node:net";
import path from "node:path";
import { parseEnvFileContent } from "../config.ts";
import { discoverFleetDirectories } from "./registry.ts";

export type Context = { cwd?: string; homeDir?: string };
export type Scope = "remove" | "vm" | "vm-ui" | "storage";
export const hash = (data: unknown) => createHash("sha256").update(JSON.stringify(data)).digest("hex");
const identifier = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/;
const clean = (value: string) => value.replace(/\p{Cc}/gu, "");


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
