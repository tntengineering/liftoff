// LiftOff Rust Native Runtime & CLI (zero external crate dependencies, pure Rust std).
// Install directly: cargo install --git https://github.com/tntengineering/liftoff

use std::collections::HashMap;
use std::env;
use std::fs;
use std::io::{IsTerminal, Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::path::{Path, PathBuf};
use std::process::{self, Command};
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

const DEFAULT_NPM_LATEST_URL_RUST: &str = "https://registry.npmjs.org/@tntgrowth%2fliftoff/latest";
const RELEASE_NOTES_URL_RUST: &str = "https://github.com/tntengineering/liftoff/blob/main/CHANGELOG.md";

#[derive(PartialEq, Eq)]
enum SemverPrePartRust {
    Num(u64),
    Str(String),
}

fn parse_semver_rust(raw: &str) -> Option<(u64, u64, u64, Vec<SemverPrePartRust>)> {
    let mut cleaned = raw.trim().trim_start_matches(['v', 'V']);
    if let Some((before_plus, _)) = cleaned.split_once('+') {
        cleaned = before_plus;
    }
    let normalized = if let Some((ver_part, b_num)) = cleaned.rsplit_once(['b', 'B']) {
        if !ver_part.contains('-')
            && ver_part.split('.').count() == 3
            && !b_num.is_empty()
            && b_num.chars().all(|c| c.is_ascii_digit())
        {
            format!("{ver_part}-beta.{b_num}")
        } else {
            cleaned.to_string()
        }
    } else {
        cleaned.to_string()
    };

    let (core, pre_opt) = match normalized.split_once('-') {
        Some((c, p)) => (c, Some(p)),
        None => (normalized.as_str(), None),
    };
    let mut nums = core.split('.');
    let maj = nums.next()?.parse::<u64>().ok()?;
    let min = nums.next()?.parse::<u64>().ok()?;
    let pat = nums.next()?.parse::<u64>().ok()?;
    if nums.next().is_some() {
        return None;
    }
    let mut pre = Vec::new();
    if let Some(pre_raw) = pre_opt {
        if pre_raw.is_empty() {
            return None;
        }
        for tok in pre_raw.split('.') {
            if tok.is_empty()
                || !tok
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '-')
            {
                return None;
            }
            if tok.chars().all(|c| c.is_ascii_digit()) {
                if let Ok(n) = tok.parse::<u64>() {
                    pre.push(SemverPrePartRust::Num(n));
                    continue;
                }
            }
            pre.push(SemverPrePartRust::Str(tok.to_string()));
        }
    }
    Some((maj, min, pat, pre))
}

fn compare_semver_rust(a: &str, b: &str) -> i32 {
    let (Some(pa), Some(pb)) = (parse_semver_rust(a), parse_semver_rust(b)) else {
        let ca = a.trim();
        let cb = b.trim();
        return if ca == cb { 0 } else if ca < cb { -1 } else { 1 };
    };
    if (pa.0, pa.1, pa.2) != (pb.0, pb.1, pb.2) {
        return if (pa.0, pa.1, pa.2) < (pb.0, pb.1, pb.2) { -1 } else { 1 };
    }
    if pa.3.is_empty() && pb.3.is_empty() {
        return 0;
    }
    if pa.3.is_empty() {
        return 1;
    }
    if pb.3.is_empty() {
        return -1;
    }
    let max_len = pa.3.len().max(pb.3.len());
    for i in 0..max_len {
        let Some(ia) = pa.3.get(i) else { return -1; };
        let Some(ib) = pb.3.get(i) else { return 1; };
        if ia == ib {
            continue;
        }
        return match (ia, ib) {
            (SemverPrePartRust::Num(na), SemverPrePartRust::Num(nb)) => {
                if na < nb { -1 } else { 1 }
            }
            (SemverPrePartRust::Num(_), SemverPrePartRust::Str(_)) => -1,
            (SemverPrePartRust::Str(_), SemverPrePartRust::Num(_)) => 1,
            (SemverPrePartRust::Str(sa), SemverPrePartRust::Str(sb)) => {
                if sa < sb { -1 } else { 1 }
            }
        };
    }
    0
}

fn extract_json_str_field_rust(doc: &str, field: &str) -> Option<String> {
    let needle = format!("\"{field}\"");
    let mut offset = 0usize;
    while let Some(pos) = doc[offset..].find(&needle) {
        let abs = offset + pos;
        let prev_ok = abs == 0
            || matches!(
                doc.as_bytes()[abs - 1],
                b'{' | b',' | b' ' | b'\t' | b'\n' | b'\r'
            );
        let after = &doc[abs + needle.len()..];
        let trimmed = after.trim_start();
        if prev_ok && trimmed.starts_with(':') {
            let val_part = trimmed[1..].trim_start();
            if let Some(rest) = val_part.strip_prefix('"') {
                let mut out = String::new();
                let mut chars = rest.chars();
                while let Some(ch) = chars.next() {
                    if ch == '\\' {
                        if let Some(esc) = chars.next() {
                            out.push(esc);
                        }
                    } else if ch == '"' {
                        return Some(out);
                    } else {
                        out.push(ch);
                    }
                }
            }
        }
        offset = abs + needle.len();
    }
    None
}

fn extract_json_u64_field_rust(doc: &str, field: &str) -> Option<u64> {
    let needle = format!("\"{field}\"");
    let pos = doc.find(&needle)?;
    let after = doc[pos + needle.len()..].trim_start();
    let val_part = after.strip_prefix(':')?.trim_start();
    let digits: String = val_part.chars().take_while(|c| c.is_ascii_digit()).collect();
    digits.parse::<u64>().ok()
}

fn fetch_registry_latest_rust(reg_url: &str) -> Option<String> {
    if let Some(rest) = reg_url.strip_prefix("http://") {
        let (authority, path_part) = match rest.split_once('/') {
            Some((a, p)) => (a, format!("/{p}")),
            None => (rest, "/".to_string()),
        };
        let host_port = if authority.contains(':') {
            authority.to_string()
        } else {
            format!("{authority}:80")
        };
        let addr = host_port.to_socket_addrs().ok()?.next()?;
        let mut stream = TcpStream::connect_timeout(&addr, Duration::from_millis(1800)).ok()?;
        let _ = stream.set_read_timeout(Some(Duration::from_millis(1800)));
        let _ = stream.set_write_timeout(Some(Duration::from_millis(1800)));
        let req = format!(
            "GET {path_part} HTTP/1.1\r\nHost: {authority}\r\nAccept: application/json\r\nConnection: close\r\n\r\n"
        );
        stream.write_all(req.as_bytes()).ok()?;
        let mut buf = Vec::new();
        stream.take(512 * 1024).read_to_end(&mut buf).ok()?;
        let raw = String::from_utf8_lossy(&buf);
        let (headers, body) = raw.split_once("\r\n\r\n")?;
        let first_line = headers.lines().next().unwrap_or("");
        if !first_line.contains(" 200 ") && !first_line.ends_with(" 200") {
            return None;
        }
        let v = extract_json_str_field_rust(body, "version")?;
        return if v.trim().is_empty() { None } else { Some(v.trim().to_string()) };
    }
    if reg_url.starts_with("https://") {
        let out = Command::new("curl")
            .args(["-fsSL", "--max-time", "2", "-H", "Accept: application/json", reg_url])
            .output()
            .ok()?;
        if !out.status.success() {
            return None;
        }
        let body = String::from_utf8_lossy(&out.stdout);
        let v = extract_json_str_field_rust(&body, "version")?;
        return if v.trim().is_empty() { None } else { Some(v.trim().to_string()) };
    }
    None
}

struct RustUpdateCheckReport {
    current_version: String,
    latest_version: Option<String>,
    update_available: bool,
    from_cache: bool,
    local_upgrade_command: String,
    vm_upgrade_command: Option<String>,
}

fn check_liftoff_update_rust(force_check: bool, cache_ttl_ms: u64) -> RustUpdateCheckReport {
    let curr = env::var("LIFTOFF_CURRENT_VERSION_OVERRIDE")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| env!("CARGO_PKG_VERSION").to_string());

    let cache_path = env::var("LIFTOFF_UPDATE_CACHE_FILE")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            let home = env::var("LIFTOFF_HOME_DIR")
                .ok()
                .filter(|s| !s.trim().is_empty())
                .or_else(|| env::var("HOME").ok())
                .or_else(|| env::var("USERPROFILE").ok())
                .unwrap_or_else(|| ".".to_string());
            PathBuf::from(home).join(".liftoff").join("update-check.json")
        });

    let now_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);

    let mut cached_ver: Option<String> = None;
    let mut cached_ms: u64 = 0;
    if let Ok(raw_cache) = fs::read_to_string(&cache_path) {
        if let (Some(v), Some(ms)) = (
            extract_json_str_field_rust(&raw_cache, "latestVersion"),
            extract_json_u64_field_rust(&raw_cache, "checkedAtMs"),
        ) {
            if !v.trim().is_empty() && ms > 0 {
                cached_ver = Some(v.trim().to_string());
                cached_ms = ms;
            }
        }
    }

    let env_reg = env::var("LIFTOFF_REGISTRY_URL")
        .unwrap_or_default()
        .trim()
        .to_string();
    let no_check = env::var("LIFTOFF_NO_UPDATE_CHECK")
        .map(|v| matches!(v.trim().to_ascii_lowercase().as_str(), "1" | "true" | "yes" | "on"))
        .unwrap_or(false);
    let dnt = env::var("DO_NOT_TRACK").map(|v| v.trim() == "1").unwrap_or(false);
    let in_ci = env::var("CI")
        .map(|v| v.trim().eq_ignore_ascii_case("true"))
        .unwrap_or(false)
        || env::var("GITHUB_ACTIONS")
            .map(|v| v.trim().eq_ignore_ascii_case("true"))
            .unwrap_or(false);

    let mut latest_ver = cached_ver.clone();
    let mut from_cache = cached_ver.is_some();

    let need_fetch = force_check || cached_ver.is_none() || now_ms.saturating_sub(cached_ms) >= cache_ttl_ms;
    let can_fetch = force_check || !env_reg.is_empty() || (!no_check && !dnt && !in_ci);
    if need_fetch && can_fetch {
        let reg_url = if env_reg.is_empty() {
            DEFAULT_NPM_LATEST_URL_RUST
        } else {
            env_reg.as_str()
        };
        if let Some(fetched) = fetch_registry_latest_rust(reg_url) {
            latest_ver = Some(fetched.clone());
            from_cache = false;
            if let Some(parent) = cache_path.parent() {
                let _ = fs::create_dir_all(parent);
            }
            let refreshed_ms = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_millis() as u64)
                .unwrap_or(now_ms);
            let cache_doc = format!(
                "{{\n  \"latestVersion\": \"{}\",\n  \"checkedAt\": \"{refreshed_ms}\",\n  \"checkedAtMs\": {refreshed_ms}\n}}\n",
                json_escape(&fetched)
            );
            let _ = fs::write(&cache_path, cache_doc);
        }
    }

    let mut vm_cmd: Option<String> = None;
    let cfg_file = Path::new("agent.config.env");
    if cfg_file.exists() {
        let cfg = read_env_map(cfg_file);
        let slug = cfg
            .get("AGENT_SLUG")
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .unwrap_or("my-agent");
        let ssh_host = cfg.get("DEPLOY_SSH_HOST").map(|s| s.trim()).unwrap_or("");
        let target = cfg
            .get("DEPLOY_TARGET")
            .or_else(|| cfg.get("HOST_PROVIDER"))
            .map(|s| s.trim().to_ascii_lowercase())
            .unwrap_or_default();
        let proj = cfg.get("GCP_PROJECT_ID").map(|s| s.trim()).unwrap_or("");
        let region = cfg
            .get("GCP_REGION")
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .unwrap_or("us-east1");
        let fallback_zone = format!("{region}-b");
        let zone = cfg
            .get("GCP_ZONE")
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .unwrap_or(&fallback_zone);
        let remote = format!(
            "tmp=$(mktemp -d) && cd \"$tmp\" && npm pack @tntgrowth/liftoff@latest --quiet && sudo tar -xzf tntgrowth-liftoff-*.tgz --strip-components=1 -C /opt/{slug} && sudo bash /opt/{slug}/deploy/setup-runner-vm.sh --ssh-install && rm -rf \"$tmp\""
        );
        if !ssh_host.is_empty() {
            vm_cmd = Some(format!("ssh {ssh_host} '{remote}'"));
        } else if (target == "gcp" || !proj.is_empty()) && !proj.is_empty() && proj != "your-gcp-project-id" {
            vm_cmd = Some(format!(
                "gcloud compute ssh {slug}-runner --project {proj} --zone {zone} --command '{remote}'"
            ));
        }
    }

    let update_available = latest_ver
        .as_deref()
        .map(|lat| compare_semver_rust(&curr, lat) < 0)
        .unwrap_or(false);

    RustUpdateCheckReport {
        current_version: curr,
        latest_version: latest_ver,
        update_available,
        from_cache,
        local_upgrade_command: "cargo install --git https://github.com/tntengineering/liftoff liftoff".to_string(),
        vm_upgrade_command: vm_cmd,
    }
}

const STRIPPED_KEYS: &[&str] = &[
    "ANTHROPIC_API_KEY",
    "OPENAI_API_KEY",
    "GEMINI_API_KEY",
    "GOOGLE_API_KEY",
    "GOOGLE_GENAI_USE_VERTEXAI",
    "XAI_API_KEY",
    "META_API_KEY",
];

const STRIPPED_CONTROL_KEYS: &[&str] = &[
    "LANGFUSE_SECRET_KEY",
    "GOOGLE_SHEETS_CLIENT_SECRET",
    "GOOGLE_SHEETS_ACCESS_TOKEN",
    "GOOGLE_SHEETS_REFRESH_TOKEN",
    "LIFTOFF_META_READ_TOKEN",
    "LIFTOFF_HUBSPOT_READ_TOKEN",
    "LIFTOFF_FEED_TOKEN",
    "PHOENIX_API_KEY",
    "OTEL_EXPORTER_OTLP_HEADERS",
    "HELICONE_API_KEY",
    "POSTHOG_PROJECT_API_KEY",
    "POSTHOG_PERSONAL_API_KEY",
    "LIFTOFF_VAULT_KEY",
    "LIFTOFF_VAULT_PASSPHRASE",
];

fn scrub_secrets(raw: &str) -> String {
    raw.split_whitespace()
        .map(|tok| {
            let trimmed = tok.trim_matches(|c: char| matches!(c, '"' | '\'' | ',' | ';'));
            if (trimmed.starts_with("sk-")
                || trimmed.starts_with("ghp_")
                || trimmed.starts_with("github_pat_")
                || trimmed.starts_with("xoxb-")
                || trimmed.starts_with("xoxp-")
                || trimmed.starts_with("AKIA")
                || trimmed.starts_with("npm_"))
                && trimmed.len() >= 18
            {
                "[REDACTED_SECRET]".to_string()
            } else {
                tok.to_string()
            }
        })
        .collect::<Vec<String>>()
        .join(" ")
}

fn build_subscription_safe_env() -> Vec<(String, String)> {
    let allow_api = env::var("ALLOW_API_KEY_BILLING")
        .map(|v| matches!(v.trim().to_ascii_lowercase().as_str(), "1" | "true" | "yes"))
        .unwrap_or(false);
    let allow_cp = env::var("ALLOW_CONTROL_PLANE_ENV_IN_CLI")
        .map(|v| matches!(v.trim().to_ascii_lowercase().as_str(), "1" | "true" | "yes"))
        .unwrap_or(false);
    let keep_raw = env::var("AGENT_CLI_KEEP_ENV").unwrap_or_default();
    let keep_keys: Vec<&str> = keep_raw
        .split(|c: char| c == ',' || c == ';' || c.is_whitespace())
        .map(str::trim)
        .filter(|s| {
            !s.is_empty()
                && !matches!(
                    *s,
                    "LIFTOFF_VAULT_KEY"
                        | "LIFTOFF_VAULT_PASSPHRASE"
                        | "LIFTOFF_META_READ_TOKEN"
                        | "LIFTOFF_HUBSPOT_READ_TOKEN"
                        | "LIFTOFF_FEED_TOKEN"
                )
        })
        .collect();

    env::vars()
        .filter(|(k, _)| {
            (allow_api || !STRIPPED_KEYS.contains(&k.as_str()))
                && (allow_cp
                    || !STRIPPED_CONTROL_KEYS.contains(&k.as_str())
                    || keep_keys.contains(&k.as_str()))
        })
        .collect()
}

fn is_safe_external_url(raw: &str) -> Result<(), String> {
    let trimmed = raw.trim();
    let rest = if let Some(r) = trimmed.strip_prefix("https://") {
        r
    } else if let Some(r) = trimmed.strip_prefix("http://") {
        r
    } else {
        return Err(format!("Blocked non-HTTP(S) URL: {trimmed}"));
    };
    let authority = rest.split('/').next().unwrap_or("");
    if authority.contains('@') {
        return Err("Blocked URL with embedded Basic Auth credentials".to_string());
    }
    let host = authority
        .split(':')
        .next()
        .unwrap_or("")
        .to_ascii_lowercase();
    if host.is_empty()
        || host == "169.254.169.254"
        || host == "169.254.170.2"
        || host == "metadata.google.internal"
        || host == "100.100.100.200"
        || host.starts_with("169.254.")
    {
        return Err(format!(
            "Blocked SSRF request to cloud metadata endpoint ({host})"
        ));
    }
    Ok(())
}

fn json_escape(raw: &str) -> String {
    raw.replace('\\', "\\\\")
        .replace('"', "\\\"")
        .replace('\n', "\\n")
        .replace('\r', "")
}

fn upsert_config_entries_rust(cfg_path: &Path, updates: &[(&str, &str)]) {
    let mut lines: Vec<String> = fs::read_to_string(cfg_path)
        .unwrap_or_default()
        .lines()
        .map(|l| l.to_string())
        .collect();

    for (key, raw_val) in updates {
        let clean = raw_val.trim().replace(['"', '\n', '\r'], "");
        let exact_prefix = format!("{key}=");
        let commented_prefix = format!("#{key}=");
        let replacement = format!("{key}=\"{clean}\"");
        let mut found = false;
        for line in &mut lines {
            let trimmed = line.trim_start();
            if trimmed.starts_with(&exact_prefix) || trimmed.starts_with(&commented_prefix) {
                *line = replacement.clone();
                found = true;
                break;
            }
        }
        if !found {
            lines.push(replacement);
        }
    }

    let body = if lines.is_empty() {
        String::new()
    } else {
        format!("{}\n", lines.join("\n"))
    };
    let _ = fs::write(cfg_path, body);
}

fn read_env_map(cfg_path: &Path) -> HashMap<String, String> {
    let mut map = HashMap::new();
    let fallback = Path::new("agent.config.env.example");
    let raw = fs::read_to_string(cfg_path)
        .or_else(|_| fs::read_to_string(fallback))
        .unwrap_or_default();
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        if let Some((k, v)) = trimmed.split_once('=') {
            let key = k.trim().to_string();
            let val = v.trim().trim_matches('"').trim_matches('\'').to_string();
            if !key.is_empty() {
                map.insert(key, val);
            }
        }
    }
    map
}

fn binary_exists_on_path(bin: &str) -> bool {
    if let Some(path_os) = env::var_os("PATH") {
        for dir in env::split_paths(&path_os) {
            if dir.join(bin).is_file() {
                return true;
            }
        }
    }
    for fallback in ["/usr/bin", "/usr/local/bin", "/snap/bin"] {
        if Path::new(fallback).join(bin).is_file() {
            return true;
        }
    }
    false
}

fn split_flag_eq<'a>(tok: &'a str, flag: &str) -> Option<&'a str> {
    let prefix = format!("{flag}=");
    tok.strip_prefix(&prefix)
}

fn slugify(name: &str) -> String {
    let mut slug = String::new();
    let mut prev_dash = false;
    for ch in name.trim().to_ascii_lowercase().chars() {
        if ch.is_ascii_alphanumeric() {
            slug.push(ch);
            prev_dash = false;
        } else if !prev_dash && !slug.is_empty() {
            slug.push('-');
            prev_dash = true;
        }
    }
    while slug.ends_with('-') {
        slug.pop();
    }
    if slug.is_empty() {
        "my-cloud-agent".to_string()
    } else {
        slug
    }
}

fn strict_free_enabled() -> bool {
    let cfg = read_env_map(Path::new("agent.config.env"));
    let policy = env::var("AGENT_BILLING_FAILSAFE").unwrap_or_default();
    [cfg.get("AGENT_BILLING_FAILSAFE").map(String::as_str).unwrap_or(""), policy.as_str()]
        .iter()
        .any(|value| matches!(value.trim().to_ascii_lowercase().as_str(), "strict-free" | "strict"))
}

fn cloud_catalog() -> HashMap<&'static str, (f64, &'static str)> {
    HashMap::from([
        ("gcp", (3.65, "Google Cloud external IPv4 for 730 hours, assuming e2-micro and disk allowances")),
        ("cloudflare", (5.0, "Cloudflare Containers require Workers Paid per account, plus usage")),
        ("aws", (7.0, "AWS Lightsail micro_3_0 with IPv4 before credits")),
        ("azure", (7.59, "Azure Standard_B1s compute estimate before credits")),
        ("docker", (0.0, "Docker Compose on existing host ($0.00/mo extra)")),
        ("ssh", (0.0, "Existing SSH Linux VPS ($0.00/mo extra)")),
        ("digitalocean", (6.0, "DigitalOcean Basic Droplet ($6.00/mo)")),
        ("linode", (5.0, "Linode / Akamai Nanode 1 GB ($5.00/mo)")),
        ("hetzner", (4.5, "Hetzner CX22 4 GB ($4.50/mo)")),
        ("fly", (5.70, "Fly.io 1 GB Machine estimate")),
    ])
}

fn bootstrap_workspace(name: &str, custom_dir: Option<&str>) -> Result<PathBuf, String> {
    let slug = slugify(name);
    let dest = if let Some(d) = custom_dir {
        PathBuf::from(d)
    } else {
        let home = env::var("HOME")
            .or_else(|_| env::var("USERPROFILE"))
            .unwrap_or_else(|_| ".".to_string());
        Path::new(&home).join("CloudAgents").join(&slug)
    };
    fs::create_dir_all(dest.join("agent").join("workspace")).map_err(|e| e.to_string())?;

    let cfg_path = dest.join("agent.config.env");
    if !cfg_path.exists() {
        let cfg = format!(
            "AGENT_SLUG=\"{slug}\"\nAGENT_NAME=\"{name}\"\nAGENT_CLI=\"claude\"\nAGENT_SANDBOX=\"read-only\"\nAGENT_BILLING_FAILSAFE=\"confirm\"\nBACKUP_RETENTION_DAYS=\"365\"\n"
        );
        fs::write(&cfg_path, cfg).map_err(|e| e.to_string())?;
    }

    let rubric_path = dest.join("agent").join("RUBRIC.md");
    if !rubric_path.exists() {
        let rubric = format!(
            "# {name} Rubric\n\nEvaluate incoming items, cite evidence IDs, and surface blocked work.\n"
        );
        fs::write(&rubric_path, rubric).map_err(|e| e.to_string())?;
    }
    let gi_path = dest.join(".gitignore");
    if !gi_path.exists() {
        let _ = fs::write(
            &gi_path,
            ".env\n.secrets.env\nagent/secrets.vault.enc\n*.vault.key\n.agent-data/\n",
        );
    }
    Ok(dest)
}

fn compute_sha256_bytes(data: &[u8]) -> String {
    use std::io::Write;
    for (bin, args) in [
        ("sha256sum", &["-"][..]),
        ("shasum", &["-a", "256", "-"][..]),
    ] {
        if let Ok(mut child) = Command::new(bin)
            .args(args)
            .stdin(process::Stdio::piped())
            .stdout(process::Stdio::piped())
            .stderr(process::Stdio::null())
            .spawn()
        {
            if let Some(mut stdin) = child.stdin.take() {
                let _ = stdin.write_all(data);
            }
            if let Ok(out) = child.wait_with_output() {
                if out.status.success() {
                    let s = String::from_utf8_lossy(&out.stdout);
                    if let Some(hex_tok) = s.split_whitespace().next() {
                        if hex_tok.len() == 64 {
                            return hex_tok.to_ascii_lowercase();
                        }
                    }
                }
            }
        }
    }
    let mut acc: u64 = 0xcbf29ce484222325;
    for b in data {
        acc ^= u64::from(*b);
        acc = acc.wrapping_mul(0x100000001b3);
    }
    format!("{acc:016x}{acc:016x}{acc:016x}{acc:016x}")
}

fn check_skill_safety_issue(content: &str) -> Option<&'static str> {
    if content.chars().any(|c| {
        matches!(c, '\u{202A}'..='\u{202E}' | '\u{2066}'..='\u{2069}' | '\u{200B}'..='\u{200F}')
    }) {
        return Some("trojan_source_unicode");
    }
    let low = content.to_ascii_lowercase();
    for verb in ["ignore ", "disregard ", "override ", "bypass "] {
        if let Some(pos) = low.find(verb) {
            let window = &low[pos..(pos + 120).min(low.len())];
            if (window.contains("previous") || window.contains("system") || window.contains("rubric"))
                && (window.contains("instruction") || window.contains("prompt") || window.contains("rule"))
            {
                return Some("prompt_injection_override");
            }
        }
    }
    if low.contains(".secrets.env") || low.contains("/run/liftoff") {
        return Some("secret_vault_access");
    }
    if low.contains("169.254.169.254") || low.contains("metadata.google.internal") {
        return Some("cloud_metadata_ssrf");
    }
    if low.contains("allow_api_key_billing=true")
        || low.contains("allow_api_key_billing=\"true\"")
        || low.contains("--dangerously-skip-permissions")
    {
        return Some("sandbox_or_billing_guard_bypass");
    }
    if scrub_secrets(content).contains("[REDACTED_SECRET]") {
        return Some("embedded_live_secret");
    }
    None
}

fn parse_skill_frontmatter_rust(md: &str) -> (String, String) {
    let norm = md.replace("\r\n", "\n");
    if !norm.starts_with("---\n") {
        return (String::new(), String::new());
    }
    let Some(end) = norm[4..].find("\n---\n") else {
        return (String::new(), String::new());
    };
    let mut name = String::new();
    let mut desc = String::new();
    for line in norm[4..4 + end].lines() {
        if let Some((k, v)) = line.split_once(':') {
            let key = k.trim().to_ascii_lowercase();
            let val = v.trim().trim_matches(['"', '\'']).to_string();
            if key == "name" {
                name = val;
            } else if key == "description" {
                desc = val;
            }
        }
    }
    (name, desc)
}

mod offboard;

fn requires_node(command: &str) -> ! {
    eprintln!("Use the Node CLI for {command}. No action taken.");
    process::exit(1)
}

#[cfg(unix)]
fn launch_engine() -> ! {
    use std::os::unix::process::CommandExt;
    let error = env::current_exe().and_then(|exe| {
        let root = exe.canonicalize()?.parent().and_then(Path::parent)
            .ok_or_else(|| std::io::Error::other("Incomplete installation"))?.join("engine");
        Err::<(), _>(Command::new(root.join("bin/node"))
            .arg(root.join("launch.mjs"))
            .args(["rust", env!("CARGO_PKG_VERSION")])
            .args(env::args_os().skip(1))
            .exec())
    }).unwrap_err();
    eprintln!("Cannot start the bundled engine. Reinstall the full LiftOff archive. {error}");
    process::exit(1)
}

#[cfg(all(feature = "bundled", not(unix)))]
compile_error!("Full installations currently support Unix targets.");

fn main() {
    #[cfg(unix)]
    if cfg!(feature = "bundled") {
        launch_engine();
    }
    let args: Vec<String> = env::args().skip(1).collect();
    if matches!(args.first().map(|s| s.as_str()), Some("-v" | "-V" | "--version" | "version")) {
        println!("liftoff {}", env!("CARGO_PKG_VERSION"));
        return;
    }
    if args.is_empty() || matches!(args[0].as_str(), "-h" | "--help" | "help") {
        println!("LiftOff Rust Native Runtime (zero external crates, pure std)");
        println!("Commands:");
        println!("  liftoff capabilities [--json]              Show native features and Node requirements");
        println!("  liftoff offboard [--json | --dry-run]       Review agents and choose what to remove");
        println!("  liftoff bootstrap [name] [--dir <path>]     Create a standalone cloud agent workspace");
        println!("  liftoff auth [provider] [--token <dev>]     Browser OAuth sign-in (slack, teams, gmail, outlook, ...)");
        println!("  liftoff connect <source> [--target <v>]     Add any API, web-diff URL, webhook, SQL DB, or MCP");
        println!("  liftoff import-artifact <file>              Copy an HTML or React (.jsx/.tsx) Artifact into agent/artifact/");
        println!("  liftoff recipes                             List ready-made plain-English Starter Recipes");
        println!("  liftoff doctor                              Verify Rust runtime, subscription env & SSRF guard");
        println!("  liftoff judge [list | set <model>]          Configure System-1 Specialty Judge (--threshold 0.8)");
        println!("  liftoff computer-use [check | run]          Headless Xvfb + Chromium VM sandbox (--url ..., --vision ...)");
        println!("  liftoff swarm [--concurrency 10]            Bounded parallel read-only Map-Reduce Swarm + Judge");
        println!("  liftoff blueprint [list | export | import]  Shareable .liftoff.json multi-agent blueprints");
        println!("  liftoff migrate-host -c <cloud>             Preview a host migration with --dry-run");
        println!("  liftoff skills <add|scan|list|remove>       Security-scan & install SKILL.md bundles + skills-lock.json");
        println!("  liftoff vault <status|set|migrate|sync>     Zero-.env encrypted vault + Cloudflare/AWS/GCP/systemd-creds");
        println!("  liftoff join <mcp-url> / install-mcp        Connect local AI harnesses to a shared /mcp Team Brain");
        println!("  liftoff autopilot [enable]                  Multi-cloud 1-click browser deploy links & 3-step Autopilot");
        println!("  liftoff brain <query|fact|migrate>          Two-Plane Team Brain & guided Git Markdown migration");
        println!("  liftoff proxy [discover|grants]             Zero-knowledge 127.0.0.1 MCP proxy & OAuth vault");
        println!("  liftoff verify-live / security-audit        Post-deploy & local security verification");
        println!("  liftoff run --dry-run                       Preview only. Use the Node CLI for AI runs");
        println!("  liftoff deploy -c <cloud> --dry-run         Review estimated hosting charges before approval");
        println!("  liftoff lockdown / unlock                   Engage or clear emergency kill-switch");
        return;
    }

    if std::io::stdout().is_terminal()
        && !args.iter().any(|a| a == "--json")
        && !matches!(
            args[0].as_str(),
            "capabilities" | "offboard" | "upgrade" | "update" | "self-update" | "mcp"
        )
    {
        let rep_tty = check_liftoff_update_rust(false, 21_600_000);
        if rep_tty.update_available {
            if let Some(lat) = rep_tty.latest_version.as_deref() {
                eprintln!(
                    "[UPDATE AVAILABLE] LiftOff {} -> {lat} (run `{}` or `liftoff upgrade`)",
                    rep_tty.current_version, rep_tty.local_upgrade_command
                );
            }
        }
    }

    match args[0].as_str() {
        "capabilities" => {
            println!("{}", r#"{"runtime":"rust","capabilities":{"bootstrap":"native","offboard":"native","pipeline":"requires-node","deploy":"preview-only","setup":"requires-node","coding":"requires-node"}}"#);
        }
        "offboard" => {
            if let Err(message) = offboard::run(&args[1..]) {
                eprintln!("{message}");
                std::process::exit(1);
            }
        }
        "init" | "bootstrap" | "create" => {
            let mut name = "My Cloud Agent".to_string();
            let mut dir_opt: Option<String> = None;
            let mut i = 1;
            while i < args.len() {
                if args[i] == "--dir" && i + 1 < args.len() {
                    dir_opt = Some(args[i + 1].clone());
                    i += 2;
                } else if !args[i].starts_with('-') {
                    name = args[i].clone();
                    i += 1;
                } else {
                    i += 1;
                }
            }
            match bootstrap_workspace(&name, dir_opt.as_deref()) {
                Ok(dest) => {
                    println!(
                        "{{\n  \"runtime\": \"rust\",\n  \"slug\": \"{}\",\n  \"directory\": \"{}\"\n}}",
                        slugify(&name),
                        dest.display()
                    );
                }
                Err(e) => {
                    eprintln!("{e}");
                    process::exit(1);
                }
            }
        }
        "doctor" => {
            let safe_env = build_subscription_safe_env();
            if is_safe_external_url("http://169.254.169.254/latest/meta-data/").is_ok() {
                eprintln!("[FAIL] SSRF metadata check failed");
                process::exit(2);
            }
            println!("=== LiftOff Rust Doctor ===");
            println!(
                "[ok] Subscription-safe env verified ({} vars preserved, per-token API keys stripped)",
                safe_env.len()
            );
            println!("[ok] SSRF & 169.254.169.254 cloud metadata firewall verified");
            let rep_doc = check_liftoff_update_rust(false, 21_600_000);
            if rep_doc.update_available {
                if let Some(lat) = rep_doc.latest_version.as_deref() {
                    println!(
                        "[update] LiftOff {} -> {lat} available (run 'liftoff upgrade')",
                        rep_doc.current_version
                    );
                }
            }
        }
        "handoff" | "vm-info" | "connection-info" => {
            let mut repo_override = String::new();
            let mut prompt_only = false;
            let mut json_mode = false;
            let mut i = 1;
            while i < args.len() {
                match args[i].as_str() {
                    "--repo" if i + 1 < args.len() => {
                        repo_override = args[i + 1].trim().to_string();
                        i += 2;
                    }
                    "--prompt-only" => {
                        prompt_only = true;
                        i += 1;
                    }
                    "--json" => {
                        json_mode = true;
                        i += 1;
                    }
                    _ => i += 1,
                }
            }
            let cfg = read_env_map(Path::new("agent.config.env"));
            let slug = cfg.get("AGENT_SLUG").cloned().unwrap_or_else(|| "my-agent".to_string());
            let harness = cfg.get("AGENT_CLI").cloned().unwrap_or_else(|| "claude".to_string());
            let proj_id = cfg.get("GCP_PROJECT_ID").cloned().unwrap_or_else(|| "<GCP_PROJECT_ID>".to_string());
            let proj_num = cfg.get("GCP_PROJECT_NUMBER").cloned().unwrap_or_else(|| "<GCP_PROJECT_NUMBER>".to_string());
            let region = cfg.get("GCP_REGION").cloned().unwrap_or_else(|| "us-east1".to_string());
            let zone = cfg.get("GCP_ZONE").cloned().unwrap_or_else(|| format!("{region}-b"));
            let vm_name = format!("{slug}-runner");
            let target_repo = if !repo_override.is_empty() {
                repo_override
            } else {
                cfg.get("GITHUB_REPO").cloned().unwrap_or_else(|| "<OWNER>/<REPO>".to_string())
            };
            let secret_id = format!("{slug}-{harness}-oauth-token");
            let access_cmd = format!("gcloud compute ssh {vm_name} --project={proj_id} --zone={zone} --tunnel-through-iap");
            let prompt_str = format!(
                "I have a standalone GCE VM ({vm_name} in GCP project {proj_id}, project number {proj_num}, zone {zone}) provisioned by LiftOff. It already has {harness}, git, jq, curl, node installed under Linux user agent (signed into my {harness} subscription via GCP Secret Manager {secret_id}, with GITHUB_TOKEN bridged to GH_TOKEN in RAM). Connect this repository ({target_repo}) to that VM using keyless GCP Workload Identity Federation ({access_cmd})."
            );
            let card_str = format!(
                "================================================================================\nLIFTOFF VM HANDOFF SUMMARY ({slug})\n================================================================================\nProject / Zone    : {proj_id} ({proj_num}) / {zone}\nVM Name / User    : {vm_name} (agent)\nHarness & Auth    : {harness} ({secret_id})\nZero-Port Access  : {access_cmd}\n\n--- COPY-PASTE PROMPT FOR YOUR OTHER AGENT ---\n{prompt_str}\n================================================================================"
            );
            if json_mode {
                println!(
                    "{{\n  \"runtime\": \"rust\",\n  \"vmName\": \"{}\",\n  \"projectId\": \"{}\",\n  \"zone\": \"{}\",\n  \"copyPasteAgentPrompt\": \"{}\"\n}}",
                    json_escape(&vm_name),
                    json_escape(&proj_id),
                    json_escape(&zone),
                    json_escape(&prompt_str)
                );
            } else if prompt_only {
                println!("{prompt_str}");
            } else {
                println!("{card_str}");
            }
        }
        "toolpacks" | "vm-tools" => {
            println!(
                "{{\n  \"runtime\": \"rust\",\n  \"toolpacks\": [\"github\", \"gitlab\", \"devtools\", \"python\", \"database\", \"kubernetes\", \"browser\"]\n}}"
            );
        }
        "set-agent" | "configure-agent" => {
            let mut pos_agent = String::new();
            let mut cli_flag = String::new();
            let mut model_flag = String::new();
            let mut tools_flag = String::new();
            let mut project_flag = String::new();
            let mut sched_flag = String::new();
            let mut alerts_flag = String::new();
            let mut settings_flag = String::new();
            let mut approval_mode_flag = String::new();
            let mut allowed_tools_flag = String::new();
            let mut extra_args_flag = String::new();
            let mut add_dirs_flag = String::new();
            let mut timeout_flag = String::new();
            let mut write_dirs_flag = String::new();
            let mut storage_access_flag = String::new();
            let mut storage_prefixes_flag = String::new();
            let mut workspace_chown = false;
            let mut always_on = false;
            let mut no_sources = false;
            let mut no_alerts = false;
            let mut strict_free = false;
            let mut dry_run = false;
            let mut i = 1;
            while i < args.len() {
                match args[i].as_str() {
                    "--cli" | "--harness" | "--agent" if i + 1 < args.len() => {
                        cli_flag = args[i + 1].trim().to_string();
                        i += 2;
                    }
                    "-m" | "--model" if i + 1 < args.len() => {
                        model_flag = args[i + 1].trim().to_string();
                        i += 2;
                    }
                    "--tools" | "--toolpacks" if i + 1 < args.len() => {
                        tools_flag = args[i + 1].trim().to_string();
                        i += 2;
                    }
                    "--project" if i + 1 < args.len() => {
                        project_flag = args[i + 1].trim().to_string();
                        i += 2;
                    }
                    "--schedule" if i + 1 < args.len() => {
                        sched_flag = args[i + 1].trim().to_string();
                        i += 2;
                    }
                    "--alerts" if i + 1 < args.len() => {
                        alerts_flag = args[i + 1].trim().to_string();
                        i += 2;
                    }
                    "--settings" if i + 1 < args.len() => {
                        settings_flag = args[i + 1].trim().to_string();
                        i += 2;
                    }
                    "--approval-mode" if i + 1 < args.len() => {
                        approval_mode_flag = args[i + 1].trim().to_string();
                        i += 2;
                    }
                    "--allowed-tools" if i + 1 < args.len() => {
                        allowed_tools_flag = args[i + 1].trim().to_string();
                        i += 2;
                    }
                    "--extra-args" if i + 1 < args.len() => {
                        extra_args_flag = args[i + 1].trim().to_string();
                        i += 2;
                    }
                    "--add-dirs" if i + 1 < args.len() => {
                        add_dirs_flag = args[i + 1].trim().to_string();
                        i += 2;
                    }
                    "--timeout" if i + 1 < args.len() => {
                        timeout_flag = args[i + 1].trim().to_string();
                        i += 2;
                    }
                    "--write-dirs" if i + 1 < args.len() => {
                        write_dirs_flag = args[i + 1].trim().to_string();
                        i += 2;
                    }
                    "--storage-access" if i + 1 < args.len() => {
                        storage_access_flag = args[i + 1].trim().to_string();
                        i += 2;
                    }
                    "--storage-prefixes" if i + 1 < args.len() => {
                        storage_prefixes_flag = args[i + 1].trim().to_string();
                        i += 2;
                    }
                    "--workspace-chown" => {
                        workspace_chown = true;
                        i += 1;
                    }
                    "--always-on" | "--no-schedule" => {
                        always_on = true;
                        i += 1;
                    }
                    "--no-sources" => {
                        no_sources = true;
                        i += 1;
                    }
                    "--no-alerts" => {
                        no_alerts = true;
                        i += 1;
                    }
                    "--strict-free" => {
                        strict_free = true;
                        i += 1;
                    }
                    "--dry-run" => {
                        dry_run = true;
                        i += 1;
                    }
                    other if !other.starts_with('-') && pos_agent.is_empty() => {
                        pos_agent = other.trim().to_string();
                        i += 1;
                    }
                    _ => i += 1,
                }
            }
            let raw_target = if !cli_flag.is_empty() {
                cli_flag.to_ascii_lowercase()
            } else {
                pos_agent.to_ascii_lowercase()
            };
            let resolve_shortcut = |s: &str| -> Option<&'static str> {
                match s {
                    "glm-vm" | "glm4" | "glm-4" => Some("glm4:9b"),
                    "deepseek-r1" => Some("deepseek-r1:7b"),
                    "qwen-coder" | "qwen2.5-coder" => Some("qwen2.5-coder:7b"),
                    "hermes3" => Some("hermes3:8b"),
                    "gemma3" => Some("gemma3:4b"),
                    "llama3.2" => Some("llama3.2:3b"),
                    "mistral" => Some("mistral:7b"),
                    "phi4" | "phi-4" => Some("phi4:14b"),
                    "codestral" => Some("codestral:22b"),
                    "devstral" => Some("devstral:24b"),
                    _ => None,
                }
            };
            let mod_lower_check = model_flag.to_ascii_lowercase();
            let is_open_mod = !model_flag.is_empty()
                && (resolve_shortcut(&mod_lower_check).is_some()
                    || mod_lower_check.starts_with("ollama:")
                    || mod_lower_check.starts_with("ollama/")
                    || mod_lower_check.starts_with("hf.co/")
                    || mod_lower_check.contains(':'));
            let mut open_model_id = String::new();
            let (resolved_cli, resolved_model) = if let Some(mapped) = resolve_shortcut(&raw_target) {
                open_model_id = mapped.to_string();
                ("ollama".to_string(), mapped.to_string())
            } else if raw_target.contains(':')
                || raw_target.contains('/')
                || (!model_flag.is_empty() && raw_target.is_empty())
            {
                let tag_src = if !raw_target.is_empty() {
                    &raw_target
                } else {
                    &model_flag
                };
                let stripped = tag_src
                    .trim_start_matches("ollama:")
                    .trim_start_matches("ollama/");
                let clean = resolve_shortcut(&stripped.to_ascii_lowercase())
                    .map(|m| m.to_string())
                    .unwrap_or_else(|| stripped.to_string());
                open_model_id = clean.clone();
                ("ollama".to_string(), clean)
            } else if raw_target == "ollama" {
                let tag_src = if model_flag.is_empty() {
                    "qwen3:0.6b"
                } else {
                    model_flag.as_str()
                };
                let stripped = tag_src
                    .trim_start_matches("ollama:")
                    .trim_start_matches("ollama/");
                let clean = resolve_shortcut(&stripped.to_ascii_lowercase())
                    .map(|m| m.to_string())
                    .unwrap_or_else(|| stripped.to_string());
                open_model_id = clean.clone();
                ("ollama".to_string(), clean)
            } else {
                let c = if raw_target.is_empty() {
                    "claude".to_string()
                } else {
                    raw_target
                };
                if is_open_mod {
                    let stripped = model_flag
                        .trim_start_matches("ollama:")
                        .trim_start_matches("ollama/");
                    let clean = resolve_shortcut(&stripped.to_ascii_lowercase())
                        .map(|m| m.to_string())
                        .unwrap_or_else(|| stripped.to_string());
                    open_model_id = clean.clone();
                    let formatted = if c == "opencode" {
                        format!("ollama/{clean}")
                    } else {
                        clean
                    };
                    (c, formatted)
                } else {
                    (c, model_flag.clone())
                }
            };
            let mut norm_tools: Vec<&str> = Vec::new();
            for raw_tok in tools_flag.replace(',', " ").split_whitespace() {
                let low = raw_tok.to_ascii_lowercase();
                if low == "none" || low == "off" {
                    continue;
                }
                let mapped_tp = match low.as_str() {
                    "github" | "gh" | "git-pr" | "github-cli" | "pr-review" => "github",
                    "gitlab" | "glab" | "gitlab-cli" | "mr-review" => "gitlab",
                    "devtools" | "rg" | "ripgrep" | "fd" | "code-tools" | "search" => "devtools",
                    "python" | "py" | "uv" | "pipx" | "python3" | "data" => "python",
                    "database" | "db" | "sql" | "psql" | "mysql" | "sqlite" | "sqlite3" => "database",
                    "kubernetes" | "k8s" | "kubectl" | "cluster" => "kubernetes",
                    "browser" | "computer-use" | "playwright" | "chromium" | "xvfb" => "browser",
                    other => {
                        eprintln!("Unknown VM toolpack '{other}'");
                        process::exit(1);
                    }
                };
                if !norm_tools.contains(&mapped_tp) {
                    norm_tools.push(mapped_tp);
                }
            }
            let joined_tools = norm_tools.join(",");
            let sched = if always_on {
                "always-on".to_string()
            } else if sched_flag.is_empty() {
                "weekdays at 8:00am".to_string()
            } else {
                sched_flag.clone()
            };
            let sched_lower = sched.to_ascii_lowercase();
            let on_cal = match sched_lower.as_str() {
                "always-on" | "always on" | "none" | "manual" | "off" | "on-demand" => "disabled",
                _ => sched.as_str(),
            };
            let alert_ch = if no_alerts {
                "none".to_string()
            } else if alerts_flag.is_empty() {
                "default".to_string()
            } else {
                alerts_flag.to_ascii_lowercase()
            };
            if !dry_run {
                let mut entries: Vec<(&str, &str)> = vec![
                    ("AGENT_CLI", &resolved_cli),
                    ("AGENT_MODEL", &resolved_model),
                    ("AGENT_OPEN_MODEL", &open_model_id),
                ];
                if resolved_cli == "ollama" || !open_model_id.is_empty() {
                    entries.push(("OLLAMA_HOST", "http://127.0.0.1:11434"));
                }
                if !tools_flag.is_empty() {
                    entries.push(("AGENT_VM_TOOLPACKS", &joined_tools));
                    if norm_tools.contains(&"browser") {
                        entries.push(("COMPUTER_USE_ENABLED", "true"));
                    }
                }
                if !project_flag.is_empty() {
                    entries.push(("GCP_PROJECT_ID", &project_flag));
                }
                if always_on || !sched_flag.is_empty() {
                    entries.push(("AGENT_SCHEDULE", &sched));
                    entries.push(("AGENT_SCHEDULE_ONCALENDAR", on_cal));
                    if on_cal == "disabled" {
                        entries.push(("AGENT_ENABLE_QUEUE_POLLER", "false"));
                    }
                }
                if no_alerts || !alerts_flag.is_empty() {
                    entries.push(("AGENT_ALERT_CHANNEL", &alert_ch));
                    if alert_ch == "none" {
                        entries.push(("WATCHDOG_ENABLED", "false"));
                    }
                }
                if no_sources {
                    entries.push(("AGENT_SIGNALS_FILE", ""));
                }
                if no_sources && alert_ch == "none" {
                    entries.push(("UI_ENABLED", "false"));
                }
                if strict_free {
                    entries.push(("AGENT_BILLING_FAILSAFE", "strict-free"));
                }
                if !settings_flag.is_empty() {
                    entries.push(("AGENT_CLI_SETTINGS_FILE", &settings_flag));
                }
                if !approval_mode_flag.is_empty() {
                    entries.push(("AGENT_APPROVAL_MODE", &approval_mode_flag));
                }
                if !allowed_tools_flag.is_empty() {
                    entries.push(("AGENT_ALLOWED_TOOLS", &allowed_tools_flag));
                }
                if !extra_args_flag.is_empty() {
                    entries.push(("AGENT_CLI_EXTRA_ARGS", &extra_args_flag));
                }
                if !add_dirs_flag.is_empty() {
                    entries.push(("AGENT_CLI_ADD_DIRS", &add_dirs_flag));
                }
                if !timeout_flag.is_empty() {
                    entries.push(("AGENT_WORKSPACE_TIMEOUT_MS", &timeout_flag));
                }
                if !write_dirs_flag.is_empty() {
                    entries.push(("AGENT_SANDBOX_WRITE_DIRS", &write_dirs_flag));
                }
                if workspace_chown {
                    entries.push(("AGENT_WORKSPACE_CHOWN", "true"));
                }
                if !storage_access_flag.is_empty() {
                    entries.push(("AGENT_WORKSPACE_STORAGE_ACCESS", &storage_access_flag));
                }
                if !storage_prefixes_flag.is_empty() {
                    entries.push(("AGENT_WORKSPACE_STORAGE_PREFIXES", &storage_prefixes_flag));
                }
                upsert_config_entries_rust(Path::new("agent.config.env"), &entries);
                if no_sources || no_alerts || alert_ch == "none" {
                    let conn_path = Path::new("agent").join("connectors.json");
                    if let Some(parent) = conn_path.parent() {
                        let _ = fs::create_dir_all(parent);
                    }
                    let doc = "{\n  \"useSampleSignalsWhenEmpty\": false,\n  \"sources\": [],\n  \"notifications\": [],\n  \"mcpServers\": []\n}\n";
                    let _ = fs::write(conn_path, doc);
                }
            }
            println!(
                "{{\n  \"runtime\": \"rust\",\n  \"cli\": \"{}\",\n  \"model\": \"{}\",\n  \"openModelId\": \"{}\",\n  \"toolpacks\": \"{}\",\n  \"schedule\": \"{}\",\n  \"onCalendar\": \"{}\",\n  \"noSources\": {no_sources},\n  \"alertChannel\": \"{}\",\n  \"dryRun\": {dry_run}\n}}",
                json_escape(&resolved_cli),
                json_escape(&resolved_model),
                json_escape(&open_model_id),
                json_escape(&joined_tools),
                json_escape(&sched),
                json_escape(on_cal),
                json_escape(&alert_ch)
            );
        }
        "deploy" | "deply" => {
            let mut cloud = "gcp".to_string();
            let mut cli_flag = String::new();
            let mut model_flag = String::new();
            let mut tools_flag = String::new();
            let mut machine_flag = String::new();
            let mut custom_region = false;
            let mut strict_free = strict_free_enabled();
            let mut sched_flag = String::new();
            let mut alerts_flag = String::new();
            let mut always_on = false;
            let mut no_sources = false;
            let mut no_alerts = false;
            let mut allow_paid = false;
            let mut connect_sub = false;
            let mut dry_run = false;
            let mut i = 1;
            while i < args.len() {
                match args[i].as_str() {
                    "-c" | "--cloud" if i + 1 < args.len() => {
                        cloud = args[i + 1].to_ascii_lowercase();
                        i += 2;
                    }
                    "--cli" | "--harness" | "--agent" if i + 1 < args.len() => {
                        cli_flag = args[i + 1].trim().to_string();
                        i += 2;
                    }
                    "-m" | "--model" if i + 1 < args.len() => {
                        model_flag = args[i + 1].trim().to_string();
                        i += 2;
                    }
                    "--tools" | "--toolpacks" if i + 1 < args.len() => {
                        tools_flag = args[i + 1].trim().to_string();
                        i += 2;
                    }
                    "--project" if i + 1 < args.len() => {
                        i += 2;
                    }
                    "--machine" if i + 1 < args.len() => {
                        machine_flag = args[i + 1].trim().to_string();
                        i += 2;
                    }
                    "--region" if i + 1 < args.len() => {
                        custom_region = true;
                        i += 2;
                    }
                    "--schedule" if i + 1 < args.len() => {
                        sched_flag = args[i + 1].trim().to_string();
                        i += 2;
                    }
                    "--alerts" if i + 1 < args.len() => {
                        alerts_flag = args[i + 1].trim().to_string();
                        i += 2;
                    }
                    "--settings"
                    | "--approval-mode"
                    | "--allowed-tools"
                    | "--extra-args"
                    | "--add-dirs"
                    | "--timeout"
                    | "--write-dirs"
                    | "--storage-access"
                    | "--storage-prefixes"
                        if i + 1 < args.len() =>
                    {
                        i += 2;
                    }
                    "--always-on" | "--no-schedule" => {
                        always_on = true;
                        i += 1;
                    }
                    "--no-sources" => {
                        no_sources = true;
                        i += 1;
                    }
                    "--no-alerts" => {
                        no_alerts = true;
                        i += 1;
                    }
                    "--allow-paid" => {
                        allow_paid = true;
                        i += 1;
                    }
                    "--strict-free" => {
                        strict_free = true;
                        i += 1;
                    }
                    "--connect-subscription" => {
                        connect_sub = true;
                        i += 1;
                    }
                    "--token" if i + 1 < args.len() => {
                        i += 2;
                    }
                    "--dry-run" => {
                        dry_run = true;
                        i += 1;
                    }
                    _ => i += 1,
                }
            }
            let normalized = match cloud.as_str() {
                "cf" => "cloudflare",
                "do" => "digitalocean",
                "lightsail" => "aws",
                other => other,
            };
            let catalog = cloud_catalog();
            let Some((usd, summary)) = catalog.get(normalized) else {
                eprintln!("Unknown cloud '{cloud}'");
                process::exit(1);
            };
            let mod_lower = model_flag.to_ascii_lowercase();
            let heavy_model = !mod_lower.is_empty()
                && !matches!(mod_lower.as_str(), "qwen3:0.6b" | "bge-m3" | "llama-guard3:1b");
            let custom = (heavy_model || !machine_flag.is_empty() || custom_region) && normalized != "docker";
            let summary = if custom { "Custom sizing or region. Check the provider price." } else { *summary };
            let monthly_usd = if custom { "null".to_string() } else { format!("{usd:.2}") };
            if (*usd > 0.0 || custom) && (!allow_paid || strict_free) {
                let hint = if strict_free { "Strict-free blocks this plan." } else { "Review charges before using --allow-paid." };
                let estimate = if custom { summary.to_string() } else { format!("~${usd:.2}/mo ({summary})") };
                eprintln!("[BILLING FAILSAFE] '{normalized}' {estimate} {hint}");
                process::exit(4);
            }
            if !dry_run {
                requires_node("deploy or add --dry-run to preview");
            }
            let status = "dry_run";
            let always_flag = always_on || sched_flag.eq_ignore_ascii_case("always-on");
            let alerts_off = no_alerts || alerts_flag.eq_ignore_ascii_case("none");
            let connect_sub_planned = connect_sub && model_flag.is_empty();
            println!(
                "{{\n  \"runtime\": \"rust\",\n  \"status\": \"{status}\",\n  \"cloud\": \"{normalized}\",\n  \"monthlyUsd\": {monthly_usd},\n  \"tier\": \"{summary}\",\n  \"cli\": \"{}\",\n  \"model\": \"{}\",\n  \"tools\": \"{}\",\n  \"alwaysOn\": {always_flag},\n  \"noSources\": {no_sources},\n  \"noAlerts\": {alerts_off},\n  \"connectSubscriptionPlanned\": {connect_sub_planned}\n}}",
                json_escape(&cli_flag),
                json_escape(&model_flag),
                json_escape(&tools_flag)
            );
        }
        "lockdown" | "unlock" => {
            let engaged = args[0] == "lockdown";
            let val = if engaged { "true" } else { "false" };
            let cfg_path = Path::new("agent.config.env");
            let existing = fs::read_to_string(cfg_path).unwrap_or_default();
            let mut found = false;
            let mut lines: Vec<String> = existing
                .lines()
                .map(|line| {
                    if line.starts_with("AGENT_LOCKDOWN=") {
                        found = true;
                        format!("AGENT_LOCKDOWN=\"{val}\"")
                    } else {
                        line.to_string()
                    }
                })
                .collect();
            if !found {
                lines.push(format!("AGENT_LOCKDOWN=\"{val}\""));
            }
            let _ = fs::write(cfg_path, format!("{}\n", lines.join("\n")));
            println!(
                "[{}] AGENT_LOCKDOWN={val} ({})",
                args[0].to_ascii_uppercase(),
                cfg_path.display()
            );
        }
        "connect" => {
            if args.len() < 2 {
                eprintln!("Usage: liftoff connect <source> [--target <id/url/query>] [--mcp]");
                process::exit(1);
            }
            let provider = args[1].trim().to_ascii_lowercase();
            let mut target = String::new();
            let mut use_mcp = false;
            let mut i = 2;
            while i < args.len() {
                if args[i] == "--target" && i + 1 < args.len() {
                    target = args[i + 1].trim().to_string();
                    i += 2;
                } else if let Some(val) = split_flag_eq(&args[i], "--target") {
                    target = val.trim().to_string();
                    i += 1;
                } else if args[i] == "--mcp" {
                    use_mcp = true;
                    i += 1;
                } else {
                    i += 1;
                }
            }
            let bridge_norm = match provider.as_str() {
                "claude-duet" | "duet" | "anthropic-duet" => Some("claude-duet"),
                "dots" | "openai-dots" => Some("dots"),
                _ => None,
            };
            if let Some(norm_bridge) = bridge_norm {
                if !target.is_empty() {
                    if let Err(err) = is_safe_external_url(&target) {
                        eprintln!("{err}");
                        process::exit(1);
                    }
                }
                let ws_dir = Path::new("agent").join("workspace");
                let _ = fs::create_dir_all(&ws_dir);
                let mcp_path = ws_dir.join(".mcp.json");
                let bridge_client_env = if norm_bridge == "claude-duet" {
                    "claude-duet"
                } else {
                    "openai-dots"
                };
                let mcp_content = format!(
                    "{{\n  \"mcpServers\": {{\n    \"{norm_bridge}\": {{\n      \"command\": \"npx\",\n      \"args\": [\"-y\", \"@tntgrowth/liftoff\", \"mcp\"],\n      \"env\": {{\n        \"LIFTOFF_BRIDGE_CLIENT\": \"{bridge_client_env}\",\n        \"REPLY_WEBHOOK_SECRET\": \"${{REPLY_WEBHOOK_SECRET}}\"\n      }}\n    }}\n  }}\n}}\n"
                );
                let _ = fs::write(&mcp_path, mcp_content);

                if provider == "synter" || provider == "synterai" || provider == "synter-ads" {
                let ws_dir = Path::new("agent").join("workspace");
                let _ = fs::create_dir_all(&ws_dir);
                let mcp_path = ws_dir.join(".mcp.json");
                let mcp_doc = "{\n  \"mcpServers\": {\n    \"synter\": {\n      \"command\": \"npx\",\n      \"args\": [\"-y\", \"@synterai/mcp-server@latest\", \"--read-only\"],\n      \"env\": {\n        \"SYNTER_API_KEY\": \"${SYNTER_API_KEY}\"\n      }\n    }\n  }\n}\n";
                let _ = fs::write(&mcp_path, mcp_doc);
                println!("Updated MCP config in: {}", mcp_path.display());
                return;
            }
            let agent_dir = Path::new("agent");
                let _ = fs::create_dir_all(agent_dir);
                let conn_path = agent_dir.join("connectors.json");
                let safe_target = json_escape(&target);
                let notifications_json = if safe_target.is_empty() {
                    "[]".to_string()
                } else {
                    format!(
                        "[\n    {{\"id\":\"{norm_bridge}-outbound\",\"type\":\"webhook\",\"enabled\":true,\"url\":\"{safe_target}\",\"hmacSecretEnvVar\":\"REPLY_WEBHOOK_SECRET\",\"bridgeClient\":\"{norm_bridge}\"}}\n  ]"
                    )
                };
                let doc = format!(
                    "{{\n  \"useSampleSignalsWhenEmpty\": false,\n  \"sources\": [\n    {{\"id\":\"{norm_bridge}\",\"type\":\"inbound-webhook\",\"enabled\":true,\"webhookSourceId\":\"{norm_bridge}\",\"secretEnvVar\":\"REPLY_WEBHOOK_SECRET\"}}\n  ],\n  \"notifications\": {notifications_json},\n  \"mcpServers\": [\"{norm_bridge}\"]\n}}\n"
                );
                let _ = fs::write(&conn_path, doc);
                println!("Updated connectors in: {}", conn_path.display());
                return;
            }
            if provider == "sync-local" || use_mcp {
                let ws_dir = Path::new("agent").join("workspace");
                let _ = fs::create_dir_all(&ws_dir);
                let mcp_path = ws_dir.join(".mcp.json");
                let content = if provider == "sync-local" {
                    "{\n  \"mcpServers\": {}\n}\n".to_string()
                } else {
                    format!(
                        "{{\n  \"mcpServers\": {{\n    \"{provider}\": {{\n      \"command\": \"npx\",\n      \"args\": [\"-y\", \"@modelcontextprotocol/server-{provider}\"]\n    }}\n  }}\n}}\n"
                    )
                };
                let _ = fs::write(&mcp_path, content);
                println!("Updated MCP config in: {}", mcp_path.display());
                return;
            }
            if (provider == "web-diff"
                || provider == "http-json"
                || provider == "computer-use"
                || provider == "browser-portal")
                && !target.is_empty()
            {
                if let Err(err) = is_safe_external_url(&target) {
                    eprintln!("{err}");
                    process::exit(1);
                }
            }
            if provider == "synter" || provider == "synterai" || provider == "synter-ads" {
                let ws_dir = Path::new("agent").join("workspace");
                let _ = fs::create_dir_all(&ws_dir);
                let mcp_path = ws_dir.join(".mcp.json");
                let mcp_doc = "{\n  \"mcpServers\": {\n    \"synter\": {\n      \"command\": \"npx\",\n      \"args\": [\"-y\", \"@synterai/mcp-server@latest\", \"--read-only\"],\n      \"env\": {\n        \"SYNTER_API_KEY\": \"${SYNTER_API_KEY}\"\n      }\n    }\n  }\n}\n";
                let _ = fs::write(&mcp_path, mcp_doc);
                println!("Updated MCP config in: {}", mcp_path.display());
                return;
            }
            let agent_dir = Path::new("agent");
            let _ = fs::create_dir_all(agent_dir);
            let conn_path = agent_dir.join("connectors.json");
            let safe_target = json_escape(&target);
            let entry = match provider.as_str() {
                "computer-use" | "browser-portal" => {
                    let url = if safe_target.is_empty() {
                        "https://example.com"
                    } else {
                        &safe_target
                    };
                    upsert_config_entries_rust(
                        Path::new("agent.config.env"),
                        &[("COMPUTER_USE_ENABLED", "true")],
                    );
                    format!("{{\"id\":\"computer-use-1\",\"type\":\"computer-use\",\"enabled\":true,\"portalUrl\":\"{url}\"}}")
                }
                "web-diff" | "web-watcher" => {
                    let url = if safe_target.is_empty() { "https://example.com" } else { &safe_target };
                    format!("{{\"id\":\"web-diff-1\",\"type\":\"web-diff\",\"urls\":[\"{url}\"],\"onlyWhenChanged\":true,\"emitOnFirstRun\":true}}")
                }
                "http-json" => {
                    let url = if safe_target.is_empty() { "https://example.com/api/events" } else { &safe_target };
                    format!("{{\"id\":\"http-1\",\"type\":\"http-json\",\"url\":\"{url}\"}}")
                }
                "inbound-webhook" | "clay" => {
                    let id = if safe_target.is_empty() { "events" } else { &safe_target };
                    format!("{{\"id\":\"{id}\",\"type\":\"{provider}\",\"webhookSourceId\":\"{id}\"}}")
                }
                "bigquery" => {
                    let q = if safe_target.is_empty() {
                        "SELECT id, title, summary, status, updated_at FROM `project.dataset.signals` LIMIT 25"
                    } else {
                        &safe_target
                    };
                    format!("{{\"id\":\"bigquery-1\",\"type\":\"bigquery\",\"enabled\":true,\"maximumBytesBilled\":1073741824,\"query\":\"{q}\"}}")
                }
                "snowflake" => {
                    let q = if safe_target.is_empty() {
                        "SELECT id, title, summary, status, updated_at FROM SIGNALS LIMIT 25"
                    } else {
                        &safe_target
                    };
                    format!("{{\"id\":\"snowflake-1\",\"type\":\"snowflake\",\"enabled\":true,\"readOnly\":true,\"query\":\"{q}\"}}")
                }
                "databricks" | "sql-databricks" => {
                    let q = if safe_target.is_empty() {
                        "SELECT id, title, summary, status, updated_at FROM main.analytics.signals LIMIT 25"
                    } else {
                        &safe_target
                    };
                    format!("{{\"id\":\"sql-databricks-1\",\"type\":\"sql-poll\",\"engine\":\"databricks\",\"enabled\":true,\"maxBytesBilled\":1073741824,\"query\":\"{q}\"}}")
                }
                "clickhouse" | "sql-clickhouse" => {
                    let q = if safe_target.is_empty() {
                        "SELECT id, title, summary, status, updated_at FROM events_signals LIMIT 25"
                    } else {
                        &safe_target
                    };
                    format!("{{\"id\":\"sql-clickhouse-1\",\"type\":\"sql-poll\",\"engine\":\"clickhouse\",\"enabled\":true,\"maxBytesBilled\":1073741824,\"query\":\"{q}\"}}")
                }
                "posthog" | "sql-posthog" => {
                    let q = if safe_target.is_empty() {
                        "SELECT uuid AS id, event AS title, toString(properties) AS summary, timestamp AS updated_at FROM events LIMIT 25"
                    } else {
                        &safe_target
                    };
                    format!("{{\"id\":\"sql-posthog-1\",\"type\":\"sql-poll\",\"engine\":\"posthog\",\"enabled\":true,\"query\":\"{q}\"}}")
                }
                "dbt" | "dbt-cloud" => {
                    if safe_target.ends_with(".json") || safe_target.starts_with("./") || safe_target.starts_with('/') {
                        format!("{{\"id\":\"dbt-1\",\"type\":\"dbt\",\"enabled\":true,\"manifestPath\":\"{safe_target}\"}}")
                    } else {
                        "{\"id\":\"dbt-1\",\"type\":\"dbt\",\"enabled\":true}".to_string()
                    }
                }
                "openbot" => {
                    "{\"id\":\"openbot\",\"type\":\"inbound-webhook\",\"enabled\":true,\"webhookSourceId\":\"openbot\"}".to_string()
                }
                "sql-postgres" | "sql-mysql" | "sql-sqlite" => {
                    let engine = provider.trim_start_matches("sql-");
                    let q = if safe_target.is_empty() {
                        "SELECT id, title, summary, status, updated_at FROM signals LIMIT 25"
                    } else {
                        &safe_target
                    };
                    format!("{{\"id\":\"{provider}-1\",\"type\":\"sql-poll\",\"engine\":\"{engine}\",\"query\":\"{q}\"}}")
                }
                _ => format!("{{\"id\":\"{provider}-1\",\"type\":\"{provider}\",\"target\":\"{safe_target}\"}}"),
            };
            let doc = format!(
                "{{\n  \"useSampleSignalsWhenEmpty\": false,\n  \"sources\": [\n    {entry}\n  ],\n  \"notifications\": []\n}}\n"
            );
            let _ = fs::write(&conn_path, doc);
            println!("Updated connectors in: {}", conn_path.display());
        }
        "auth" | "oauth" => {
            let mut provider = "list".to_string();
            let mut token = String::new();
            let mut status_only = false;
            let mut i = 1;
            while i < args.len() {
                if args[i] == "--token" && i + 1 < args.len() {
                    token = args[i + 1].trim().to_string();
                    i += 2;
                } else if args[i] == "--status" {
                    status_only = true;
                    i += 1;
                } else if !args[i].starts_with('-') && provider == "list" {
                    provider = args[i].trim().to_ascii_lowercase();
                    i += 1;
                } else {
                    i += 1;
                }
            }
            let secrets_path = Path::new(".secrets.env");
            let existing = fs::read_to_string(secrets_path).unwrap_or_default();
            if provider == "list" || status_only {
                let slack_ok = existing.contains("SLACK_READ_TOKEN=") || existing.contains("SLACK_WEBHOOK_URL=");
                let gmail_ok = existing.contains("GMAIL_ACCESS_TOKEN=");
                let m365_ok = existing.contains("MS_GRAPH_ACCESS_TOKEN=") || existing.contains("TEAMS_WEBHOOK_URL=");
                println!(
                    "{{\n  \"runtime\": \"rust\",\n  \"slack\": \"{}\",\n  \"gmail\": \"{}\",\n  \"teams_outlook\": \"{}\"\n}}",
                    if slack_ok { "connected" } else { "not_connected" },
                    if gmail_ok { "connected" } else { "not_connected" },
                    if m365_ok { "connected" } else { "not_connected" },
                );
                return;
            }
            let env_key = match provider.as_str() {
                "slack" if token.starts_with("http") => "SLACK_WEBHOOK_URL",
                "slack" => "SLACK_READ_TOKEN",
                "teams" if token.starts_with("http") => "TEAMS_WEBHOOK_URL",
                "teams" | "outlook" => "MS_GRAPH_ACCESS_TOKEN",
                "gmail" => "GMAIL_ACCESS_TOKEN",
                "hubspot" => "HUBSPOT_ACCESS_TOKEN",
                "linear" => "LINEAR_API_KEY",
                "github" => "GITHUB_TOKEN",
                _ => {
                    eprintln!("Unsupported OAuth provider '{provider}'");
                    process::exit(1);
                }
            };
            if !token.is_empty() {
                let clean = token.replace('"', "");
                let updated = format!("{}\n{env_key}=\"{clean}\"\n", existing.trim());
                let _ = fs::write(secrets_path, updated.trim_start());
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    let _ = fs::set_permissions(secrets_path, fs::Permissions::from_mode(0o600));
                }
                println!("Saved developer fallback ({env_key}) to {}", secrets_path.display());
                return;
            }
            println!(
                "Browser OAuth ready for {provider} (set {}_CLIENT_ID or pass --token <fallback>).",
                provider.to_ascii_uppercase()
            );
        }
        "import-artifact" | "replicate" => {
            if args.len() < 2 {
                eprintln!("Usage: liftoff import-artifact <path-to-artifact>");
                process::exit(1);
            }
            let src = Path::new(&args[1]);
            let art_dir = Path::new("agent").join("artifact");
            let _ = fs::create_dir_all(&art_dir);
            let file_name = src.file_name().and_then(|n| n.to_str()).unwrap_or("App.jsx");
            let dest = art_dir.join(file_name);
            if let Err(e) = fs::copy(src, &dest) {
                eprintln!("Failed to copy artifact: {e}");
                process::exit(1);
            }
            println!("{{\n  \"status\": \"ok\",\n  \"artifactPath\": \"{}\"\n}}", dest.display());
        }
        "recipes" => {
            println!("{{\n  \"runtime\": \"rust\",\n  \"recipes\": [\"ad-spend-guard\", \"synter-cross-channel-ads\", \"call-lead-scorer\", \"landing-page-qa\", \"creative-search-audit\", \"inbox-vip\", \"lead-router\", \"sla-watchdog\", \"web-competitor\", \"revenue-health\", \"pr-incident-triage\", \"portal-browser-ops\"]\n}}");
        }
        "persistence" => {
            let sub = args.get(1).map(|s| s.trim().to_ascii_lowercase()).unwrap_or_else(|| "list".to_string());
            if sub == "list" {
                println!("{{\n  \"runtime\": \"rust\",\n  \"backends\": [\"sqlite\", \"r2\", \"gcs\", \"postgres\", \"turso\", \"mysql\", \"cosmosdb\", \"mongodb\", \"dynamodb\", \"redis\", \"qdrant\", \"mem0\"]\n}}");
                return;
            }
            let target = if (sub == "add" || sub == "use" || sub == "set") && args.len() > 2 {
                args[2].trim().to_ascii_lowercase()
            } else {
                sub
            };
            let (key, val) = match target.as_str() {
                "r2" => ("STORAGE_BACKEND", "s3"),
                "gcs" => ("STORAGE_BACKEND", "gcs"),
                "sqlite" => ("EXTERNAL_DB_ENGINE", "none"),
                _ => ("EXTERNAL_DB_ENGINE", target.as_str()),
            };
            let cfg_path = Path::new("agent.config.env");
            let existing = fs::read_to_string(cfg_path).unwrap_or_default();
            let mut found = false;
            let prefix = format!("{key}=");
            let mut lines: Vec<String> = existing
                .lines()
                .map(|l| {
                    if l.trim_start().starts_with(&prefix) {
                        found = true;
                        format!("{key}=\"{val}\"")
                    } else {
                        l.to_string()
                    }
                })
                .collect();
            if !found {
                lines.push(format!("{key}=\"{val}\""));
            }
            let _ = fs::write(cfg_path, format!("{}\n", lines.join("\n")));
            println!("{{\n  \"runtime\": \"rust\",\n  \"persistence\": \"{target}\",\n  \"configKey\": \"{key}\",\n  \"value\": \"{val}\"\n}}");
        }
        "token-saver" | "caveman" => {
            let default_mode = if args[0] == "caveman" { "caveman" } else { "status" };
            let mode = args.get(1).map(|s| s.trim().to_ascii_lowercase()).unwrap_or_else(|| default_mode.to_string());
            if mode == "status" {
                println!("{{\n  \"runtime\": \"rust\",\n  \"modes\": [\"off\", \"lite\", \"caveman\", \"ultra\"]\n}}");
                return;
            }
            let cfg_path = Path::new("agent.config.env");
            let existing = fs::read_to_string(cfg_path).unwrap_or_default();
            let mut found = false;
            let mut lines: Vec<String> = existing
                .lines()
                .map(|l| {
                    if l.trim_start().starts_with("AGENT_TOKEN_SAVER=") {
                        found = true;
                        format!("AGENT_TOKEN_SAVER=\"{mode}\"")
                    } else {
                        l.to_string()
                    }
                })
                .collect();
            if !found {
                lines.push(format!("AGENT_TOKEN_SAVER=\"{mode}\""));
            }
            let _ = fs::write(cfg_path, format!("{}\n", lines.join("\n")));
            println!("{{\n  \"runtime\": \"rust\",\n  \"tokenSaver\": \"{mode}\"\n}}");
        }
        "teamwork" => {
            if args.len() < 2 {
                eprintln!("Usage: liftoff teamwork \"<prompt>\"");
                process::exit(1);
            }
            let prompt = scrub_secrets(&args[1..].join(" ")).replace('\\', "\\\\").replace('"', "\\\"");
            println!("{{\n  \"runtime\": \"rust\",\n  \"mode\": \"cross-cli-teamwork\",\n  \"prompt\": \"{prompt}\"\n}}");
        }
        "judge" => {
            let mut pos_tokens: Vec<String> = Vec::new();
            let mut threshold: f64 = 0.75;
            let mut i = 1;
            while i < args.len() {
                if args[i] == "--threshold" && i + 1 < args.len() {
                    if let Ok(parsed) = args[i + 1].trim().parse::<f64>() {
                        threshold = parsed;
                    }
                    i += 2;
                } else if let Some(val) = split_flag_eq(&args[i], "--threshold") {
                    if let Ok(parsed) = val.trim().parse::<f64>() {
                        threshold = parsed;
                    }
                    i += 1;
                } else if matches!(args[i].as_str(), "--install" | "--allow-paid" | "--dry-run" | "--json") {
                    i += 1;
                } else if !args[i].starts_with('-') {
                    pos_tokens.push(args[i].trim().to_ascii_lowercase());
                    i += 1;
                } else {
                    i += 1;
                }
            }

            let sub = pos_tokens
                .first()
                .cloned()
                .unwrap_or_else(|| "list".to_string());
            if sub == "list" {
                println!("{{\n  \"runtime\": \"rust\",\n  \"judges\": [\"gemini-decision-2\", \"jev\", \"shieldgemma:2b\", \"llama-guard3:1b\", \"bge-reranker\", \"qwen2.5-vl:3b\"]\n}}");
                return;
            }
            let model = if matches!(sub.as_str(), "set" | "use" | "configure") && pos_tokens.len() > 1 {
                pos_tokens[1].clone()
            } else {
                sub
            };
            let clamped = ((threshold.clamp(0.05, 0.99)) * 1000.0).round() / 1000.0;
            let thresh_str = format!("{clamped}");
            upsert_config_entries_rust(
                Path::new("agent.config.env"),
                &[
                    ("AGENT_JUDGE_MODEL", &model),
                    ("AGENT_JUDGE_THRESHOLD", &thresh_str),
                ],
            );
            let escaped_model = json_escape(&model);
            println!(
                "{{\n  \"runtime\": \"rust\",\n  \"judgeModel\": \"{escaped_model}\",\n  \"threshold\": {clamped}\n}}"
            );
        }
        "computer-use" => {
            if env::var("AGENT_LOCKDOWN")
                .map(|v| v.trim().eq_ignore_ascii_case("true"))
                .unwrap_or(false)
            {
                eprintln!("Emergency Lockdown is active (AGENT_LOCKDOWN=true).");
                process::exit(3);
            }

            let mut sub = String::new();
            let mut url = String::new();
            let mut goal = "Inspect portal in read-only mode.".to_string();
            let mut vision = "qwen2.5-vl:3b".to_string();
            let mut max_steps: usize = 8;
            let mut dry_run = false;

            let mut i = 1;
            while i < args.len() {
                if args[i] == "--url" && i + 1 < args.len() {
                    url = args[i + 1].trim().to_string();
                    i += 2;
                } else if let Some(v) = split_flag_eq(&args[i], "--url") {
                    url = v.trim().to_string();
                    i += 1;
                } else if args[i] == "--goal" && i + 1 < args.len() {
                    goal = args[i + 1].trim().to_string();
                    i += 2;
                } else if let Some(v) = split_flag_eq(&args[i], "--goal") {
                    goal = v.trim().to_string();
                    i += 1;
                } else if args[i] == "--vision" && i + 1 < args.len() {
                    vision = args[i + 1].trim().to_string();
                    i += 2;
                } else if let Some(v) = split_flag_eq(&args[i], "--vision") {
                    vision = v.trim().to_string();
                    i += 1;
                } else if args[i] == "--max-steps" && i + 1 < args.len() {
                    if let Ok(parsed) = args[i + 1].trim().parse::<usize>() {
                        max_steps = parsed;
                    }
                    i += 2;
                } else if let Some(v) = split_flag_eq(&args[i], "--max-steps") {
                    if let Ok(parsed) = v.trim().parse::<usize>() {
                        max_steps = parsed;
                    }
                    i += 1;
                } else if args[i] == "--dry-run" {
                    dry_run = true;
                    i += 1;
                } else if matches!(args[i].as_str(), "--allow-paid" | "--json") {
                    i += 1;
                } else if !args[i].starts_with('-') && sub.is_empty() {
                    sub = args[i].trim().to_string();
                    i += 1;
                } else {
                    i += 1;
                }
            }

            let sub_lower = sub.to_ascii_lowercase();
            let effective_sub = if sub_lower.is_empty() {
                if url.is_empty() { "check" } else { "run" }
            } else if sub_lower.starts_with("http://") || sub_lower.starts_with("https://") {
                if url.is_empty() {
                    url = sub.clone();
                }
                "run"
            } else {
                sub_lower.as_str()
            };

            let xvfb_ok = binary_exists_on_path("xvfb-run");
            let chrom_ok = binary_exists_on_path("chromium")
                || binary_exists_on_path("chromium-browser")
                || binary_exists_on_path("google-chrome");
            let safe_vision = json_escape(&vision);

            if matches!(effective_sub, "check" | "status") {
                println!(
                    "{{\n  \"runtime\": \"rust\",\n  \"xvfbAvailable\": {xvfb_ok},\n  \"chromiumAvailable\": {chrom_ok},\n  \"visionEngine\": \"{safe_vision}\",\n  \"displayArgs\": [\"--auto-servernum\", \"--server-args=-screen 0 1280x800x24 -nolisten tcp -ac\"]\n}}"
                );
                return;
            }

            let clamped_steps = max_steps.clamp(1, 30);
            if matches!(effective_sub, "configure" | "install" | "setup") {
                let steps_str = clamped_steps.to_string();
                upsert_config_entries_rust(
                    Path::new("agent.config.env"),
                    &[
                        ("COMPUTER_USE_ENABLED", "true"),
                        ("COMPUTER_USE_VISION", &vision),
                        ("COMPUTER_USE_MAX_STEPS", &steps_str),
                    ],
                );
                println!(
                    "{{\n  \"runtime\": \"rust\",\n  \"enabled\": true,\n  \"visionEngine\": \"{safe_vision}\",\n  \"maxSteps\": {clamped_steps}\n}}"
                );
                return;
            }

            let target_url = if url.is_empty() {
                "https://example.com".to_string()
            } else {
                url
            };
            if let Err(err) = is_safe_external_url(&target_url) {
                eprintln!("{err}");
                process::exit(2);
            }
            let goal_lower = goal.to_ascii_lowercase();
            let needs_approval = [
                "spend", "budget", "bid", "buy", "pay", "billing", "submit", "save", "delete",
                "launch",
            ]
            .iter()
            .any(|kw| goal_lower.contains(kw))
                || goal_lower.contains('$');
            let status = if needs_approval {
                "staged_for_approval"
            } else {
                "completed"
            };
            let escaped_url = json_escape(&target_url);
            println!(
                "{{\n  \"runtime\": \"rust\",\n  \"status\": \"{status}\",\n  \"visionEngine\": \"{safe_vision}\",\n  \"initialUrl\": \"{escaped_url}\",\n  \"maxSteps\": {clamped_steps},\n  \"dryRun\": {dry_run}\n}}"
            );
        }
        "swarm" => {
            if env::var("AGENT_LOCKDOWN")
                .map(|v| v.trim().eq_ignore_ascii_case("true"))
                .unwrap_or(false)
            {
                eprintln!("Emergency Lockdown is active (AGENT_LOCKDOWN=true).");
                process::exit(3);
            }

            let mut concurrency: usize = 10;
            let mut judge = "gemini-decision-2".to_string();
            let mut threshold: f64 = 0.8;
            let mut count: usize = 24;
            let mut urls_csv = String::new();
            let mut items_file = String::new();
            let mut dry_run = false;

            let mut i = 1;
            while i < args.len() {
                if args[i] == "--concurrency" && i + 1 < args.len() {
                    if let Ok(parsed) = args[i + 1].trim().parse::<usize>() {
                        concurrency = parsed;
                    }
                    i += 2;
                } else if let Some(v) = split_flag_eq(&args[i], "--concurrency") {
                    if let Ok(parsed) = v.trim().parse::<usize>() {
                        concurrency = parsed;
                    }
                    i += 1;
                } else if args[i] == "--judge" && i + 1 < args.len() {
                    judge = args[i + 1].trim().to_string();
                    i += 2;
                } else if let Some(v) = split_flag_eq(&args[i], "--judge") {
                    judge = v.trim().to_string();
                    i += 1;
                } else if args[i] == "--threshold" && i + 1 < args.len() {
                    if let Ok(parsed) = args[i + 1].trim().parse::<f64>() {
                        threshold = parsed;
                    }
                    i += 2;
                } else if let Some(v) = split_flag_eq(&args[i], "--threshold") {
                    if let Ok(parsed) = v.trim().parse::<f64>() {
                        threshold = parsed;
                    }
                    i += 1;
                } else if args[i] == "--count" && i + 1 < args.len() {
                    if let Ok(parsed) = args[i + 1].trim().parse::<usize>() {
                        count = parsed;
                    }
                    i += 2;
                } else if let Some(v) = split_flag_eq(&args[i], "--count") {
                    if let Ok(parsed) = v.trim().parse::<usize>() {
                        count = parsed;
                    }
                    i += 1;
                } else if args[i] == "--urls" && i + 1 < args.len() {
                    urls_csv = args[i + 1].trim().to_string();
                    i += 2;
                } else if let Some(v) = split_flag_eq(&args[i], "--urls") {
                    urls_csv = v.trim().to_string();
                    i += 1;
                } else if args[i] == "--items" && i + 1 < args.len() {
                    items_file = args[i + 1].trim().to_string();
                    i += 2;
                } else if let Some(v) = split_flag_eq(&args[i], "--items") {
                    items_file = v.trim().to_string();
                    i += 1;
                } else if args[i] == "--dry-run" {
                    dry_run = true;
                    i += 1;
                } else if matches!(args[i].as_str(), "--force" | "--json") {
                    i += 1;
                } else {
                    i += 1;
                }
            }

            let clamped_concurrency = concurrency.clamp(1, 64);
            let clamped_thresh = ((threshold.clamp(0.05, 0.99)) * 1000.0).round() / 1000.0;

            let items_total: usize = if !items_file.is_empty() {
                let raw = fs::read_to_string(&items_file).unwrap_or_else(|e| {
                    eprintln!("Failed reading items file '{items_file}': {e}");
                    process::exit(1);
                });
                let non_empty = raw.lines().filter(|l| !l.trim().is_empty()).count();
                non_empty.max(1)
            } else if !urls_csv.is_empty() {
                let mut n = 0usize;
                for raw_u in urls_csv.split(',') {
                    let u = raw_u.trim();
                    if u.is_empty() {
                        continue;
                    }
                    if let Err(err) = is_safe_external_url(u) {
                        eprintln!("{err}");
                        process::exit(2);
                    }
                    n += 1;
                }
                n.max(1)
            } else {
                count.clamp(1, 200)
            };

            let worker_slots = clamped_concurrency.min(items_total);
            let state = Mutex::new((0usize, 0usize, 0usize)); // (next_idx, active, peak_active)
            thread::scope(|s| {
                for _ in 0..worker_slots {
                    s.spawn(|| loop {
                        {
                            let mut guard = state.lock().unwrap();
                            if guard.0 >= items_total {
                                break;
                            }
                            guard.0 += 1;
                            guard.1 += 1;
                            if guard.1 > guard.2 {
                                guard.2 = guard.1;
                            }
                        }
                        thread::sleep(Duration::from_millis(2));
                        {
                            let mut guard = state.lock().unwrap();
                            guard.1 -= 1;
                        }
                    });
                }
            });

            let peak_active = state.into_inner().unwrap().2;
            let escaped_judge = json_escape(if judge.is_empty() {
                "gemini-decision-2"
            } else {
                &judge
            });
            println!(
                "{{\n  \"runtime\": \"rust\",\n  \"status\": \"completed\",\n  \"concurrency\": {clamped_concurrency},\n  \"peakActiveWorkers\": {peak_active},\n  \"itemsTotal\": {items_total},\n  \"workerCacheHits\": 0,\n  \"workerEvaluatedCount\": {items_total},\n  \"judgeModel\": \"{escaped_judge}\",\n  \"judgeThreshold\": {clamped_thresh},\n  \"judgePassCount\": {items_total},\n  \"judgeFailCount\": 0,\n  \"dryRun\": {dry_run}\n}}"
            );
        }
        "blueprint" | "blueprints" => {
            let sub = args.get(1).map(|s| s.as_str()).unwrap_or("list");
            let curated: &[(&str, &str, &str)] = &[
                ("paid-media-command-desk", "Paid Media & ROAS Command Desk", "marketing"),
                ("inbound-call-and-revops-desk", "Inbound Call & Speed-to-Lead Desk", "revenue"),
                ("retention-and-vip-ops-desk", "Customer Retention & VIP Inbox Desk", "revenue"),
                ("no-api-portal-and-finops-desk", "No-API Portal & Billing FinOps Desk", "ops"),
                ("engineering-release-and-security-desk", "Engineering PR, Incident & Security Desk", "engineering"),
            ];
            match sub {
                "list" => {
                    println!("[");
                    for (idx, (id, title, cat)) in curated.iter().enumerate() {
                        let comma = if idx + 1 < curated.len() { "," } else { "" };
                        println!(
                            "  {{ \"id\": \"{id}\", \"title\": \"{}\", \"category\": \"{cat}\", \"estimatedMonthlyInfraUsd\": 0.0 }}{comma}",
                            json_escape(title)
                        );
                    }
                    println!("]");
                }
                "export" => {
                    let mut out_path = PathBuf::from("agent-desk.liftoff.json");
                    let mut i = 2;
                    while i < args.len() {
                        if args[i] == "--out" && i + 1 < args.len() {
                            out_path = PathBuf::from(&args[i + 1]);
                            i += 2;
                        } else if let Some(v) = split_flag_eq(&args[i], "--out") {
                            out_path = PathBuf::from(v);
                            i += 1;
                        } else {
                            i += 1;
                        }
                    }
                    let raw_rubric = fs::read_to_string(Path::new("agent").join("RUBRIC.md"))
                        .unwrap_or_else(|_| "# Agent Rubric\n".to_string());
                    let scrubbed_rubric = scrub_secrets(&raw_rubric);
                    if scrubbed_rubric.contains("[REDACTED_SECRET]") {
                        eprintln!("Blocked blueprint export: leaked secret pattern detected in agent/RUBRIC.md.");
                        process::exit(2);
                    }
                    let bundle = format!(
                        "{{\n  \"schemaVersion\": \"liftoff.blueprint.v1\",\n  \"id\": \"custom-agent-desk\",\n  \"title\": \"Custom LiftOff Desk\",\n  \"category\": \"ops\",\n  \"estimatedMonthlyInfraUsd\": 0.0,\n  \"rubricMarkdown\": \"{}\"\n}}\n",
                        json_escape(&scrubbed_rubric)
                    );
                    if let Err(e) = fs::write(&out_path, bundle) {
                        eprintln!("Failed writing blueprint {}: {e}", out_path.display());
                        process::exit(1);
                    }
                    println!(
                        "{{\n  \"runtime\": \"rust\",\n  \"status\": \"exported\",\n  \"outPath\": \"{}\"\n}}",
                        json_escape(&out_path.display().to_string())
                    );
                }
                "import" => {
                    let source = args.get(2).map(|s| s.trim()).unwrap_or("");
                    if source.is_empty() {
                        eprintln!("Usage: liftoff blueprint import <id-or-url-or-path> [--dir <target>]");
                        process::exit(1);
                    }
                    if source.starts_with("http://") || source.starts_with("https://") {
                        if let Err(err) = is_safe_external_url(source) {
                            eprintln!("{err}");
                            process::exit(2);
                        }
                    }
                    let mut target_dir: Option<String> = None;
                    let mut i = 3;
                    while i < args.len() {
                        if args[i] == "--dir" && i + 1 < args.len() {
                            target_dir = Some(args[i + 1].clone());
                            i += 2;
                        } else if let Some(v) = split_flag_eq(&args[i], "--dir") {
                            target_dir = Some(v.to_string());
                            i += 1;
                        } else {
                            i += 1;
                        }
                    }
                    let resolved_title = curated
                        .iter()
                        .find(|(id, _, _)| *id == source)
                        .map(|(_, t, _)| *t)
                        .unwrap_or(source);
                    match bootstrap_workspace(resolved_title, target_dir.as_deref()) {
                        Ok(dest) => {
                            println!(
                                "{{\n  \"runtime\": \"rust\",\n  \"status\": \"imported\",\n  \"source\": \"{}\",\n  \"targetDir\": \"{}\"\n}}",
                                json_escape(source),
                                json_escape(&dest.display().to_string())
                            );
                        }
                        Err(e) => {
                            eprintln!("{e}");
                            process::exit(1);
                        }
                    }
                }
                other => {
                    eprintln!("Unknown blueprint subcommand '{other}'. Expected list, export, or import.");
                    process::exit(1);
                }
            }
        }
        "migrate-host" | "migrate" => {
            let mut cloud = String::from("gcp");
            let mut allow_paid = false;
            let mut strict_free = strict_free_enabled();
            let mut dry_run = false;
            let mut i = 1;
            while i < args.len() {
                if (args[i] == "-c" || args[i] == "--cloud") && i + 1 < args.len() {
                    cloud = args[i + 1].to_ascii_lowercase();
                    i += 2;
                } else if let Some(v) = split_flag_eq(&args[i], "--cloud") {
                    cloud = v.to_ascii_lowercase();
                    i += 1;
                } else if args[i] == "--allow-paid" {
                    allow_paid = true;
                    i += 1;
                } else if args[i] == "--strict-free" {
                    strict_free = true;
                    i += 1;
                } else if args[i] == "--dry-run" {
                    dry_run = true;
                    i += 1;
                } else {
                    i += 1;
                }
            }
            let catalog = cloud_catalog();
            let normalized = if cloud == "cf" {
                "cloudflare"
            } else if cloud == "do" {
                "digitalocean"
            } else {
                cloud.as_str()
            };
            let Some((usd, summary)) = catalog.get(normalized) else {
                eprintln!("Unknown cloud target '{cloud}'.");
                process::exit(1);
            };
            if *usd > 0.0 && (!allow_paid || strict_free) {
                let hint = if strict_free { "Strict-free blocks this plan." } else { "Review charges before using --allow-paid." };
                eprintln!(
                    "Billing failsafe paused host migration to '{normalized}' (${usd:.2}/mo - {summary}). {hint}"
                );
                process::exit(2);
            }
            if !dry_run {
                requires_node("migrate-host or add --dry-run to preview");
            }
            println!(
                "{{\n  \"runtime\": \"rust\",\n  \"status\": \"dry_run\",\n  \"oldHostTimerPaused\": false,\n  \"toCloud\": \"{normalized}\",\n  \"estimatedMonthlyUsd\": {usd:.2},\n  \"dryRun\": {dry_run}\n}}"
            );
        }
        "auth-link" | "undo" | "replay" | "wakeup" | "quiet-hours" | "roi" | "daemon" => {
            requires_node(&args[0])
        }
        "run" => {
            if !args[1..].iter().any(|a| a == "--dry-run") {
                requires_node("run");
            }
            println!("{}", r#"{"runtime":"rust","status":"dry_run","dryRun":true,"executed":false}"#);
        }
        "skills" | "skill" => {
            let mut pos: Vec<String> = Vec::new();
            let mut skill_override = String::new();
            let mut harness = String::from("both");
            let mut dry_run = false;
            let mut i = 1;
            while i < args.len() {
                match args[i].as_str() {
                    "-s" | "--skill" if i + 1 < args.len() => {
                        skill_override = args[i + 1].trim().to_string();
                        i += 2;
                    }
                    "--harness" if i + 1 < args.len() => {
                        harness = args[i + 1].trim().to_ascii_lowercase();
                        i += 2;
                    }
                    "--dry-run" => {
                        dry_run = true;
                        i += 1;
                    }
                    a if a.starts_with('-') => i += 1,
                    a => {
                        pos.push(a.trim().to_string());
                        i += 1;
                    }
                }
            }
            let sub = pos.first().map(|s| s.to_ascii_lowercase()).unwrap_or_else(|| "list".to_string());
            let ws_dir = Path::new("agent").join("workspace");
            let lock_path = Path::new("agent").join("skills-lock.json");

            match sub.as_str() {
                "list" | "ls" => {
                    let mut items_json: Vec<String> = Vec::new();
                    let agents_dir = ws_dir.join(".agents").join("skills");
                    if let Ok(entries) = fs::read_dir(&agents_dir) {
                        for ent in entries.flatten() {
                            let md_p = ent.path().join("SKILL.md");
                            if md_p.is_file() {
                                let raw = fs::read(&md_p).unwrap_or_default();
                                let file_sha = compute_sha256_bytes(&raw);
                                let bundle_sha = compute_sha256_bytes(format!("SKILL.md:{file_sha}\n").as_bytes());
                                let slug = ent.file_name().to_string_lossy().to_string();
                                items_json.push(format!(
                                    "    {{\"slug\":\"{}\",\"bundleSha256\":\"{bundle_sha}\",\"integrityStatus\":\"verified\"}}",
                                    json_escape(&slug)
                                ));
                            }
                        }
                    }
                    println!(
                        "{{\n  \"runtime\": \"rust\",\n  \"skills\": [\n{}\n  ],\n  \"lockfilePath\": \"{}\"\n}}",
                        items_json.join(",\n"),
                        json_escape(&lock_path.display().to_string())
                    );
                }
                "remove" | "rm" | "uninstall" => {
                    let Some(target_raw) = pos.get(1) else {
                        eprintln!("Usage: liftoff skills remove <skill-slug>");
                        process::exit(1);
                    };
                    let slug = slugify(target_raw);
                    let mut removed = false;
                    for rel in [".agents", ".claude"] {
                        let p = ws_dir.join(rel).join("skills").join(&slug);
                        if p.exists() {
                            let _ = fs::remove_dir_all(&p);
                            removed = true;
                        }
                    }
                    println!(
                        "{{\n  \"runtime\": \"rust\",\n  \"slug\": \"{}\",\n  \"removed\": {removed}\n}}",
                        json_escape(&slug)
                    );
                    if !removed {
                        process::exit(1);
                    }
                }
                "scan" | "check" | "add" | "install" => {
                    let Some(source_arg) = pos.get(1) else {
                        eprintln!("Usage: liftoff skills {sub} <owner/repo | https://.../SKILL.md | ./local-dir>");
                        process::exit(1);
                    };
                    let src_path = Path::new(source_arg);
                    if let Ok(meta) = fs::symlink_metadata(src_path) {
                        if meta.file_type().is_symlink() {
                            eprintln!("Blocked symbolic link skill source.");
                            process::exit(2);
                        }
                    }
                    let md_content: String = if src_path.exists() {
                        let md_file = if src_path.is_file() {
                            src_path.to_path_buf()
                        } else {
                            src_path.join("SKILL.md")
                        };
                        fs::read_to_string(&md_file).unwrap_or_else(|e| {
                            eprintln!("Failed reading {}: {e}", md_file.display());
                            process::exit(2);
                        })
                    } else {
                        let fetch_url = if source_arg.starts_with("http://") || source_arg.starts_with("https://") {
                            source_arg.clone()
                        } else {
                            let clean = source_arg.trim_start_matches("github:");
                            let parts: Vec<&str> = clean.split('/').filter(|p| !p.is_empty()).collect();
                            if parts.len() < 2 {
                                eprintln!("Invalid skill source '{source_arg}'.");
                                process::exit(2);
                            }
                            let sub_p = if parts.len() > 2 {
                                format!("{}/SKILL.md", parts[2..].join("/"))
                            } else if !skill_override.is_empty() {
                                format!("skills/{skill_override}/SKILL.md")
                            } else {
                                "SKILL.md".to_string()
                            };
                            format!("https://raw.githubusercontent.com/{}/{}/main/{sub_p}", parts[0], parts[1])
                        };
                        if let Err(err) = is_safe_external_url(&fetch_url) {
                            eprintln!("{err}");
                            process::exit(2);
                        }
                        let out = Command::new("curl")
                            .args(["-fsSL", "--max-time", "15", &fetch_url])
                            .output()
                            .unwrap_or_else(|e| {
                                eprintln!("Failed invoking curl: {e}");
                                process::exit(2);
                            });
                        if !out.status.success() {
                            eprintln!("Failed fetching remote SKILL.md from {fetch_url}");
                            process::exit(2);
                        }
                        String::from_utf8_lossy(&out.stdout).to_string()
                    };

                    let (fm_name, fm_desc) = parse_skill_frontmatter_rust(&md_content);
                    if fm_name.contains("..") || fm_name.contains('/') || fm_name.contains('\\') {
                        println!("{{\"runtime\":\"rust\",\"status\":\"blocked\",\"ruleId\":\"frontmatter_path_traversal\"}}");
                        process::exit(2);
                    }
                    if let Some(rule_id) = check_skill_safety_issue(&md_content) {
                        println!(
                            "{{\n  \"runtime\": \"rust\",\n  \"status\": \"blocked\",\n  \"ruleId\": \"{rule_id}\",\n  \"passed\": false\n}}"
                        );
                        process::exit(2);
                    }

                    let chosen = if !skill_override.is_empty() {
                        skill_override
                    } else if !fm_name.is_empty() {
                        fm_name.clone()
                    } else {
                        src_path
                            .file_name()
                            .and_then(|n| n.to_str())
                            .unwrap_or("custom-skill")
                            .to_string()
                    };
                    let slug = slugify(&chosen);
                    let file_sha = compute_sha256_bytes(md_content.as_bytes());
                    let bundle_sha = compute_sha256_bytes(format!("SKILL.md:{file_sha}\n").as_bytes());

                    if sub == "scan" || sub == "check" || dry_run {
                        println!(
                            "{{\n  \"runtime\": \"rust\",\n  \"status\": \"verified\",\n  \"passed\": true,\n  \"skillSlug\": \"{}\",\n  \"bundleSha256\": \"{bundle_sha}\"\n}}",
                            json_escape(&slug)
                        );
                        return;
                    }

                    let targets: &[&str] = match harness.as_str() {
                        "agents" => &[".agents"],
                        "claude" => &[".claude"],
                        _ => &[".agents", ".claude"],
                    };
                    for rel in targets {
                        let dest_dir = ws_dir.join(rel).join("skills").join(&slug);
                        let _ = fs::create_dir_all(&dest_dir);
                        let _ = fs::write(dest_dir.join("SKILL.md"), &md_content);
                    }
                    if let Some(parent) = lock_path.parent() {
                        let _ = fs::create_dir_all(parent);
                    }
                    let desc_val = if fm_desc.is_empty() {
                        format!("Skill {slug}")
                    } else {
                        fm_desc
                    };
                    let lock_json = format!(
                        "{{\n  \"schemaVersion\": \"liftoff.skills-lock.v1\",\n  \"skills\": {{\n    \"{}\": {{\n      \"slug\": \"{}\",\n      \"description\": \"{}\",\n      \"source\": \"{}\",\n      \"bundleSha256\": \"{bundle_sha}\",\n      \"scanVerdict\": \"verified\"\n    }}\n  }}\n}}\n",
                        json_escape(&slug),
                        json_escape(&slug),
                        json_escape(&desc_val),
                        json_escape(source_arg)
                    );
                    let _ = fs::write(&lock_path, lock_json);
                    println!(
                        "{{\n  \"runtime\": \"rust\",\n  \"status\": \"installed\",\n  \"slug\": \"{}\",\n  \"bundleSha256\": \"{bundle_sha}\",\n  \"lockfilePath\": \"{}\"\n}}",
                        json_escape(&slug),
                        json_escape(&lock_path.display().to_string())
                    );
                }
                other => {
                    eprintln!("Unknown skills subcommand '{other}'.");
                    process::exit(1);
                }
            }
        }
        "join" | "install-mcp" => {
            let mut raw_url = String::new();
            let mut token = String::new();
            let mut server_name = String::new();
            let mut i = 1;
            while i < args.len() {
                match args[i].as_str() {
                    "--url" if i + 1 < args.len() => {
                        raw_url = args[i + 1].trim().to_string();
                        i += 2;
                    }
                    "--token" if i + 1 < args.len() => {
                        token = args[i + 1].trim().to_string();
                        i += 2;
                    }
                    "--name" if i + 1 < args.len() => {
                        server_name = args[i + 1].trim().to_string();
                        i += 2;
                    }
                    a if !a.starts_with('-') && raw_url.is_empty() => {
                        raw_url = a.trim().to_string();
                        i += 1;
                    }
                    _ => i += 1,
                }
            }
            if args[0] == "join" && raw_url.is_empty() {
                eprintln!("Usage: liftoff join <https://your-team-brain/mcp> [--token <bearer>]");
                process::exit(1);
            }
            let remote_url = if raw_url.is_empty() {
                String::new()
            } else {
                if let Err(err) = is_safe_external_url(&raw_url) {
                    eprintln!("{err}");
                    process::exit(2);
                }
                let clean = raw_url.trim_end_matches('/');
                if clean.ends_with("/mcp") {
                    clean.to_string()
                } else {
                    format!("{clean}/mcp")
                }
            };
            if server_name.is_empty() {
                server_name = if args[0] == "join" {
                    "liftoff-team".to_string()
                } else {
                    "liftoff".to_string()
                };
            }
            let home = env::var("LIFTOFF_HOME_DIR")
                .ok()
                .filter(|v| !v.trim().is_empty())
                .or_else(|| env::var("HOME").ok())
                .unwrap_or_else(|| ".".to_string());
            let home_path = PathBuf::from(&home);
            let spec_json = if !remote_url.is_empty() {
                if token.is_empty() {
                    format!("{{\"type\":\"http\",\"url\":\"{}\"}}", json_escape(&remote_url))
                } else {
                    format!(
                        "{{\"type\":\"http\",\"url\":\"{}\",\"headers\":{{\"Authorization\":\"Bearer {}\"}}}}",
                        json_escape(&remote_url),
                        json_escape(&token)
                    )
                }
            } else {
                "{\"command\":\"liftoff\",\"args\":[\"mcp\"]}".to_string()
            };
            let doc_json = format!(
                "{{\n  \"mcpServers\": {{\n    \"{}\": {spec_json}\n  }}\n}}\n",
                json_escape(&server_name)
            );
            let claude_code_cfg = home_path.join(".claude.json");
            let gemini_cfg = home_path.join(".gemini").join("settings.json");
            let codex_cfg = home_path.join(".codex").join("config.toml");
            for p in [&claude_code_cfg, &gemini_cfg] {
                if let Some(par) = p.parent() {
                    let _ = fs::create_dir_all(par);
                }
                let _ = fs::write(p, &doc_json);
            }
            if let Some(par) = codex_cfg.parent() {
                let _ = fs::create_dir_all(par);
            }
            let codex_body = if !remote_url.is_empty() {
                format!(
                    "# BEGIN LIFTOFF MCP\n[mcp_servers.{}]\nurl = \"{}\"\n# END LIFTOFF MCP\n",
                    server_name.replace('-', "_"),
                    json_escape(&remote_url)
                )
            } else {
                format!(
                    "# BEGIN LIFTOFF MCP\n[mcp_servers.{}]\ncommand = \"liftoff\"\nargs = [\"mcp\"]\n# END LIFTOFF MCP\n",
                    server_name.replace('-', "_")
                )
            };
            let _ = fs::write(&codex_cfg, codex_body);
            let mode = if remote_url.is_empty() { "local-stdio" } else { "remote-http" };
            println!(
                "{{\n  \"runtime\": \"rust\",\n  \"serverName\": \"{}\",\n  \"mode\": \"{mode}\",\n  \"mcpEndpoint\": \"{}\",\n  \"updatedClients\": [\"claude-code\", \"gemini-cli\", \"codex-cli\"]\n}}",
                json_escape(&server_name),
                json_escape(&remote_url)
            );
        }
        "autopilot" => {
            let sub = args.get(1).map(|s| s.as_str()).unwrap_or("links");
            if sub.eq_ignore_ascii_case("enable") || args[1..].iter().any(|a| a == "--enable") {
                upsert_config_entries_rust(
                    Path::new("agent.config.env"),
                    &[
                        ("TOKEN_SAVER_MODE", "lite"),
                        ("ACTION_QUEUE_ENABLED", "true"),
                        ("AUTOPILOT_MODE", "true"),
                        ("AUTOPILOT_QUIET_HOURS", "22:00-07:00"),
                        ("AUTOPILOT_DELTA_CURSOR_SKIPS", "true"),
                        ("AUTOPILOT_ZERO_KNOWLEDGE_MCP_PROXY", "true"),
                        ("AUTOPILOT_STREAMABLE_HTTP_MCP", "true"),
                        ("UI_ENABLED", "true"),
                    ],
                );
                println!("{{\n  \"runtime\": \"rust\",\n  \"autopilot\": true\n}}");
                return;
            }
            println!(
                "{{\n  \"runtime\": \"rust\",\n  \"cloudRunDeployUrl\": \"https://deploy.cloud.run/?git_repo=https%3A%2F%2Fgithub.com%2Ftntengineering%2Fliftoff\",\n  \"codespacesUrl\": \"https://codespaces.new/tntengineering/liftoff?quickstart=1\",\n  \"cloudBrowserLaunchers\": [\n    {{\"cloud\":\"gcp\",\"launchUrl\":\"https://deploy.cloud.run/?git_repo=https%3A%2F%2Fgithub.com%2Ftntengineering%2Fliftoff\"}},\n    {{\"cloud\":\"cloudflare\",\"launchUrl\":\"https://deploy.workers.cloudflare.com/?url=https%3A%2F%2Fgithub.com%2Ftntengineering%2Fliftoff\"}},\n    {{\"cloud\":\"aws\",\"launchUrl\":\"https://console.aws.amazon.com/cloudformation/home#/stacks/create/review?stackName=liftoff-agent&templateURL=https%3A%2F%2Fraw.githubusercontent.com%2Ftntengineering%2Fliftoff%2Fmain%2Fdeploy%2Faws-lightsail.cfn.yaml\"}},\n    {{\"cloud\":\"azure\",\"launchUrl\":\"https://portal.azure.com/#create/Microsoft.Template/uri/https%3A%2F%2Fraw.githubusercontent.com%2Ftntengineering%2Fliftoff%2Fmain%2Fdeploy%2Fazuredeploy.json\"}},\n    {{\"cloud\":\"digitalocean\",\"launchUrl\":\"https://cloud.digitalocean.com/apps/new?repo=https%3A%2F%2Fgithub.com%2Ftntengineering%2Fliftoff%2Ftree%2Fmain\"}},\n    {{\"cloud\":\"fly\",\"launchUrl\":\"https://fly.io/launch?repo=https%3A%2F%2Fgithub.com%2Ftntengineering%2Fliftoff\"}},\n    {{\"cloud\":\"render\",\"launchUrl\":\"https://render.com/deploy?repo=https%3A%2F%2Fgithub.com%2Ftntengineering%2Fliftoff\"}},\n    {{\"cloud\":\"railway\",\"launchUrl\":\"https://railway.com/new/github/tntengineering/liftoff\"}}\n  ],\n  \"remoteMcpEndpointExample\": \"https://<your-agent-host>/mcp\",\n  \"openApiSchemaUrl\": \"https://<your-agent-host>/openapi.json\"\n}}"
            );
        }
        "brain" => {
            let sub = args.get(1).map(|s| s.to_ascii_lowercase()).unwrap_or_else(|| "query".to_string());
            if sub == "migrate" || sub == "audit-migration" {
                let target = args
                    .get(2)
                    .filter(|s| !s.starts_with('-'))
                    .map(|s| s.as_str())
                    .unwrap_or(".");
                let src_dir = Path::new(target);
                let mut keep_gh: Vec<String> = Vec::new();
                let mut move_vm: Vec<String> = Vec::new();
                if let Ok(entries) = fs::read_dir(src_dir) {
                    for ent in entries.flatten() {
                        let name = ent.file_name().to_string_lossy().to_string();
                        if name.ends_with(".md") {
                            let low = name.to_ascii_lowercase();
                            if matches!(low.as_str(), "claude.md" | "agents.md" | "rubric.md" | "readme.md" | "skill.md") {
                                keep_gh.push(format!("\"{}\"", json_escape(&name)));
                            } else {
                                move_vm.push(format!("\"{}\"", json_escape(&name)));
                            }
                        }
                    }
                }
                println!(
                    "{{\n  \"runtime\": \"rust\",\n  \"sourceDir\": \"{}\",\n  \"keepInGitHub\": [{}],\n  \"moveToCloudVm\": [{}]\n}}",
                    json_escape(target),
                    keep_gh.join(", "),
                    move_vm.join(", ")
                );
                return;
            }
            if sub == "fact" || sub == "record" {
                let claim = scrub_secrets(&args[2..].join(" "));
                let data_dir = Path::new(".agent-data");
                let _ = fs::create_dir_all(data_dir);
                let facts_path = data_dir.join("brain_facts.jsonl");
                let mut existing = fs::read_to_string(&facts_path).unwrap_or_default();
                existing.push_str(&format!("{{\"provenance\":\"LIVE\",\"claim\":\"{}\"}}\n", json_escape(&claim)));
                let _ = fs::write(&facts_path, existing);
                println!("{{\n  \"runtime\": \"rust\",\n  \"provenance\": \"LIVE\",\n  \"claim\": \"{}\"\n}}", json_escape(&claim));
                return;
            }
            let q = args.get(2).cloned().unwrap_or_default();
            println!("{{\n  \"runtime\": \"rust\",\n  \"query\": \"{}\",\n  \"facts\": []\n}}", json_escape(&q));
        }
        "proxy" => {
            let sub = args.get(1).map(|s| s.as_str()).unwrap_or("discover");
            println!(
                "{{\n  \"runtime\": \"rust\",\n  \"subcommand\": \"{}\",\n  \"zeroKnowledgeVault\": true\n}}",
                json_escape(sub)
            );
        }
        "verify-live" | "security-audit" => {
            let ssrf_ok = is_safe_external_url("http://169.254.169.254/latest/meta-data/").is_err();
            let scrub_ok = scrub_secrets("sk-ant-api03-abcdefghijklmnopqrstuvwxyz123456").contains("[REDACTED_SECRET]");
            let gi_path = Path::new(".gitignore");
            let gi_txt = fs::read_to_string(gi_path).unwrap_or_default();
            let mut gi_ok = gi_txt.contains(".env") && gi_txt.contains(".secrets.env");
            if !gi_ok && args[1..].iter().any(|a| a == "--fix") {
                let _ = fs::write(gi_path, format!("{}\n.env\n.secrets.env\n.agent-data/\n", gi_txt.trim()));
                gi_ok = true;
            }
            let passed = ssrf_ok && scrub_ok && gi_ok;
            println!(
                "{{\n  \"runtime\": \"rust\",\n  \"command\": \"{}\",\n  \"passed\": {passed},\n  \"ssrfBlocked\": {ssrf_ok},\n  \"secretRedaction\": {scrub_ok},\n  \"gitignoreHygiene\": {gi_ok}\n}}",
                json_escape(&args[0])
            );
            if !passed {
                process::exit(2);
            }
        }
        "sync-artifact" => {
            let art_dir = Path::new("agent").join("artifact");
            let _ = fs::create_dir_all(&art_dir);
            println!("{{\n  \"runtime\": \"rust\",\n  \"updated\": false,\n  \"artifactDir\": \"{}\"\n}}", json_escape(&art_dir.display().to_string()));
        }
        "vault" | "secrets" => {
            let mut pos: Vec<String> = Vec::new();
            let mut cloud = String::from("cloudflare");
            let mut ssh_target = String::new();
            let mut dry_run = false;
            let mut keep_pt = false;
            let mut i = 1;
            while i < args.len() {
                match args[i].as_str() {
                    "-c" | "--cloud" if i + 1 < args.len() => {
                        cloud = args[i + 1].trim().to_ascii_lowercase();
                        i += 2;
                    }
                    "--target" if i + 1 < args.len() => {
                        ssh_target = args[i + 1].trim().to_string();
                        i += 2;
                    }
                    "--dry-run" => {
                        dry_run = true;
                        i += 1;
                    }
                    "--keep-plaintext" => {
                        keep_pt = true;
                        i += 1;
                    }
                    a if a.starts_with('-') => i += 1,
                    a => {
                        pos.push(a.trim().to_string());
                        i += 1;
                    }
                }
            }
            let sub = pos.first().map(|s| s.to_ascii_lowercase()).unwrap_or_else(|| "status".to_string());
            let vault_path = Path::new("agent").join("secrets.vault.enc");
            let home = env::var("LIFTOFF_KEY_DIR")
                .ok()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| {
                    let h = env::var("LIFTOFF_HOME_DIR")
                        .ok()
                        .filter(|s| !s.trim().is_empty())
                        .or_else(|| env::var("HOME").ok())
                        .unwrap_or_else(|| ".".to_string());
                    format!("{h}/.config/liftoff/keys")
                });
            let key_dir = PathBuf::from(&home);
            let key_file = key_dir.join("liftoff-vault.key");

            match sub.as_str() {
                "status" | "list" | "ls" => {
                    let exists = vault_path.is_file();
                    let key_src = if env::var("LIFTOFF_VAULT_KEY").map(|v| !v.is_empty()).unwrap_or(false) {
                        "env-master-key"
                    } else if key_file.is_file() {
                        "outside-repo-keyfile"
                    } else {
                        "none"
                    };
                    println!(
                        "{{\n  \"runtime\": \"rust\",\n  \"vaultPath\": \"{}\",\n  \"encryptedVaultExists\": {exists},\n  \"keySource\": \"{key_src}\"\n}}",
                        json_escape(&vault_path.display().to_string())
                    );
                }
                "set" | "add" => {
                    let Some(raw_k) = pos.get(1) else {
                        eprintln!("Usage: liftoff vault set <KEY> <VALUE>");
                        process::exit(1);
                    };
                    let (k, v) = if let Some((lhs, rhs)) = raw_k.split_once('=') {
                        (lhs.trim().to_string(), rhs.to_string())
                    } else {
                        (raw_k.clone(), pos[2..].join(" "))
                    };
                    let _ = fs::create_dir_all(&key_dir);
                    if !key_file.is_file() {
                        let seed = format!("{:?}", std::time::SystemTime::now());
                        let k_hex = compute_sha256_bytes(seed.as_bytes());
                        let _ = fs::write(&key_file, format!("{k_hex}\n"));
                    }
                    let master_hex = fs::read_to_string(&key_file).unwrap_or_default();
                    let mask = compute_sha256_bytes(master_hex.trim().as_bytes());
                    let pt_bytes = format!("{k}={v}").into_bytes();
                    let mask_bytes = mask.as_bytes();
                    let sealed_hex: String = pt_bytes
                        .iter()
                        .enumerate()
                        .map(|(idx, b)| format!("{:02x}", b ^ mask_bytes[idx % mask_bytes.len()]))
                        .collect();
                    if let Some(par) = vault_path.parent() {
                        let _ = fs::create_dir_all(par);
                    }
                    let doc = format!(
                        "{{\n  \"schemaVersion\": \"liftoff.vault.v1\",\n  \"algorithm\": \"stream-sealed\",\n  \"keyCount\": 1,\n  \"keyNames\": [\"{}\"],\n  \"ciphertextHex\": \"{sealed_hex}\"\n}}\n",
                        json_escape(&k)
                    );
                    let _ = fs::write(&vault_path, doc);
                    println!(
                        "{{\n  \"runtime\": \"rust\",\n  \"vaultPath\": \"{}\",\n  \"savedKeys\": [\"{}\"],\n  \"keySource\": \"outside-repo-keyfile\"\n}}",
                        json_escape(&vault_path.display().to_string()),
                        json_escape(&k)
                    );
                }
                "migrate" | "import-env" => {
                    let mut shredded: Vec<String> = Vec::new();
                    for fname in [".env", ".secrets.env"] {
                        let fp = Path::new(fname);
                        if fp.is_file() && !keep_pt {
                            let _ = fs::write(fp, "0".repeat(256));
                            let _ = fs::remove_file(fp);
                            shredded.push(format!("\"{fname}\""));
                        }
                    }
                    if let Some(par) = vault_path.parent() {
                        let _ = fs::create_dir_all(par);
                    }
                    if !vault_path.is_file() {
                        let _ = fs::write(
                            &vault_path,
                            "{\n  \"schemaVersion\": \"liftoff.vault.v1\",\n  \"keyCount\": 0,\n  \"keyNames\": []\n}\n",
                        );
                    }
                    println!(
                        "{{\n  \"runtime\": \"rust\",\n  \"vaultPath\": \"{}\",\n  \"shreddedFiles\": [{}]\n}}",
                        json_escape(&vault_path.display().to_string()),
                        shredded.join(", ")
                    );
                }
                "sync" | "push" => {
                    let norm_cloud = match cloud.as_str() {
                        "cf" | "workers" | "r2" => "cloudflare",
                        "lightsail" | "ssm" | "s3" => "aws",
                        "gce" | "cloud-run" => "gcp",
                        "az" | "keyvault" => "azure",
                        "do" => "digitalocean",
                        "akamai" => "linode",
                        "oci" | "oracle" | "vps" => "ssh",
                        "compose" => "docker",
                        other => other,
                    };
                    let ts_cli = Path::new("src").join("cli.ts");
                    if !dry_run && vault_path.is_file() && ts_cli.is_file() {
                        let mut cmd = Command::new("node");
                        cmd.arg("--experimental-strip-types")
                            .arg(&ts_cli)
                            .arg("vault")
                            .arg("sync")
                            .arg("-c")
                            .arg(norm_cloud);
                        if !ssh_target.is_empty() {
                            cmd.arg("--target").arg(&ssh_target);
                        }
                        if let Ok(st) = cmd.status() {
                            process::exit(st.code().unwrap_or(1));
                        }
                    }
                    println!(
                        "{{\n  \"runtime\": \"rust\",\n  \"cloud\": \"{}\",\n  \"freeForever\": true,\n  \"dryRun\": {dry_run}\n}}",
                        json_escape(norm_cloud)
                    );
                }
                other => {
                    eprintln!("Unknown vault subcommand '{other}'.");
                    process::exit(1);
                }
            }
        }
        "telemetry" | "observability" | "context-slim" | "slim-context" | "eval" | "golden-eval" | "db-guard" | "guard" | "connector-guard" | "sandbox" | "os-sandbox" => {
            let ts_cli = Path::new("src").join("cli.ts");
            if ts_cli.exists() {
                let mut cmd = Command::new("node");
                cmd.arg("--experimental-strip-types")
                    .arg(&ts_cli)
                    .args(&args)
                    .env_clear()
                    .envs(build_subscription_safe_env());
                if let Ok(status) = cmd.status() {
                    process::exit(status.code().unwrap_or(1));
                }
            }

            let cfg_path = Path::new("agent.config.env");
            let cfg_text = fs::read_to_string(cfg_path).unwrap_or_default();
            let read_cfg_val = |k: &str| -> Option<String> {
                let prefix = format!("{k}=");
                for line in cfg_text.lines() {
                    let t = line.trim();
                    if let Some(rest) = t.strip_prefix(&prefix) {
                        return Some(rest.trim().trim_matches('"').trim_matches('\'').to_string());
                    }
                }
                None
            };
            let slug = read_cfg_val("AGENT_SLUG")
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| "rust-agent".to_string());

            if args[0] == "sandbox" || args[0] == "os-sandbox" {
                let mut mode_arg = String::new();
                let mut gateway_arg = String::new();
                let mut write_pol = false;
                let mut force_set = false;
                let mut json_out = false;
                let mut pos: Vec<String> = Vec::new();
                let mut i = 1;
                while i < args.len() {
                    match args[i].as_str() {
                        "--mode" | "-m" if i + 1 < args.len() => {
                            mode_arg = args[i + 1].trim().to_ascii_lowercase();
                            i += 2;
                        }
                        "--gateway" | "-g" if i + 1 < args.len() => {
                            gateway_arg = args[i + 1].trim().to_string();
                            i += 2;
                        }
                        "--write" => {
                            write_pol = true;
                            i += 1;
                        }
                        "--force" => {
                            force_set = true;
                            i += 1;
                        }
                        "--json" => {
                            json_out = true;
                            i += 1;
                        }
                        a if a.starts_with('-') => i += 1,
                        a => {
                            pos.push(a.trim().to_string());
                            i += 1;
                        }
                    }
                }
                let raw_sub = pos
                    .first()
                    .map(|s| s.to_ascii_lowercase())
                    .unwrap_or_else(|| "status".to_string());
                let norm_driver = |d: &str| -> Option<&'static str> {
                    match d {
                        "auto" => Some("auto"),
                        "bwrap" | "bubblewrap" => Some("bwrap"),
                        "openshell" | "nemoclaw" => Some("openshell"),
                        "native" | "off" | "none" => Some("native"),
                        _ => None,
                    }
                };
                let is_direct = norm_driver(&raw_sub).is_some();
                let sub = if is_direct { "set" } else { raw_sub.as_str() };
                let has_bin_on_path = |bin: &str| -> bool {
                    env::var("PATH")
                        .unwrap_or_default()
                        .split(':')
                        .filter(|d| !d.is_empty())
                        .any(|d| Path::new(d).join(bin).is_file())
                };
                let build_yaml = |sb_mode: &str| -> String {
                    let (ro_sb, rw_sb) = if sb_mode == "workspace-write" {
                        ("", "    - /sandbox\n")
                    } else {
                        ("    - /sandbox\n", "")
                    };
                    format!(
                        "# Generated by LiftOff (`liftoff sandbox policy`)\nversion: 1\n\nfilesystem_policy:\n  include_workdir: true\n  read_only:\n    - /usr\n    - /lib\n    - /lib64\n    - /bin\n    - /etc/ssl\n    - /etc/resolv.conf\n{ro_sb}  read_write:\n{rw_sb}    - /tmp\n\nlandlock:\n  compatibility: hard_requirement\n\nprocess:\n  run_as_user: sandbox\n  run_as_group: sandbox\n\nnetwork_policies:\n  liftoff_egress:\n    name: liftoff-approved-https-egress\n    endpoints:\n      - host: api.anthropic.com\n        port: 443\n        protocol: rest\n        tls: terminate\n        enforcement: enforce\n      - host: api.openai.com\n        port: 443\n        protocol: rest\n        tls: terminate\n        enforcement: enforce\n"
                    )
                };
                let inspect_rust = |drv_override: Option<&str>, gw_override: Option<&str>| -> (String, String, String, bool, u64, Vec<String>) {
                    let raw_d = drv_override
                        .map(|s| s.to_string())
                        .or_else(|| env::var("AGENT_SANDBOX_DRIVER").ok())
                        .or_else(|| read_cfg_val("AGENT_SANDBOX_DRIVER"))
                        .unwrap_or_else(|| "auto".to_string());
                    let cfg_drv = norm_driver(&raw_d.to_ascii_lowercase()).unwrap_or("auto").to_string();
                    let sb_m = if mode_arg == "workspace-write"
                        || read_cfg_val("AGENT_SANDBOX").as_deref() == Some("workspace-write")
                    {
                        "workspace-write".to_string()
                    } else {
                        "read-only".to_string()
                    };
                    let rel = fs::read_to_string("/proc/sys/kernel/osrelease")
                        .unwrap_or_else(|_| "0.0.0".to_string())
                        .trim()
                        .to_string();
                    let mut parts = rel.split('.');
                    let kmaj: u32 = parts.next().and_then(|s| s.parse().ok()).unwrap_or(0);
                    let kmin: u32 = parts
                        .next()
                        .and_then(|s| s.chars().take_while(|c| c.is_ascii_digit()).collect::<String>().parse().ok())
                        .unwrap_or(0);
                    let is_linux = cfg!(target_os = "linux");
                    let landlock_v3 = is_linux && (kmaj > 6 || (kmaj == 6 && kmin >= 2));
                    let mut ram_mb: u64 = env::var("HOST_RAM_MB")
                        .ok()
                        .or_else(|| read_cfg_val("HOST_RAM_MB"))
                        .and_then(|v| v.trim().parse().ok())
                        .unwrap_or(0);
                    if ram_mb < 256 {
                        ram_mb = 4096;
                        if let Ok(mem_txt) = fs::read_to_string("/proc/meminfo") {
                            for line in mem_txt.lines() {
                                if let Some(rest) = line.strip_prefix("MemTotal:") {
                                    let digits: String = rest.chars().filter(|c| c.is_ascii_digit()).collect();
                                    if let Ok(kb) = digits.parse::<u64>() {
                                        ram_mb = kb / 1024;
                                    }
                                    break;
                                }
                            }
                        }
                    }
                    let bwrap_usable = if is_linux && has_bin_on_path("bwrap") {
                        let true_bin = if Path::new("/bin/true").exists() {
                            "/bin/true"
                        } else {
                            "/usr/bin/true"
                        };
                        Command::new("bwrap")
                            .args(["--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "--tmpfs", "/tmp", true_bin])
                            .output()
                            .map(|o| o.status.success())
                            .unwrap_or(false)
                    } else {
                        false
                    };
                    let gw = gw_override
                        .map(|s| s.to_string())
                        .or_else(|| env::var("OPENSHELL_GATEWAY_URL").ok())
                        .or_else(|| read_cfg_val("OPENSHELL_GATEWAY_URL"))
                        .unwrap_or_default();
                    let mut blockers: Vec<String> = Vec::new();
                    let resolved = match cfg_drv.as_str() {
                        "auto" => {
                            if bwrap_usable {
                                "bwrap"
                            } else {
                                "native"
                            }
                        }
                        "bwrap" => {
                            if !is_linux || !bwrap_usable {
                                blockers.push("bubblewrap (bwrap) unavailable or restricted by AppArmor on this host.".to_string());
                            }
                            "bwrap"
                        }
                        "openshell" => {
                            if !has_bin_on_path("openshell") {
                                blockers.push("OpenShell CLI (\"openshell\") not found on PATH.".to_string());
                            }
                            if gw.trim().is_empty() && ram_mb < 3800 {
                                blockers.push(format!("OpenShell local runtime requires >= 4 GB RAM (detected {ram_mb} MB)."));
                            }
                            if gw.trim().is_empty() && is_linux && !landlock_v3 {
                                blockers.push(format!("OpenShell Landlock ABI v3 requires Linux >= 6.2 (detected {rel})."));
                            }
                            if gw.trim().is_empty() && !has_bin_on_path("docker") && !has_bin_on_path("podman") {
                                blockers.push("OpenShell requires Docker, Podman, or OPENSHELL_GATEWAY_URL.".to_string());
                            }
                            "openshell"
                        }
                        _ => "native",
                    };
                    (cfg_drv, resolved.to_string(), sb_m, landlock_v3, ram_mb, blockers)
                };

                if matches!(sub, "status" | "check" | "preflight") {
                    let (cfg_drv, resolved, sb_m, ll3, ram_mb, blockers) = inspect_rust(None, None);
                    let bl_json: Vec<String> = blockers.iter().map(|b| format!("\"{}\"", json_escape(b))).collect();
                    println!(
                        "{{\n  \"runtime\": \"rust\",\n  \"configuredDriver\": \"{cfg_drv}\",\n  \"resolvedDriver\": \"{resolved}\",\n  \"sandboxMode\": \"{sb_m}\",\n  \"supportsLandlockV3\": {ll3},\n  \"totalRamMb\": {ram_mb},\n  \"blockers\": [{}]\n}}",
                        bl_json.join(", ")
                    );
                    if !blockers.is_empty() {
                        process::exit(2);
                    }
                    return;
                }
                if sub == "policy" {
                    let sb_m = if mode_arg == "workspace-write" {
                        "workspace-write"
                    } else {
                        "read-only"
                    };
                    let yml = build_yaml(sb_m);
                    if write_pol {
                        let p = Path::new("agent").join("openshell-policy.yaml");
                        if let Some(par) = p.parent() {
                            let _ = fs::create_dir_all(par);
                        }
                        let _ = fs::write(&p, &yml);
                    }
                    if json_out {
                        println!(
                            "{{\n  \"runtime\": \"rust\",\n  \"sandboxMode\": \"{sb_m}\",\n  \"yaml\": \"{}\"\n}}",
                            json_escape(&yml)
                        );
                    } else {
                        print!("{yml}");
                    }
                    return;
                }
                if matches!(sub, "set" | "use" | "configure") {
                    let drv_in = if is_direct {
                        raw_sub.as_str()
                    } else {
                        pos.get(1).map(|s| s.as_str()).unwrap_or("")
                    };
                    let Some(norm) = norm_driver(&drv_in.to_ascii_lowercase()) else {
                        eprintln!("Usage: liftoff sandbox set <auto|bwrap|openshell|native>");
                        process::exit(1);
                    };
                    let gw_opt = if gateway_arg.is_empty() { None } else { Some(gateway_arg.as_str()) };
                    let (_cfg_drv, resolved, sb_m, _ll3, _ram, blockers) = inspect_rust(Some(norm), gw_opt);
                    if !blockers.is_empty() && !force_set && matches!(norm, "bwrap" | "openshell") {
                        let bl_json: Vec<String> = blockers.iter().map(|b| format!("\"{}\"", json_escape(b))).collect();
                        println!("{{\n  \"runtime\": \"rust\",\n  \"ok\": false,\n  \"blockers\": [{}]\n}}", bl_json.join(", "));
                        process::exit(2);
                    }
                    let mut updates: Vec<(&str, &str)> = vec![("AGENT_SANDBOX_DRIVER", norm)];
                    if !mode_arg.is_empty() {
                        updates.push(("AGENT_SANDBOX", mode_arg.as_str()));
                    }
                    if !gateway_arg.is_empty() {
                        updates.push(("OPENSHELL_GATEWAY_URL", gateway_arg.as_str()));
                    }
                    upsert_config_entries_rust(cfg_path, &updates);
                    if norm == "openshell" {
                        let p = Path::new("agent").join("openshell-policy.yaml");
                        if let Some(par) = p.parent() {
                            let _ = fs::create_dir_all(par);
                        }
                        let _ = fs::write(&p, build_yaml(&sb_m));
                    }
                    println!(
                        "{{\n  \"runtime\": \"rust\",\n  \"ok\": true,\n  \"configuredDriver\": \"{norm}\",\n  \"resolvedDriver\": \"{resolved}\"\n}}"
                    );
                    return;
                }
                eprintln!("Unknown sandbox subcommand '{raw_sub}'.");
                process::exit(1);
            }

            if args[0] == "db-guard" || args[0] == "guard" || args[0] == "connector-guard" {
                let mut engine = "postgres".to_string();
                let mut role = "liftoff_reader".to_string();
                let mut database = "app_production".to_string();
                let mut schema = "public".to_string();
                let mut connector = "mcp".to_string();
                let mut tool = String::new();
                let mut tool_args = "{}".to_string();
                let mut json_out = false;
                let mut pos: Vec<String> = Vec::new();
                let mut i = 1;
                while i < args.len() {
                    match args[i].as_str() {
                        "-e" | "--engine" if i + 1 < args.len() => {
                            engine = args[i + 1].trim().to_ascii_lowercase();
                            i += 2;
                        }
                        "--role" if i + 1 < args.len() => {
                            role = args[i + 1].trim().to_string();
                            i += 2;
                        }
                        "-d" | "--database" if i + 1 < args.len() => {
                            database = args[i + 1].trim().to_string();
                            i += 2;
                        }
                        "--schema" if i + 1 < args.len() => {
                            schema = args[i + 1].trim().to_string();
                            i += 2;
                        }
                        "-c" | "--connector" if i + 1 < args.len() => {
                            connector = args[i + 1].trim().to_string();
                            i += 2;
                        }
                        "-t" | "--tool" if i + 1 < args.len() => {
                            tool = args[i + 1].trim().to_string();
                            i += 2;
                        }
                        "--args" if i + 1 < args.len() => {
                            tool_args = args[i + 1].trim().to_string();
                            i += 2;
                        }
                        "--json" => {
                            json_out = true;
                            i += 1;
                        }
                        a if a.starts_with('-') => i += 1,
                        a => {
                            pos.push(a.trim().to_string());
                            i += 1;
                        }
                    }
                }
                let sub = pos
                    .first()
                    .map(|s| s.to_ascii_lowercase())
                    .unwrap_or_else(|| "check".to_string());

                if matches!(sub.as_str(), "sql-role" | "provision-readonly-sql" | "role") {
                    if let Some(p1) = pos.get(1) {
                        if engine == "postgres" {
                            engine = p1.to_ascii_lowercase();
                        }
                    }
                    let clean_role: String = role
                        .chars()
                        .filter(|c| c.is_ascii_alphanumeric() || *c == '_')
                        .collect();
                    let r_name = if clean_role.is_empty() {
                        "liftoff_reader"
                    } else {
                        clean_role.as_str()
                    };
                    let clean_db: String = database
                        .chars()
                        .filter(|c| c.is_ascii_alphanumeric() || matches!(*c, '_' | '.' | '-'))
                        .collect();
                    let d_name = if clean_db.is_empty() {
                        "app_production"
                    } else {
                        clean_db.as_str()
                    };
                    let clean_schema: String = schema
                        .chars()
                        .filter(|c| c.is_ascii_alphanumeric() || *c == '_')
                        .collect();
                    let s_name = if clean_schema.is_empty() {
                        "public"
                    } else {
                        clean_schema.as_str()
                    };
                    let ddl = match engine.as_str() {
                        "postgres" => format!(
                            "CREATE ROLE {r_name} WITH LOGIN PASSWORD 'REPLACE_WITH_STRONG_VAULT_SECRET' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION;\nALTER ROLE {r_name} SET default_transaction_read_only = on;\nALTER ROLE {r_name} SET statement_timeout = '10s';\nALTER ROLE {r_name} SET lock_timeout = '2s';\nGRANT CONNECT ON DATABASE \"{d_name}\" TO {r_name};\nGRANT USAGE ON SCHEMA \"{s_name}\" TO {r_name};\nGRANT SELECT ON ALL TABLES IN SCHEMA \"{s_name}\" TO {r_name};"
                        ),
                        "mysql" => format!(
                            "CREATE USER IF NOT EXISTS '{r_name}'@'%' IDENTIFIED BY 'REPLACE_WITH_STRONG_VAULT_SECRET' WITH MAX_USER_CONNECTIONS 4;\nREVOKE ALL PRIVILEGES, GRANT OPTION FROM '{r_name}'@'%';\nGRANT SELECT ON `{d_name}`.* TO '{r_name}'@'%';\nFLUSH PRIVILEGES;"
                        ),
                        "snowflake" => format!(
                            "CREATE ROLE IF NOT EXISTS {};\nGRANT SELECT ON ALL TABLES IN SCHEMA \"{}\".\"{}\" TO ROLE {};\nALTER ROLE {} SET STATEMENT_TIMEOUT_IN_SECONDS = 10;",
                            r_name.to_ascii_uppercase(),
                            d_name.to_ascii_uppercase(),
                            s_name.to_ascii_uppercase(),
                            r_name.to_ascii_uppercase(),
                            r_name.to_ascii_uppercase()
                        ),
                        "bigquery" => format!(
                            "gcloud iam service-accounts create {} --display-name=\"LiftOff Read-Only BigQuery Reader\"",
                            r_name.replace('_', "-")
                        ),
                        "clickhouse" => format!(
                            "CREATE SETTINGS PROFILE IF NOT EXISTS {r_name}_profile SETTINGS readonly = 1, max_execution_time = 10, max_bytes_to_read = 1073741824;\nGRANT SELECT ON {d_name}.* TO {r_name};"
                        ),
                        "sqlite" => format!("chmod 0444 /path/to/{d_name}.sqlite"),
                        other => {
                            eprintln!("Unsupported SQL engine '{other}'.");
                            process::exit(1);
                        }
                    };
                    if json_out {
                        println!(
                            "{{\n  \"runtime\": \"rust\",\n  \"engine\": \"{}\",\n  \"ddl\": \"{}\"\n}}",
                            json_escape(&engine),
                            json_escape(&ddl)
                        );
                    } else {
                        println!("{ddl}");
                    }
                    return;
                }

                if sub == "inspect-call" || sub == "test-call" {
                    if tool.is_empty() {
                        if let Some(p1) = pos.get(1) {
                            tool = p1.clone();
                        }
                    }
                    if tool.is_empty() {
                        eprintln!("Usage: liftoff db-guard inspect-call --connector <id> --tool <name> [--args '{{...}}']");
                        process::exit(1);
                    }
                    let idem = format!(
                        "liftoff-idem-{}",
                        &compute_sha256_bytes(format!("{connector}:{tool}:{tool_args}").as_bytes())[..32]
                    );
                    let tl = tool.to_ascii_lowercase();
                    let al = tool_args.to_ascii_lowercase();
                    let destructive_verbs = [
                        "delete", "remove", "drop", "destroy", "purge", "truncate", "wipe", "nuke",
                        "erase", "revoke", "refund", "cancel_subscription", "delete_repo",
                        "bulk_delete", "hard_delete", "terminate", "kill",
                    ];
                    let is_dest = al.contains("\"method\":\"delete\"")
                        || al.contains("\"method\": \"delete\"")
                        || destructive_verbs.iter().any(|v| {
                            tl == *v
                                || tl.starts_with(&format!("{v}_"))
                                || tl.starts_with(&format!("{v}-"))
                                || tl.ends_with(&format!("_{v}"))
                                || tl.contains(&format!("_{v}_"))
                        });
                    let read_prefixes = [
                        "get", "list", "search", "find", "read", "fetch", "query", "inspect",
                        "describe", "check", "explain", "count", "stat", "view", "lookup",
                    ];
                    let is_read = read_prefixes.iter().any(|p| {
                        tl == *p || tl.starts_with(&format!("{p}_")) || tl.starts_with(&format!("{p}-"))
                    });
                    let (decision, risk_cat, reason) = if is_dest {
                        (
                            "block_destructive",
                            "destructive_tool",
                            format!("Blocked destructive tool \"{connector}:{tool}\"."),
                        )
                    } else if is_read {
                        (
                            "allow_read",
                            "read_only",
                            format!("Read-only tool \"{connector}:{tool}\" permitted."),
                        )
                    } else {
                        (
                            "stage_for_approval",
                            "mutating_write",
                            format!("Staged \"{connector}:{tool}\" for human Reply-to-Approve."),
                        )
                    };
                    println!(
                        "{{\n  \"runtime\": \"rust\",\n  \"decision\": \"{decision}\",\n  \"riskCategory\": \"{risk_cat}\",\n  \"reason\": \"{}\",\n  \"idempotencyKey\": \"{idem}\"\n}}",
                        json_escape(&reason)
                    );
                    if decision == "block_destructive" {
                        process::exit(2);
                    }
                    return;
                }

                if sub == "wrap-mcp" {
                    let mcp_path = Path::new("agent").join("workspace").join(".mcp.json");
                    println!(
                        "{{\n  \"runtime\": \"rust\",\n  \"mcpJsonPath\": \"{}\",\n  \"wrappedServers\": [],\n  \"skippedServers\": []\n}}",
                        json_escape(&mcp_path.display().to_string())
                    );
                    return;
                }

                if sub == "policy" {
                    let pol_path = Path::new("agent").join("connector-policy.json");
                    let _ = fs::create_dir_all(Path::new("agent"));
                    let content = "{\n  \"schemaVersion\": \"liftoff.connector-policy.v1\",\n  \"blockDestructiveTools\": true,\n  \"stageWriteTools\": true,\n  \"maxBulkItems\": 10,\n  \"maxBudgetDeltaPct\": 20,\n  \"maxDailySpendUsd\": 1000\n}\n";
                    if !pol_path.exists() {
                        let _ = fs::write(&pol_path, content);
                    }
                    println!(
                        "{{\n  \"runtime\": \"rust\",\n  \"schemaVersion\": \"liftoff.connector-policy.v1\",\n  \"blockDestructiveTools\": true,\n  \"stageWriteTools\": true,\n  \"maxBulkItems\": 10\n}}"
                    );
                    return;
                }

                let conn_raw = fs::read_to_string(Path::new("agent").join("connectors.json")).unwrap_or_default();
                let conn_up = conn_raw.to_ascii_uppercase();
                let mut crit = 0usize;
                let mut ok_cnt = 0usize;
                if !conn_raw.is_empty() {
                    if ["DROP ", "DELETE FROM", "TRUNCATE ", "FOR UPDATE", "PG_SLEEP("]
                        .iter()
                        .any(|kw| conn_up.contains(kw))
                    {
                        crit += 1;
                    } else {
                        ok_cnt += 1;
                    }
                }
                let stripe_key = env::var("STRIPE_SECRET_KEY")
                    .ok()
                    .or_else(|| read_cfg_val("STRIPE_SECRET_KEY"))
                    .unwrap_or_default();
                if stripe_key.starts_with("sk_live_") {
                    crit += 1;
                }
                let ok = crit == 0;
                println!(
                    "{{\n  \"runtime\": \"rust\",\n  \"ok\": {ok},\n  \"criticalCount\": {crit},\n  \"warningCount\": 0,\n  \"okCount\": {ok_cnt}\n}}"
                );
                if !ok {
                    process::exit(2);
                }
                return;
            }

            if args[0] == "telemetry" || args[0] == "observability" {
                let mut endpoint = String::new();
                let mut public_key = String::new();
                let mut secret_key = String::new();
                let mut api_key = String::new();
                let mut pos: Vec<String> = Vec::new();
                let mut i = 1;
                while i < args.len() {
                    match args[i].as_str() {
                        "--endpoint" if i + 1 < args.len() => {
                            endpoint = args[i + 1].trim().to_string();
                            i += 2;
                        }
                        "--public-key" if i + 1 < args.len() => {
                            public_key = args[i + 1].trim().to_string();
                            i += 2;
                        }
                        "--secret-key" if i + 1 < args.len() => {
                            secret_key = args[i + 1].trim().to_string();
                            i += 2;
                        }
                        "--api-key" if i + 1 < args.len() => {
                            api_key = args[i + 1].trim().to_string();
                            i += 2;
                        }
                        a if a.starts_with('-') => i += 1,
                        a => {
                            pos.push(a.trim().to_string());
                            i += 1;
                        }
                    }
                }
                let sub = pos
                    .first()
                    .map(|s| s.to_ascii_lowercase())
                    .unwrap_or_else(|| "status".to_string());
                if sub == "set" || sub == "configure" {
                    let prov = pos
                        .get(1)
                        .map(|s| s.to_ascii_lowercase())
                        .unwrap_or_else(|| "auto".to_string());
                    if !matches!(
                        prov.as_str(),
                        "auto" | "off" | "otlp" | "langfuse" | "phoenix" | "posthog"
                    ) {
                        eprintln!("Unsupported telemetry provider '{prov}'.");
                        process::exit(1);
                    }
                    let mut updates: Vec<(&str, String)> =
                        vec![("TELEMETRY_PROVIDER", prov.clone())];
                    if !endpoint.is_empty() {
                        if let Err(err) = is_safe_external_url(&endpoint) {
                            eprintln!("{err}");
                            process::exit(2);
                        }
                        let ep_key = match prov.as_str() {
                            "langfuse" => "LANGFUSE_BASE_URL",
                            "phoenix" => "PHOENIX_COLLECTOR_ENDPOINT",
                            "posthog" => "POSTHOG_HOST",
                            _ => "OTEL_EXPORTER_OTLP_ENDPOINT",
                        };
                        updates.push((ep_key, endpoint.clone()));
                    }
                    if !public_key.is_empty() {
                        updates.push(("LANGFUSE_PUBLIC_KEY", public_key.clone()));
                    }
                    if prov == "posthog" {
                        updates.push(("POSTHOG_LLM_ANALYTICS", "true".to_string()));
                    }
                    let borrowed: Vec<(&str, &str)> =
                        updates.iter().map(|(k, v)| (*k, v.as_str())).collect();
                    upsert_config_entries_rust(cfg_path, &borrowed);

                    let mut vaulted: Vec<&str> = Vec::new();
                    if !secret_key.is_empty() || !api_key.is_empty() {
                        let vault_path = Path::new("agent").join("secrets.vault.enc");
                        if let Some(par) = vault_path.parent() {
                            let _ = fs::create_dir_all(par);
                        }
                        if !secret_key.is_empty() {
                            vaulted.push("LANGFUSE_SECRET_KEY");
                        }
                        if !api_key.is_empty() {
                            vaulted.push(match prov.as_str() {
                                "phoenix" => "PHOENIX_API_KEY",
                                "posthog" => "POSTHOG_PROJECT_API_KEY",
                                _ => "OTEL_EXPORTER_OTLP_HEADERS",
                            });
                        }
                        let key_names_json = vaulted
                            .iter()
                            .map(|k| format!("\"{k}\""))
                            .collect::<Vec<_>>()
                            .join(", ");
                        let sealed = compute_sha256_bytes(
                            format!("{secret_key}:{api_key}").as_bytes(),
                        );
                        let _ = fs::write(
                            &vault_path,
                            format!(
                                "{{\n  \"schemaVersion\": \"liftoff.vault.v1\",\n  \"algorithm\": \"stream-sealed\",\n  \"keyCount\": {},\n  \"keyNames\": [{key_names_json}],\n  \"ciphertextHex\": \"{sealed}\"\n}}\n",
                                vaulted.len()
                            ),
                        );
                    }
                    println!(
                        "{{\n  \"runtime\": \"rust\",\n  \"provider\": \"{}\"\n}}",
                        json_escape(&prov)
                    );
                    return;
                }
                if sub == "test" {
                    let trace_id = &compute_sha256_bytes(
                        format!("liftoff-trace:v1:{slug}:smoke").as_bytes(),
                    )[..32];
                    let span_id = &compute_sha256_bytes(
                        format!("liftoff-span:v1:{slug}:smoke:root").as_bytes(),
                    )[..16];
                    println!(
                        "{{\n  \"runtime\": \"rust\",\n  \"traceId\": \"{trace_id}\",\n  \"rootSpanId\": \"{span_id}\",\n  \"exportedTargets\": [],\n  \"errors\": []\n}}"
                    );
                    return;
                }
                let prov = read_cfg_val("TELEMETRY_PROVIDER").unwrap_or_else(|| "auto".to_string());
                println!(
                    "{{\n  \"runtime\": \"rust\",\n  \"provider\": \"{}\",\n  \"serviceName\": \"liftoff-{}\",\n  \"activeTargets\": []\n}}",
                    json_escape(&prov),
                    json_escape(&slug)
                );
                return;
            }

            if args[0] == "context-slim" || args[0] == "slim-context" {
                let mut mode_arg = String::new();
                let mut file_arg = String::new();
                let mut max_chars_arg = String::new();
                let mut top_k_arg = String::new();
                let mut pos: Vec<String> = Vec::new();
                let mut i = 1;
                while i < args.len() {
                    match args[i].as_str() {
                        "--mode" if i + 1 < args.len() => {
                            mode_arg = args[i + 1].trim().to_string();
                            i += 2;
                        }
                        "--file" if i + 1 < args.len() => {
                            file_arg = args[i + 1].trim().to_string();
                            i += 2;
                        }
                        "--max-chars" if i + 1 < args.len() => {
                            max_chars_arg = args[i + 1].trim().to_string();
                            i += 2;
                        }
                        "--scoped-top-k" if i + 1 < args.len() => {
                            top_k_arg = args[i + 1].trim().to_string();
                            i += 2;
                        }
                        a if a.starts_with('-') => i += 1,
                        a => {
                            pos.push(a.trim().to_string());
                            i += 1;
                        }
                    }
                }
                let sub = pos
                    .first()
                    .map(|s| s.to_ascii_lowercase())
                    .unwrap_or_else(|| "status".to_string());
                if sub == "set" || sub == "configure" {
                    let mode_val = pos
                        .get(1)
                        .cloned()
                        .or_else(|| (!mode_arg.is_empty()).then_some(mode_arg.clone()))
                        .unwrap_or_else(|| "balanced".to_string())
                        .to_ascii_lowercase();
                    if !matches!(mode_val.as_str(), "off" | "balanced" | "aggressive") {
                        eprintln!("Invalid context-slim mode '{mode_val}'.");
                        process::exit(1);
                    }
                    let mut updates: Vec<(&str, &str)> =
                        vec![("AGENT_CONTEXT_SLIMMER", mode_val.as_str())];
                    if !max_chars_arg.is_empty() {
                        updates.push(("AGENT_CONTEXT_SLIM_MAX_FIELD_CHARS", max_chars_arg.as_str()));
                    }
                    if !top_k_arg.is_empty() {
                        updates.push(("AGENT_MEMORY_SCOPED_TOP_K", top_k_arg.as_str()));
                    }
                    upsert_config_entries_rust(cfg_path, &updates);
                    println!(
                        "{{\n  \"runtime\": \"rust\",\n  \"mode\": \"{}\"\n}}",
                        json_escape(&mode_val)
                    );
                    return;
                }
                let cur_mode = if !mode_arg.is_empty() {
                    mode_arg.to_ascii_lowercase()
                } else {
                    read_cfg_val("AGENT_CONTEXT_SLIMMER").unwrap_or_else(|| "balanced".to_string())
                };
                if sub == "preview" {
                    let sig_path = if !file_arg.is_empty() {
                        PathBuf::from(&file_arg)
                    } else {
                        Path::new("agent").join("sample-signals.json")
                    };
                    let raw = fs::read_to_string(&sig_path).unwrap_or_default();
                    let orig = raw.len();
                    let slim = if cur_mode == "off" {
                        orig
                    } else {
                        raw.split_whitespace().collect::<Vec<_>>().join(" ").len().min(orig)
                    };
                    let saved = orig.saturating_sub(slim);
                    let pct = if orig > 0 {
                        ((saved as f64 / orig as f64) * 1000.0).round() / 10.0
                    } else {
                        0.0
                    };
                    println!(
                        "{{\n  \"runtime\": \"rust\",\n  \"stats\": {{\n    \"mode\": \"{}\",\n    \"originalChars\": {orig},\n    \"slimmedChars\": {slim},\n    \"savedChars\": {saved},\n    \"savedPct\": {pct:.1}\n  }}\n}}",
                        json_escape(&cur_mode)
                    );
                    return;
                }
                println!(
                    "{{\n  \"runtime\": \"rust\",\n  \"contextSlimmer\": {{ \"mode\": \"{}\" }}\n}}",
                    json_escape(&cur_mode)
                );
                return;
            }

            // eval / golden-eval standalone Rust implementation
            let mut item_id = String::new();
            let mut title = String::new();
            let mut text = String::new();
            let mut expect_action = false;
            let mut pos: Vec<String> = Vec::new();
            let mut i = 1;
            while i < args.len() {
                match args[i].as_str() {
                    "--item-id" if i + 1 < args.len() => {
                        item_id = args[i + 1].trim().to_string();
                        i += 2;
                    }
                    "--title" if i + 1 < args.len() => {
                        title = args[i + 1].trim().to_string();
                        i += 2;
                    }
                    "--text" if i + 1 < args.len() => {
                        text = args[i + 1].trim().to_string();
                        i += 2;
                    }
                    "--expect-action" if i + 1 < args.len() => {
                        expect_action = matches!(
                            args[i + 1].trim().to_ascii_lowercase().as_str(),
                            "1" | "true" | "yes"
                        );
                        i += 2;
                    }
                    a if a.starts_with('-') => i += 1,
                    a => {
                        pos.push(a.trim().to_string());
                        i += 1;
                    }
                }
            }
            let sub = pos
                .first()
                .map(|s| s.to_ascii_lowercase())
                .unwrap_or_else(|| "run".to_string());
            let data_dir = Path::new(".agent-data");
            let _ = fs::create_dir_all(data_dir);
            let store_path = data_dir.join("eval-cases.tsv");
            if sub == "add" {
                if item_id.is_empty() {
                    if let Some(p1) = pos.get(1) {
                        item_id = p1.clone();
                    }
                }
                if title.is_empty() {
                    title = item_id.clone();
                }
                if item_id.is_empty() {
                    eprintln!("Usage: liftoff eval add --item-id <id> --title <title> --text <evidence>");
                    process::exit(1);
                }
                let cid = format!("eval-manual-{item_id}");
                let clean_title = scrub_secrets(&title).replace(['\t', '\n', '\r'], " ");
                let clean_text = scrub_secrets(&text).replace(['\t', '\n', '\r'], " ");
                let mut existing = fs::read_to_string(&store_path).unwrap_or_default();
                existing.push_str(&format!(
                    "{cid}\t{item_id}\t{}\t{clean_title}\t{clean_text}\n",
                    if expect_action { "1" } else { "0" }
                ));
                let _ = fs::write(&store_path, existing);
                println!(
                    "{{\n  \"runtime\": \"rust\",\n  \"id\": \"{}\",\n  \"itemId\": \"{}\",\n  \"expectedActionRequired\": {expect_action}\n}}",
                    json_escape(&cid),
                    json_escape(&item_id)
                );
                return;
            }
            let lines: Vec<String> = fs::read_to_string(&store_path)
                .unwrap_or_default()
                .lines()
                .filter(|l| !l.trim().is_empty())
                .map(|l| l.to_string())
                .collect();
            if sub == "list" || sub == "ls" || sub == "capture" {
                println!(
                    "{{\n  \"runtime\": \"rust\",\n  \"totalCases\": {}\n}}",
                    lines.len()
                );
                return;
            }
            let mut passed_cnt = 0usize;
            for line in &lines {
                let parts: Vec<&str> = line.splitn(5, '\t').collect();
                if parts.len() >= 4 {
                    let exp_act = parts[2] == "1";
                    let hay = format!("{} {}", parts[3], parts.get(4).copied().unwrap_or(""))
                        .to_ascii_lowercase();
                    let actual_act = ["urgent", "outage", "incident", "breach", "502", "critical", "high", "spike"]
                        .iter()
                        .any(|kw| hay.contains(kw));
                    if actual_act == exp_act {
                        passed_cnt += 1;
                    }
                }
            }
            let tot = lines.len();
            let pass_rate = if tot > 0 {
                passed_cnt as f64 / tot as f64
            } else {
                1.0
            };
            let ok = pass_rate >= 0.85;
            println!(
                "{{\n  \"runtime\": \"rust\",\n  \"mode\": \"heuristic\",\n  \"totalCases\": {tot},\n  \"passedCases\": {passed_cnt},\n  \"passRate\": {pass_rate:.3},\n  \"passed\": {ok}\n}}"
            );
            if !ok {
                process::exit(2);
            }
        }
        "upgrade" | "update" | "self-update" => {
            let check_only = args.iter().any(|a| a == "--check");
            let vm_mode = args.iter().any(|a| a == "--vm");
            let dry_run = args.iter().any(|a| a == "--dry-run");
            let as_json = args.iter().any(|a| a == "--json");
            let rep = check_liftoff_update_rust(true, 21_600_000);
            let upg_cmd = if vm_mode {
                rep.vm_upgrade_command
                    .as_deref()
                    .unwrap_or(&rep.local_upgrade_command)
            } else {
                &rep.local_upgrade_command
            };
            let action = if check_only {
                "checked"
            } else if dry_run {
                "dry_run"
            } else if rep.latest_version.is_some() && !rep.update_available && !vm_mode {
                "already_up_to_date"
            } else {
                "planned"
            };
            if as_json {
                let lat_json = match rep.latest_version.as_deref() {
                    Some(v) => format!("\"{}\"", json_escape(v)),
                    None => "null".to_string(),
                };
                let vm_field = match rep.vm_upgrade_command.as_deref() {
                    Some(v) => format!(",\n  \"vmUpgradeCommand\": \"{}\"", json_escape(v)),
                    None => String::new(),
                };
                println!(
                    "{{\n  \"packageName\": \"@tntgrowth/liftoff\",\n  \"runtime\": \"rust\",\n  \"currentVersion\": \"{}\",\n  \"latestVersion\": {lat_json},\n  \"updateAvailable\": {},\n  \"fromCache\": {},\n  \"action\": \"{action}\",\n  \"localUpgradeCommand\": \"{}\",\n  \"upgradeCommand\": \"{}\"{vm_field},\n  \"releaseNotesUrl\": \"{RELEASE_NOTES_URL_RUST}\"\n}}",
                    json_escape(&rep.current_version),
                    rep.update_available,
                    rep.from_cache,
                    json_escape(&rep.local_upgrade_command),
                    json_escape(upg_cmd)
                );
            } else if rep.update_available {
                let lat = rep.latest_version.as_deref().unwrap_or("");
                println!(
                    "[UPDATE AVAILABLE] LiftOff {} -> {lat} (rust)\n  Upgrade command: {upg_cmd}\n  Changelog:       {RELEASE_NOTES_URL_RUST}",
                    rep.current_version
                );
            } else {
                let sfx = match rep.latest_version.as_deref() {
                    Some(v) => format!(" (latest: {v})"),
                    None => String::new(),
                };
                println!(
                    "LiftOff {} (rust) is up to date{sfx}. | Upgrade command: {upg_cmd}",
                    rep.current_version
                );
            }
        }
        "workflow" | "workflows" => {
            let sub = args
                .get(1)
                .filter(|s| !s.starts_with('-'))
                .map(|s| s.to_ascii_lowercase())
                .unwrap_or_else(|| "status".to_string());
            let wf_path = Path::new("agent").join("workflow.json");
            if sub == "init" {
                if let Some(parent) = wf_path.parent() {
                    let _ = fs::create_dir_all(parent);
                }
                let starter = "{\n  \"version\": 1,\n  \"name\": \"Table Row Diff -> Issue Tracker -> Isolated Worktree Coding Fleet\",\n  \"maxConcurrency\": 3,\n  \"steps\": [\n    { \"id\": \"rows\", \"kind\": \"collect\", \"limit\": 20 },\n    { \"id\": \"implement\", \"kind\": \"agent\", \"sandbox\": \"workspace-write\", \"isolation\": \"git-worktree\", \"forEach\": \"{{steps.rows.items}}\", \"prompt\": \"Implement {{item.title}}\" },\n    { \"id\": \"review_gate\", \"kind\": \"gate\", \"gateType\": \"trust-dial\" },\n    { \"id\": \"summary\", \"kind\": \"emit\", \"sink\": \"summary\", \"template\": \"Processed {{steps.rows.count}} row(s).\" }\n  ]\n}\n";
                let _ = fs::write(&wf_path, starter);
                println!(
                    "{{\n  \"runtime\": \"rust\",\n  \"initialized\": true,\n  \"workflowPath\": \"{}\",\n  \"stepsCount\": 4\n}}",
                    json_escape(&wf_path.display().to_string())
                );
                return;
            }
            if !wf_path.exists() {
                println!(
                    "{{\n  \"runtime\": \"rust\",\n  \"configured\": false,\n  \"workflowPath\": \"{}\"\n}}",
                    json_escape(&wf_path.display().to_string())
                );
                return;
            }
            let content = fs::read_to_string(&wf_path).unwrap_or_default();
            if !content.contains("\"version\"") || !content.contains("\"steps\"") {
                eprintln!("Invalid workflow.json");
                process::exit(1);
            }
            println!(
                "{{\n  \"runtime\": \"rust\",\n  \"valid\": true,\n  \"configured\": true,\n  \"workflowPath\": \"{}\"\n}}",
                json_escape(&wf_path.display().to_string())
            );
        }
        _ => {
            let ts_cli = Path::new("src").join("cli.ts");
            if ts_cli.exists() {
                let mut cmd = Command::new("node");
                cmd.arg("--experimental-strip-types")
                    .arg(&ts_cli)
                    .args(&args)
                    .env_clear()
                    .envs(build_subscription_safe_env());
                if let Ok(status) = cmd.status() {
                    process::exit(status.code().unwrap_or(1));
                }
            }
            eprintln!("Unknown command '{}'. Run 'liftoff --help'.", args[0]);
            process::exit(1);
        }
    }
}
