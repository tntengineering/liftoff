"""Interactive offboarding for the standalone Python CLI."""

import ipaddress
import json
import os
import re
import subprocess
import sys
import tempfile
import threading
from dataclasses import dataclass
from pathlib import Path

ACTIONS = {
    "remove": "Remove from this list only",
    "vm": "Delete the server only",
    "vm-ui": "Delete the server and its dedicated dashboard",
    "storage": "Delete the dedicated backup bucket and its contents",
}
HELP = "liftoff offboard [--json | --dry-run]\nRun without flags in a terminal to choose an agent. Both flags only list agents."
REGISTRY_ERROR = "Cannot read the fleet registry. Restore agents.json before making changes."
CHANGED = "The agent or host changed. Review the list again."
IDENTIFIER = re.compile(r"[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}")


class Refused(Exception):
    pass


def clean(text):
    return re.sub(r"[\x00-\x1f\x7f-\x9f]", "", text)


def exists(path):
    try:
        path.stat()
        return True
    except FileNotFoundError:
        return False


def read_optional(path, default):
    try:
        return path.read_bytes()
    except FileNotFoundError:
        return default


def read_registry(path):
    try:
        registry = json.loads(read_optional(path, b'{"agents":[]}'))
        keys = ("repoDir", "slug", "name", "addedAt", "updatedAt")
        if not isinstance(registry, dict) or not isinstance(registry.get("agents"), list):
            raise ValueError()
        for row in registry["agents"]:
            if (not isinstance(row, dict) or not all(isinstance(row.get(k), str) for k in keys)
                    or not Path(row["repoDir"]).is_absolute()):
                raise ValueError()
        removed = registry.setdefault("removed", [])
        if not isinstance(removed, list) or not all(isinstance(d, str) and Path(d).is_absolute() for d in removed):
            raise ValueError()
        return registry
    except (OSError, ValueError, RecursionError):
        raise Refused(REGISTRY_ERROR) from None


def hide(path, registry, selected):
    registry["agents"] = [row for row in registry["agents"] if Path(row["repoDir"]).resolve() != selected.identity]
    registry["removed"].append(str(selected.directory))
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    fd, temp = tempfile.mkstemp(dir=path.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as out:
            json.dump(registry, out, indent=2, allow_nan=False)
            out.write("\n")
        os.replace(temp, path)
    finally:
        Path(temp).unlink(missing_ok=True)


def config(raw):
    env = {}
    for line in raw.decode().split("\n"):
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        key, sep, val = line.removeprefix("export ").strip().partition("=")
        val = val.strip()
        if len(val) >= 2 and val[0] in "'\"" and val[0] == val[-1]:
            val = val[1:-1]
        if sep and key.strip():
            env[key.strip()] = val
    return env


class Agent:
    def __init__(self, directory):
        self.directory = directory
        self.identity = directory.resolve()
        path = directory / "agent.config.env"
        self.raw = read_optional(path, b"")
        env = config(self.raw)
        self.configured = bool(env.get("AGENT_SLUG"))
        self.slug = env.get("AGENT_SLUG") or directory.name
        self.name = clean(env.get("AGENT_NAME") or self.slug)
        self.project = env.get("GCP_PROJECT_ID", "")
        if self.project == "your-gcp-project-id":
            self.project = ""
        self.ip = env.get("DEPLOY_SSH_HOST", "").split("@")[-1].lower().removeprefix("[").removesuffix("]")
        default = "ssh" if self.ip else "gcp" if self.project else "local"
        vendor = (env.get("VPS_PROVIDER") or env.get("HOST_PROVIDER") or env.get("DEPLOY_TARGET") or default).lower()
        if vendor == "gcp" and not self.project:
            vendor = default
        self.provider = "aws" if vendor == "lightsail" else vendor
        self.region = env.get("GCP_REGION") or "us-east1"
        self.zone = env.get("GCP_ZONE") or self.region + "-b"
        self.vm = self.slug + "-runner"
        if self.provider == "gcp":
            self.vm = env.get("GCE_INSTANCE_NAME") or self.vm
        elif self.provider in {"linode", "hetzner"}:
            self.vm = "liftoff-" + self.slug
        self.default_bucket = f"{self.project}-{self.slug}"
        self.bucket = (env.get("GCS_BUCKET") or self.default_bucket) if self.provider == "gcp" else env.get("S3_BUCKET", "")
        endpoint = env.get("S3_ENDPOINT")
        self.external_s3 = endpoint and not re.fullmatch(r"https://s3[.-][\w-]+\.amazonaws\.com", endpoint, re.ASCII)
        self.app = env.get("FLY_APP") or env.get("FLY_APP_NAME", "")
        self.group = env.get("AZURE_RESOURCE_GROUP", "")
        self.aws = env.get("AWS_REGION") or env.get("S3_REGION", "")
        gce = f"{self.project}/{self.zone}/{self.vm}"
        self.aliases = {alias for alias in (
            self.ip, self.project and gce, self.app and "fly/" + self.app,
            self.provider == "aws" and f"aws/{self.aws or 'undefined'}/{self.vm}",
            self.group and f"azure/{self.group}/{self.vm}",
        ) if alias}
        self.host = clean(gce if self.provider == "gcp" else self.app or self.ip or self.provider)

    def describe(self, agents):
        peers = [a for a in agents if a is not self]
        shared = [a.name for a in peers if self.aliases & a.aliases]
        scopes = ["remove"]
        if self.configured and not shared and all(map(IDENTIFIER.fullmatch, (self.slug, self.vm))):
            gcp = (self.provider == "gcp" and not self.ip and self.vm == self.slug + "-runner"
                   and all(map(IDENTIFIER.fullmatch, (self.project, self.region, self.zone))))
            aws = self.provider == "aws" and IDENTIFIER.fullmatch(self.aws)
            try:
                ipaddress.ip_address(self.ip)
                by_ip = (self.provider in {"digitalocean", "hetzner", "linode"} or aws
                         or self.provider == "azure" and IDENTIFIER.fullmatch(self.group))
            except ValueError:
                by_ip = False
            if gcp or by_ip or self.provider == "fly" and IDENTIFIER.fullmatch(self.app):
                scopes.append("vm")
            if gcp:
                scopes.append("vm-ui")
            if (re.fullmatch(r"[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]", self.bucket)
                    and all(a.bucket != self.bucket for a in peers)
                    and (gcp and self.bucket == self.default_bucket
                         or aws and not self.external_s3 and self.bucket.startswith(self.slug + "-state-"))):
                scopes.append("storage")
        if shared:
            note = "Shared with " + ", ".join(shared) + ". Keep the server and remove only this agent from the list."
        elif "vm" in scopes:
            note = "Review the provider ID before deleting. Check for other workloads outside this list."
        elif self.provider == "local":
            note = "No registered cloud server."
        else:
            note = "Automatic deletion unavailable. Open the hosting account, verify the server and its other users, then remove it there."
        return dict(name=self.name, dir=str(self.directory), slug=self.slug, host=self.host,
                    provider=self.provider, shared=shared, scopes=scopes, note=note)


def inventory(home, path):
    registry = read_registry(path)
    dirs = [Path(row["repoDir"]) for row in registry["agents"]]
    root = home / "CloudAgents"
    if exists(root):
        dirs.extend(d for d in sorted(root.iterdir()) if not d.is_symlink() and d.is_dir() and
                    (exists(d / "agent.config.env") or exists(d / "agent.config.env.example")))
    cwd = Path.cwd()
    if exists(cwd / "agent.config.env") or (exists(cwd / "agent.config.env.example") and exists(cwd / "src/cli.ts")):
        dirs.append(cwd)
    removed = list(map(Path, registry["removed"]))
    hidden = {d.resolve() for d in removed}
    distinct = {}
    for d in dirs + removed:
        if exists(d) and d.resolve() not in distinct:
            agent = Agent(d)
            distinct[agent.identity] = agent
    return registry, [(a, a.describe(distinct.values())) for key, a in distinct.items() if key not in hidden]


def invoke(*args):
    env = dict(os.environ, AWS_PAGER="", CLOUDSDK_CORE_DISABLE_PROMPTS="1")
    proc = subprocess.Popen(args, env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                            stderr=subprocess.DEVNULL)
    output = None

    def read_response():
        nonlocal output
        try:
            with proc.stdout:
                output = proc.stdout.read(2_000_001)
        except OSError:
            output = None

    try:
        reader = threading.Thread(target=read_response, daemon=True)
        reader.start()
        status = proc.wait(timeout=120)
        reader.join(timeout=2)
        if status or reader.is_alive() or output is None or len(output) > 2_000_000:
            raise ValueError()
        return output.decode().strip()
    finally:
        if proc.poll() is None:
            proc.kill()
            proc.wait()


def require(ok):
    if not ok:
        raise ValueError()


@dataclass(frozen=True)
class Resource:
    label: str
    identifier: str
    command: tuple[str, ...]

    def __post_init__(self):
        require(re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.:/-]{1,240}", self.identifier))


def inspect(a, scope):
    project = "--project=" + a.project
    vm = a.vm
    if scope == "storage":
        bucket = a.bucket
        if a.provider == "gcp":
            url = "gs://" + bucket
            info = json.loads(invoke("gcloud", "storage", "buckets", "describe", url, project, "--format=json"))
            number = invoke("gcloud", "projects", "describe", a.project, "--format=value(projectNumber)")
            require(re.fullmatch("[0-9]+", number) and str(info.get("projectNumber", info.get("project_number"))) == number
                    and info["labels"]["liftoff-agent"] == a.slug)
            return [Resource("All backups in " + url, number + "/" + bucket,
                             ("gcloud", "storage", "rm", "--recursive", url, project, "--quiet"))]
        require(a.provider == "aws")
        owner = invoke("aws", "sts", "get-caller-identity", "--query", "Account", "--output", "text")
        require(re.fullmatch("[0-9]{12}", owner) and bucket == a.slug + "-state-" + owner)
        tags = json.loads(invoke("aws", "s3api", "get-bucket-tagging", "--bucket", bucket,
                                "--expected-bucket-owner", owner, "--output", "json"))["TagSet"]
        require(isinstance(tags, list) and any(t["Key"] == "liftoff-agent" and t["Value"] == a.slug for t in tags))
        return [Resource("All backups in s3://" + bucket, owner + "/" + bucket,
                         ("aws", "s3", "rb", "s3://" + bucket, "--force", "--region", a.aws))]
    if a.provider == "gcp":
        zone = "--zone=" + a.zone
        instance, account = invoke("gcloud", "compute", "instances", "describe", vm, zone, project,
                                   "--format=value(id,serviceAccounts[0].email)").split()
        require(re.fullmatch("[0-9]+", instance) and account == f"{vm}@{a.project}.iam.gserviceaccount.com")
        targets = []
        if scope == "vm-ui":
            ui, region = a.slug + "-ui", "--region=" + a.region
            uid, owner = invoke("gcloud", "run", "services", "describe", ui, project, region,
                                "--format=value(metadata.uid,spec.template.spec.serviceAccountName)").split()
            require(owner == f"{ui}@{a.project}.iam.gserviceaccount.com")
            targets.append(Resource("Cloud Run " + ui, uid, ("gcloud", "run", "services", "delete", ui, project, region, "--quiet")))
        targets.append(Resource("Compute Engine " + vm, instance, ("gcloud", "compute", "instances", "delete", vm, zone, project, "--quiet")))
        return targets
    if a.provider == "aws":
        args = ("--region", a.aws, "--instance-name", vm, "--output", "json")
        info = json.loads(invoke("aws", "lightsail", "get-instance", *args))["instance"]
        require(info["publicIpAddress"] == a.ip and info["name"] == vm)
        return [Resource("Lightsail " + vm, info["arn"], ("aws", "lightsail", "delete-instance", *args))]
    if a.provider == "azure":
        info = json.loads(invoke("az", "vm", "show", "--show-details", "--name", vm, "--resource-group", a.group, "--output", "json"))
        suffix = f"/resourceGroups/{a.group}/providers/Microsoft.Compute/virtualMachines/{vm}"
        require(info["publicIps"] == a.ip and re.fullmatch(r"/subscriptions/[\w-]+" + re.escape(suffix), info["id"], re.I | re.ASCII))
        return [Resource(info["id"], info["vmId"], ("az", "vm", "delete", "--ids", info["id"], "--yes"))]
    if a.provider == "fly":
        machines = json.loads(invoke("flyctl", "machine", "list", "--app", a.app, "--json"))
        require(isinstance(machines, list) and len(machines) == 1)
        uid = machines[0]["id"]
        require(re.fullmatch("[a-f0-9]+", uid))
        return [Resource("Fly Machine " + a.app, uid, ("flyctl", "machine", "destroy", uid, "--app", a.app, "--force"))]
    if a.provider == "digitalocean":
        listing = invoke("doctl", "compute", "droplet", "list", "--format", "ID,Name,PublicIPv4", "--no-header")
        uid, = [row[0] for row in map(str.split, listing.splitlines()) if row[1:3] == [vm, a.ip]]
        require(re.fullmatch("[0-9]+", uid))
        return [Resource("DigitalOcean " + vm, uid, ("doctl", "compute", "droplet", "delete", uid, "--force"))]
    if a.provider == "hetzner":
        host = json.loads(invoke("hcloud", "server", "describe", vm, "--output", "json"))
        require(host["name"] == vm and host["public_net"]["ipv4"]["ip"] == a.ip)
        command = ("hcloud", "server", "delete")
    else:
        require(a.provider == "linode")
        hosts = json.loads(invoke("linode-cli", "linodes", "list", "--label", vm, "--json"))
        require(isinstance(hosts, list) and len(hosts) == 1)
        host = hosts[0]
        require(host["label"] == vm and isinstance(host["ipv4"], list) and a.ip in host["ipv4"])
        command = ("linode-cli", "linodes", "delete")
    require(type(host["id"]) is int and 0 < host["id"] < 2**53)
    uid = str(host["id"])
    return [Resource(a.provider.title() + " " + vm, uid, (*command, uid))]


def choose(question, options):
    print(question)
    for i, label in enumerate(options, 1):
        print(f"{i}. {clean(label)}")
    choice = input("Enter a number or press Enter to cancel: ")
    if choice not in {str(i) for i in range(1, len(options) + 1)}:
        raise Refused("Cancelled. Nothing was removed.")
    return int(choice) - 1


def interactive(home, path, rows):
    if not rows:
        print("No agents listed on this computer.")
        return
    labels = []
    for agent, _ in rows:
        host = "" if agent.host == agent.provider else " · " + agent.host
        labels.append(f"{agent.name} · {agent.provider}{host} · {agent.directory}")
    index = choose("Which agent?", labels)
    a, info = rows[index]
    print(info["note"])
    scope = info["scopes"][choose("What should LiftOff remove?", [ACTIONS[s] for s in info["scopes"]])]

    def current():
        registry, fresh = inventory(home, path)
        if not any(b.directory == a.directory and b.identity == a.identity and b.raw == a.raw
                   and scope in item["scopes"] for b, item in fresh):
            raise Refused(CHANGED)
        return registry

    def prepare():
        current()
        if scope == "remove":
            return []
        try:
            targets = inspect(a, scope)
        except (OSError, ValueError, AttributeError, KeyError, TypeError, RecursionError, subprocess.SubprocessError):
            raise Refused("Could not verify ownership. Check the provider CLI, account and resource ID. "
                          "Buckets need a matching liftoff-agent tag. Nothing was deleted.") from None
        current()
        return targets

    plan = prepare()
    print(clean(str(a.directory)), a.host, sep="\n")
    for target in plan:
        print(target.label + " · " + target.identifier)
    if scope == "remove":
        print("Files, schedules and cloud charges remain. This only hides the agent from the list.")
        phrase = "REMOVE " + a.slug
    elif scope == "storage":
        print("This deletes all backups in the bucket. Stop writes first. The VM and local files stay.")
        phrase = "DELETE " + a.bucket
    else:
        print("Server data and attached disks may be lost. Backups and local files stay. Other services may still cost money.")
        phrase = "DELETE " + a.slug
    if clean(phrase) != phrase or input(f"Type {phrase} to confirm or press Enter to cancel: ") != phrase:
        raise Refused("Confirmation did not match. Nothing was removed.")
    if scope == "remove":
        hide(path, current(), a)
        print("Removed from the list. Files and cloud services are unchanged.")
        return
    if prepare() != plan:
        raise Refused(CHANGED)
    for target in plan:
        try:
            output = invoke(*target.command)
            if a.provider == "aws" and scope == "vm":
                operations = json.loads(output)["operations"]
                require(isinstance(operations, list) and operations and all(
                    isinstance(op, dict) and isinstance(op.get("status"), str) and op["status"] not in ("", "Failed") for op in operations))
        except (OSError, ValueError, KeyError, TypeError, RecursionError, subprocess.SubprocessError, KeyboardInterrupt):
            raise Refused(f"Deletion unconfirmed for {target.label}. Check the provider before retrying. The agent remains listed.") from None
        print("Deletion requested for " + target.label + ".")
    print("Verify completion and remaining charges with the provider before removing the agent from this list.")


def run(args):
    if args in (["--help"], ["-h"]):
        print(HELP)
        return 0
    if any(arg not in ("--dry-run", "--json") for arg in args):
        print(HELP, file=sys.stderr)
        return 2
    try:
        home = Path(os.getenv("LIFTOFF_HOME_DIR", "").strip() or Path.home()).absolute()
        path = Path(os.getenv("LIFTOFF_REGISTRY_PATH", "").strip() or home / ".liftoff/agents.json")
        _, rows = inventory(home, path)
        if args or not (sys.stdin.isatty() and sys.stdout.isatty()):
            print(json.dumps([info for _, info in rows], indent=2))
        else:
            interactive(home, path, rows)
        return 0
    except Refused as err:
        print(err, file=sys.stderr)
    except (EOFError, KeyboardInterrupt):
        print("Cancelled.", file=sys.stderr)
    except (OSError, ValueError, RuntimeError):
        print("Could not read the fleet or save the listing. Check the files and permissions.", file=sys.stderr)
    return 1
