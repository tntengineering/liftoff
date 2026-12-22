use super::json::{self, quote, Value};
use std::collections::{HashMap, HashSet};
use std::env;
use std::fs;
use std::io::{self, Write};
use std::net::IpAddr;
use std::path::{Path, PathBuf};

const REGISTRY: &str = "Cannot read the fleet registry. Restore agents.json before making changes.";
const FILES: &str =
    "Could not read the fleet or save the listing. Check the files and permissions.";

pub struct Fleet {
    path: PathBuf,
    registry: Value,
    pub agents: Vec<Agent>,
}

pub struct Agent {
    pub dir: String,
    pub name: String,
    pub slug: String,
    pub host: String,
    pub provider: String,
    pub scopes: Vec<&'static str>,
    pub note: String,
    pub ip: String,
    pub vm: String,
    pub project: String,
    pub region: String,
    pub zone: String,
    pub aws: String,
    pub group: String,
    pub bucket: String,
    pub app: String,
    raw: String,
    identity: PathBuf,
    aliases: Vec<String>,
    shared: Vec<String>,
    configured: bool,
    external_s3: bool,
}

pub fn clean(s: &str) -> String {
    s.chars().filter(|c| !c.is_control()).collect()
}

fn identifier(s: &str) -> bool {
    (1..=128).contains(&s.len())
        && s.as_bytes()[0].is_ascii_alphanumeric()
        && s.bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"_.-".contains(&c))
}

fn bucket_name(s: &str) -> bool {
    (3..=63).contains(&s.len())
        && s.as_bytes()[0].is_ascii_alphanumeric()
        && s.as_bytes()[s.len() - 1].is_ascii_alphanumeric()
        && s.bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || b".-".contains(&c))
}

fn aws_endpoint(s: &str) -> bool {
    let Some(host) = s
        .strip_prefix("https://s3.")
        .or_else(|| s.strip_prefix("https://s3-"))
        .and_then(|h| h.strip_suffix(".amazonaws.com"))
    else {
        return false;
    };
    !host.is_empty()
        && host
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"_-".contains(&c))
}

fn config(raw: &str) -> HashMap<&str, &str> {
    let mut env = HashMap::new();
    for line in raw.lines().map(str::trim) {
        if line.starts_with('#') {
            continue;
        }
        let Some((key, val)) = line.strip_prefix("export ").unwrap_or(line).split_once('=') else {
            continue;
        };
        let val = val.trim();
        let val = if val.len() >= 2
            && ((val.starts_with('"') && val.ends_with('"'))
                || (val.starts_with('\'') && val.ends_with('\'')))
        {
            &val[1..val.len() - 1]
        } else {
            val
        };
        if !key.trim().is_empty() {
            env.insert(key.trim(), val);
        }
    }
    env
}

fn optional_file(path: &Path) -> io::Result<Option<String>> {
    match fs::read_to_string(path) {
        Ok(data) => Ok(Some(data)),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

impl Agent {
    fn describe(path: &Path, identity: PathBuf) -> Result<Self, &'static str> {
        let raw = optional_file(&path.join("agent.config.env"))
            .map_err(|_| FILES)?
            .unwrap_or_default();
        let config = config(&raw);
        let get = |key: &str| config.get(key).copied().filter(|v| !v.is_empty());
        let dir = path.to_str().ok_or(FILES)?.to_owned();
        let slug = get("AGENT_SLUG")
            .unwrap_or_else(|| path.file_name().and_then(|s| s.to_str()).unwrap_or(""))
            .to_owned();
        let configured = get("AGENT_SLUG").is_some();
        let name = clean(get("AGENT_NAME").unwrap_or(&slug));
        let project = get("GCP_PROJECT_ID")
            .filter(|s| *s != "your-gcp-project-id")
            .unwrap_or("")
            .to_owned();
        let host = get("DEPLOY_SSH_HOST")
            .unwrap_or("")
            .rsplit('@')
            .next()
            .unwrap_or("");
        let host = host.strip_prefix('[').unwrap_or(host);
        let ip = host.strip_suffix(']').unwrap_or(host).to_lowercase();
        let default = if !ip.is_empty() {
            "ssh"
        } else if !project.is_empty() {
            "gcp"
        } else {
            "local"
        };
        let vendor = get("VPS_PROVIDER")
            .or_else(|| get("HOST_PROVIDER"))
            .or_else(|| get("DEPLOY_TARGET"))
            .unwrap_or(default)
            .to_lowercase();
        let provider = match vendor.as_str() {
            "lightsail" => "aws",
            "gcp" if project.is_empty() => default,
            other => other,
        }
        .to_owned();
        let region = get("GCP_REGION").unwrap_or("us-east1").to_owned();
        let zone = get("GCP_ZONE")
            .map(str::to_owned)
            .unwrap_or_else(|| format!("{region}-b"));
        let vm = match provider.as_str() {
            "linode" | "hetzner" => format!("liftoff-{slug}"),
            "gcp" => get("GCE_INSTANCE_NAME")
                .map(str::to_owned)
                .unwrap_or_else(|| format!("{slug}-runner")),
            _ => format!("{slug}-runner"),
        };
        let bucket = if provider == "gcp" {
            get("GCS_BUCKET")
                .map(str::to_owned)
                .unwrap_or_else(|| format!("{project}-{slug}"))
        } else {
            get("S3_BUCKET").unwrap_or("").to_owned()
        };
        let app = get("FLY_APP")
            .or_else(|| get("FLY_APP_NAME"))
            .unwrap_or("")
            .to_owned();
        let group = get("AZURE_RESOURCE_GROUP").unwrap_or("").to_owned();
        let aws = get("AWS_REGION")
            .or_else(|| get("S3_REGION"))
            .unwrap_or("")
            .to_owned();
        let external_s3 = get("S3_ENDPOINT").is_some_and(|s| !aws_endpoint(s));
        let gce = format!("{project}/{zone}/{vm}");
        let mut aliases = vec![];
        if !ip.is_empty() {
            aliases.push(ip.clone());
        }
        if !project.is_empty() {
            aliases.push(gce.clone());
        }
        if !app.is_empty() {
            aliases.push(format!("fly/{app}"));
        }
        if provider == "aws" {
            aliases.push(format!(
                "aws/{}/{vm}",
                if aws.is_empty() { "undefined" } else { &aws }
            ));
        }
        if !group.is_empty() {
            aliases.push(format!("azure/{group}/{vm}"));
        }
        let host = clean(if provider == "gcp" {
            &gce
        } else if !app.is_empty() {
            &app
        } else if !ip.is_empty() {
            &ip
        } else {
            &provider
        });
        Ok(Self {
            dir,
            identity,
            raw,
            name,
            slug,
            configured,
            ip,
            host,
            provider,
            region,
            zone,
            vm,
            project,
            app,
            group,
            aws,
            bucket,
            external_s3,
            aliases,
            shared: vec![],
            scopes: vec!["remove"],
            note: String::new(),
        })
    }

    fn classify(&mut self, bucket_shared: bool) {
        if !self.shared.is_empty() {
            self.note = format!(
                "Shared with {}. Keep the server and remove only this agent from the list.",
                self.shared.join(", ")
            );
            return;
        }
        self.note=if self.provider=="local"{"No registered cloud server."}else{
            "Automatic deletion unavailable. Open the hosting account, verify the server and its other users, then remove it there."
        }.to_owned();
        if !self.configured || !identifier(&self.slug) || !identifier(&self.vm) {
            return;
        }
        let gce = self.provider == "gcp"
            && self.ip.is_empty()
            && self.vm == format!("{}-runner", self.slug)
            && identifier(&self.project)
            && identifier(&self.zone)
            && identifier(&self.region);
        let aws = self.provider == "aws" && identifier(&self.aws);
        let by_ip = self.ip.parse::<IpAddr>().is_ok()
            && (matches!(
                self.provider.as_str(),
                "digitalocean" | "hetzner" | "linode"
            ) || aws
                || self.provider == "azure" && identifier(&self.group));
        if gce || by_ip || self.provider == "fly" && identifier(&self.app) {
            self.scopes.push("vm");
            self.note="Review the provider ID before deleting. Check for other workloads outside this list.".to_owned();
        }
        if gce {
            self.scopes.push("vm-ui");
        }
        if !bucket_shared
            && bucket_name(&self.bucket)
            && (gce && self.bucket == format!("{}-{}", self.project, self.slug)
                || aws
                    && !self.external_s3
                    && self.bucket.starts_with(&format!("{}-state-", self.slug)))
        {
            self.scopes.push("storage");
        }
    }

    pub fn matches(&self, other: &Self, scope: &str) -> bool {
        self.dir == other.dir
            && self.identity == other.identity
            && self.raw == other.raw
            && self.scopes.contains(&scope)
    }

    pub fn summary(&self) -> String {
        let shared = self
            .shared
            .iter()
            .map(|s| quote(s))
            .collect::<Vec<_>>()
            .join(",");
        let scopes = self
            .scopes
            .iter()
            .map(|s| quote(s))
            .collect::<Vec<_>>()
            .join(",");
        format!(
            r#"{{"name":{},"dir":{},"slug":{},"host":{},"provider":{},"shared":[{}],"scopes":[{}],"note":{}}}"#,
            quote(&self.name),
            quote(&self.dir),
            quote(&self.slug),
            quote(&self.host),
            quote(&self.provider),
            shared,
            scopes,
            quote(&self.note)
        )
    }
}

fn absolute(s: &str) -> Result<PathBuf, &'static str> {
    let dir = PathBuf::from(s);
    if dir.is_absolute() {
        Ok(dir)
    } else {
        Err(REGISTRY)
    }
}

fn identity(dir: &Path) -> Result<PathBuf, &'static str> {
    match fs::canonicalize(dir) {
        Ok(path) => Ok(path),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(dir.to_owned()),
        Err(_) => Err(FILES),
    }
}

fn env_path(key: &str) -> Option<PathBuf> {
    env::var(key)
        .ok()
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
}

fn configured(dir: &Path, cwd: bool) -> io::Result<bool> {
    Ok(dir.join("agent.config.env").try_exists()?
        || dir.join("agent.config.env.example").try_exists()?
            && (!cwd || dir.join("src/cli.ts").try_exists()?))
}

impl Fleet {
    pub fn discover() -> Result<Self, &'static str> {
        let cwd = env::current_dir().map_err(|_| FILES)?;
        let home = cwd.join(
            env_path("LIFTOFF_HOME_DIR")
                .or_else(|| env_path(if cfg!(windows) { "USERPROFILE" } else { "HOME" }))
                .ok_or(FILES)?,
        );
        let path =
            env_path("LIFTOFF_REGISTRY_PATH").unwrap_or_else(|| home.join(".liftoff/agents.json"));
        let raw = optional_file(&path).map_err(|_| REGISTRY)?;
        let registry = json::parse(raw.as_deref().unwrap_or(r#"{"agents":[]}"#)).ok_or(REGISTRY)?;
        let mut dirs = Vec::new();
        for row in registry
            .field("agents")
            .and_then(Value::array)
            .ok_or(REGISTRY)?
        {
            for key in ["name", "slug", "addedAt", "updatedAt"] {
                row.string(key).ok_or(REGISTRY)?;
            }
            dirs.push(absolute(row.string("repoDir").ok_or(REGISTRY)?)?);
        }
        let root = home.join("CloudAgents");
        if root.try_exists().map_err(|_| FILES)? {
            let mut children = vec![];
            for item in fs::read_dir(root).map_err(|_| FILES)? {
                let entry = item.map_err(|_| FILES)?;
                if entry.file_type().map_err(|_| FILES)?.is_dir()
                    && configured(&entry.path(), false).map_err(|_| FILES)?
                {
                    children.push(entry.path());
                }
            }
            children.sort();
            dirs.extend(children);
        }
        if configured(&cwd, true).map_err(|_| FILES)? {
            dirs.push(cwd);
        }
        let mut hidden = HashSet::new();
        if let Some(removed) = registry.field("removed") {
            for item in removed.array().ok_or(REGISTRY)? {
                let dir = absolute(item.text().ok_or(REGISTRY)?)?;
                hidden.insert(identity(&dir)?);
                dirs.push(dir);
            }
        }
        let mut seen = HashSet::new();
        let mut agents = vec![];
        for dir in dirs {
            if !dir.try_exists().map_err(|_| FILES)? {
                continue;
            }
            let id = identity(&dir)?;
            if seen.insert(id.clone()) {
                agents.push(Agent::describe(&dir, id)?);
            }
        }
        // Hidden agents may still be running on the same server.
        for i in 0..agents.len() {
            let a = &agents[i];
            let mut shared = vec![];
            let mut bucket_shared = false;
            for peer in &agents {
                if peer.identity == a.identity {
                    continue;
                }
                if peer.aliases.iter().any(|alias| a.aliases.contains(alias)) {
                    shared.push(peer.name.clone());
                }
                bucket_shared |= peer.bucket == a.bucket;
            }
            agents[i].shared = shared;
            agents[i].classify(bucket_shared);
        }
        agents.retain(|a| !hidden.contains(&a.identity));
        Ok(Self {
            path,
            registry,
            agents,
        })
    }

    pub fn hide(mut self, selected: &Agent) -> Result<(), &'static str> {
        let Value::Object(map) = &mut self.registry else {
            return Err(REGISTRY);
        };
        let Some(Value::Array(entries)) = map.get_mut("agents") else {
            return Err(REGISTRY);
        };
        let mut keep = vec![];
        for row in entries.drain(..) {
            if identity(Path::new(row.string("repoDir").ok_or(REGISTRY)?))? != selected.identity {
                keep.push(row);
            }
        }
        *entries = keep;
        let Value::Array(removed) = map
            .entry("removed".to_owned())
            .or_insert_with(|| Value::Array(vec![]))
        else {
            return Err(REGISTRY);
        };
        removed.push(Value::String(selected.dir.clone()));
        let parent = self.path.parent().ok_or(FILES)?;
        fs::create_dir_all(parent).map_err(|_| FILES)?;
        let tmp = parent.join(format!(".agents.{}.tmp", std::process::id()));
        let mut options = fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut out = options.open(&tmp).map_err(|_| FILES)?;
        let result = writeln!(out, "{}", self.registry.encode());
        drop(out);
        if result.and_then(|_| fs::rename(&tmp, &self.path)).is_err() {
            let _ = fs::remove_file(tmp);
            return Err(FILES);
        }
        Ok(())
    }
}
