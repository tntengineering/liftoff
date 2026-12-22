use super::inventory::Agent;
use super::json::{self, Value};
use std::io::Read;
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant};

#[derive(PartialEq)]
pub struct Resource {
    pub label: String,
    pub id: String,
    command: Vec<String>,
}

fn invoke(args: &[&str]) -> Option<String> {
    let mut child = Command::new(args[0])
        .args(&args[1..])
        .env("AWS_PAGER", "")
        .env("CLOUDSDK_CORE_DISABLE_PROMPTS", "1")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let mut stdout = child.stdout.take()?.take(2_000_001);
    let (tx, rx) = mpsc::channel();
    thread::spawn(move || {
        let mut data = String::new();
        let result = stdout
            .read_to_string(&mut data)
            .ok()
            .filter(|&n| n <= 2_000_000)
            .map(|_| data);
        let _ = tx.send(result);
    });
    let deadline = Instant::now() + Duration::from_secs(120);
    while Instant::now() < deadline {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => {
                let output = rx
                    .recv_timeout(deadline.saturating_duration_since(Instant::now()))
                    .ok()??;
                return Some(output.trim().to_owned());
            }
            Ok(Some(_)) => return None,
            Ok(None) => thread::sleep(Duration::from_millis(30)),
            Err(_) => break,
        }
    }
    let _ = child.kill();
    let _ = child.wait();
    None
}

fn lookup(args: &[&str]) -> Option<Value> {
    json::parse(&invoke(args)?)
}

fn digits(s: &str) -> bool {
    !s.is_empty() && s.bytes().all(|c| c.is_ascii_digit())
}

fn numeric_id(host: &Value) -> Option<&str> {
    let Value::Number(id) = host.field("id")? else {
        return None;
    };
    let n = id.parse::<u64>().ok()?;
    (n > 0 && n < (1u64 << 53)).then_some(id.as_str())
}

fn resource(label: String, id: &str, command: &[&str]) -> Option<Resource> {
    if !(2..=241).contains(&id.len())
        || !id.as_bytes()[0].is_ascii_alphanumeric()
        || !id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_.:/-".contains(&b))
    {
        return None;
    }
    Some(Resource {
        label,
        id: id.to_owned(),
        command: command.iter().map(|s| s.to_string()).collect(),
    })
}

impl Resource {
    pub fn request(&self, lightsail: bool) -> Option<()> {
        let output = invoke(&self.command.iter().map(String::as_str).collect::<Vec<_>>())?;
        if lightsail {
            let response = json::parse(&output)?;
            let ops = response.field("operations")?.array()?;
            if ops.is_empty() {
                return None;
            }
            for op in ops {
                if matches!(op.string("status")?, "Failed" | "") {
                    return None;
                }
            }
        }
        Some(())
    }
}

fn backups(a: &Agent) -> Option<Resource> {
    let bucket = &a.bucket;
    if a.provider == "gcp" {
        let url = format!("gs://{bucket}");
        let project = format!("--project={}", a.project);
        let info = lookup(&[
            "gcloud",
            "storage",
            "buckets",
            "describe",
            &url,
            &project,
            "--format=json",
        ])?;
        let owner = invoke(&[
            "gcloud",
            "projects",
            "describe",
            &a.project,
            "--format=value(projectNumber)",
        ])?;
        let number = match info
            .field("projectNumber")
            .or_else(|| info.field("project_number"))?
        {
            Value::String(s) | Value::Number(s) => s,
            _ => return None,
        };
        if !digits(&owner)
            || number != &owner
            || info.field("labels")?.string("liftoff-agent")? != a.slug
        {
            return None;
        }
        return resource(
            format!("All backups in {url}"),
            &format!("{owner}/{bucket}"),
            &[
                "gcloud",
                "storage",
                "rm",
                "--recursive",
                &url,
                &project,
                "--quiet",
            ],
        );
    }
    if a.provider != "aws" {
        return None;
    }
    let owner = invoke(&[
        "aws",
        "sts",
        "get-caller-identity",
        "--query",
        "Account",
        "--output",
        "text",
    ])?;
    if owner.len() != 12 || !digits(&owner) || *bucket != format!("{}-state-{owner}", a.slug) {
        return None;
    }
    let tags = lookup(&[
        "aws",
        "s3api",
        "get-bucket-tagging",
        "--bucket",
        bucket,
        "--expected-bucket-owner",
        &owner,
        "--output",
        "json",
    ])?;
    if !tags.field("TagSet")?.array()?.iter().any(|tag| {
        tag.string("Key") == Some("liftoff-agent") && tag.string("Value") == Some(a.slug.as_str())
    }) {
        return None;
    }
    let url = format!("s3://{bucket}");
    resource(
        format!("All backups in {url}"),
        &format!("{owner}/{bucket}"),
        &["aws", "s3", "rb", &url, "--force", "--region", &a.aws],
    )
}

pub fn inspect(a: &Agent, scope: &str) -> Option<Vec<Resource>> {
    if scope == "storage" {
        return Some(vec![backups(a)?]);
    }
    let vm = a.vm.as_str();
    let mut targets = vec![];
    let server = match a.provider.as_str() {
        "gcp" => {
            let zone = format!("--zone={}", a.zone);
            let project = format!("--project={}", a.project);
            let details = invoke(&[
                "gcloud",
                "compute",
                "instances",
                "describe",
                vm,
                &zone,
                &project,
                "--format=value(id,serviceAccounts[0].email)",
            ])?;
            let fields = details.split_whitespace().collect::<Vec<_>>();
            let account = format!("@{}.iam.gserviceaccount.com", a.project);
            if fields.len() != 2 || !digits(fields[0]) || fields[1] != format!("{vm}{account}") {
                return None;
            }
            if scope == "vm-ui" {
                let ui = format!("{}-ui", a.slug);
                let region = format!("--region={}", a.region);
                let dashboard = invoke(&[
                    "gcloud",
                    "run",
                    "services",
                    "describe",
                    &ui,
                    &project,
                    &region,
                    "--format=value(metadata.uid,spec.template.spec.serviceAccountName)",
                ])?;
                let service = dashboard.split_whitespace().collect::<Vec<_>>();
                if service.len() != 2 || service[1] != format!("{ui}{account}") {
                    return None;
                }
                targets.push(resource(
                    format!("Cloud Run {ui}"),
                    service[0],
                    &[
                        "gcloud", "run", "services", "delete", &ui, &project, &region, "--quiet",
                    ],
                )?);
            }
            resource(
                format!("Compute Engine {vm}"),
                fields[0],
                &[
                    "gcloud",
                    "compute",
                    "instances",
                    "delete",
                    vm,
                    &zone,
                    &project,
                    "--quiet",
                ],
            )?
        }
        "aws" => {
            let details = lookup(&[
                "aws",
                "lightsail",
                "get-instance",
                "--region",
                &a.aws,
                "--instance-name",
                vm,
                "--output",
                "json",
            ])?;
            let instance = details.field("instance")?;
            if instance.string("publicIpAddress")? != a.ip || instance.string("name")? != vm {
                return None;
            }
            resource(
                format!("Lightsail {vm}"),
                instance.string("arn")?,
                &[
                    "aws",
                    "lightsail",
                    "delete-instance",
                    "--region",
                    &a.aws,
                    "--instance-name",
                    vm,
                    "--output",
                    "json",
                ],
            )?
        }
        "azure" => {
            let info = lookup(&[
                "az",
                "vm",
                "show",
                "--show-details",
                "--name",
                vm,
                "--resource-group",
                &a.group,
                "--output",
                "json",
            ])?;
            let path = info.string("id")?;
            let subscription = path.split('/').nth(2)?;
            let expected=format!("/subscriptions/{subscription}/resourceGroups/{}/providers/Microsoft.Compute/virtualMachines/{vm}",a.group);
            if info.string("publicIps")? != a.ip
                || subscription.is_empty()
                || !subscription
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"_-".contains(&c))
                || !path.eq_ignore_ascii_case(&expected)
            {
                return None;
            }
            resource(
                path.to_owned(),
                info.string("vmId")?,
                &["az", "vm", "delete", "--ids", path, "--yes"],
            )?
        }
        "fly" => {
            let machines = lookup(&["flyctl", "machine", "list", "--app", &a.app, "--json"])?;
            let [machine] = machines.array()? else {
                return None;
            };
            let id = machine.string("id")?;
            if !id
                .bytes()
                .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
            {
                return None;
            }
            resource(
                format!("Fly Machine {}", a.app),
                id,
                &[
                    "flyctl", "machine", "destroy", id, "--app", &a.app, "--force",
                ],
            )?
        }
        "digitalocean" => {
            let data = invoke(&[
                "doctl",
                "compute",
                "droplet",
                "list",
                "--format",
                "ID,Name,PublicIPv4",
                "--no-header",
            ])?;
            let mut ids = data.lines().filter_map(|line| {
                let mut row = line.split_whitespace();
                let id = row.next()?;
                (row.next()? == vm && row.next()? == a.ip).then_some(id)
            });
            let id = ids.next()?;
            if !digits(id) || ids.next().is_some() {
                return None;
            }
            resource(
                format!("DigitalOcean {vm}"),
                id,
                &["doctl", "compute", "droplet", "delete", id, "--force"],
            )?
        }
        "hetzner" => {
            let host = lookup(&["hcloud", "server", "describe", vm, "--output", "json"])?;
            if host.string("name")? != vm
                || host.field("public_net")?.field("ipv4")?.string("ip")? != a.ip
            {
                return None;
            }
            let id = numeric_id(&host)?;
            resource(
                format!("Hetzner {vm}"),
                id,
                &["hcloud", "server", "delete", id],
            )?
        }
        "linode" => {
            let hosts = lookup(&["linode-cli", "linodes", "list", "--label", vm, "--json"])?;
            let [host] = hosts.array()? else { return None };
            if host.string("label")? != vm
                || !host
                    .field("ipv4")?
                    .array()?
                    .iter()
                    .any(|addr| addr.text() == Some(a.ip.as_str()))
            {
                return None;
            }
            let id = numeric_id(host)?;
            resource(
                format!("Linode {vm}"),
                id,
                &["linode-cli", "linodes", "delete", id],
            )?
        }
        _ => return None,
    };
    targets.push(server);
    Some(targets)
}
