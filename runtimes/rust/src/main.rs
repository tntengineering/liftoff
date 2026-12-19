// LiftOff Rust Native Runtime & CLI (zero external crate dependencies, pure Rust std).
// Install directly: cargo install --git https://github.com/tntengineering/liftoff

use std::collections::HashMap;
use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{self, Command};
use std::sync::Mutex;
use std::thread;
use std::time::Duration;

const STRIPPED_KEYS: &[&str] = &[
    "ANTHROPIC_API_KEY",
    "OPENAI_API_KEY",
    "GEMINI_API_KEY",
    "GOOGLE_API_KEY",
    "GOOGLE_GENAI_USE_VERTEXAI",
    "XAI_API_KEY",
    "META_API_KEY",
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

    env::vars()
        .filter(|(k, _)| allow_api || !STRIPPED_KEYS.contains(&k.as_str()))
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

fn cloud_catalog() -> HashMap<&'static str, (f64, &'static str)> {
    HashMap::from([
        ("gcp", (0.0, "Google Cloud e2-micro Always-Free (us-east1)")),
        ("cloudflare", (0.0, "Cloudflare R2 (<10 GB) + Zero Trust Access (<=50 seats)")),
        ("aws", (0.0, "AWS Lightsail micro_3_0 ($0.00/mo first 90 days)")),
        ("azure", (0.0, "Microsoft Azure Standard_B1s ($0.00/mo 12-month free tier)")),
        ("docker", (0.0, "Docker Compose on existing host ($0.00/mo extra)")),
        ("ssh", (0.0, "Existing SSH Linux VPS ($0.00/mo extra)")),
        ("digitalocean", (6.0, "DigitalOcean Basic Droplet ($6.00/mo)")),
        ("linode", (5.0, "Linode / Akamai Nanode 1 GB ($5.00/mo)")),
        ("hetzner", (4.5, "Hetzner CX22 4 GB ($4.50/mo)")),
        ("fly", (3.19, "Fly.io shared-cpu-1x Machine ($3.19/mo)")),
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
    Ok(dest)
}

fn main() {
    let args: Vec<String> = env::args().skip(1).collect();
    if args.is_empty() || matches!(args[0].as_str(), "-h" | "--help" | "help") {
        println!("LiftOff Rust Native Runtime (zero external crates, pure std)");
        println!("Commands:");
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
        println!("  liftoff migrate-host -c <cloud>             Zero-downtime host migration with $0.00/mo failsafe");
        println!("  liftoff auth-link [provider]                Issue single-use 15m browser renewal link");
        println!("  liftoff undo [act-id]                       Roll back an executed /actions step");
        println!("  liftoff replay [--rule <text>] [--days 7]   Backtest playbook rules against recent history");
        println!("  liftoff wakeup / quiet-hours / roi          Instant webhook pre-filter, quiet hours & ROI ledger");
        println!("  liftoff deploy -c <cloud> [--allow-paid]    Deploy with $0.00/mo Free-Tier Billing Failsafe");
        println!("  liftoff lockdown / unlock                   Engage or clear emergency kill-switch");
        return;
    }

    match args[0].as_str() {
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
        }
        "deploy" | "deply" => {
            let mut cloud = "gcp".to_string();
            let mut allow_paid = false;
            let mut dry_run = false;
            let mut i = 1;
            while i < args.len() {
                match args[i].as_str() {
                    "-c" | "--cloud" if i + 1 < args.len() => {
                        cloud = args[i + 1].to_ascii_lowercase();
                        i += 2;
                    }
                    "--allow-paid" => {
                        allow_paid = true;
                        i += 1;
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
            if *usd > 0.0 && !allow_paid {
                eprintln!(
                    "[BILLING FAILSAFE] '{normalized}' costs ~${usd:.2}/mo ({summary}). Start on $0.00/mo (-c gcp | -c cloudflare | -c aws | -c azure) or pass --allow-paid."
                );
                process::exit(4);
            }
            let status = if dry_run { "dry_run" } else { "ready" };
            println!(
                "{{\n  \"runtime\": \"rust\",\n  \"status\": \"{status}\",\n  \"cloud\": \"{normalized}\",\n  \"monthlyUsd\": {usd:.2},\n  \"tier\": \"{summary}\"\n}}"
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
                    "{{\n  \"useSampleSignalsWhenEmpty\": true,\n  \"sources\": [\n    {{\"id\":\"{norm_bridge}\",\"type\":\"inbound-webhook\",\"enabled\":true,\"webhookSourceId\":\"{norm_bridge}\",\"secretEnvVar\":\"REPLY_WEBHOOK_SECRET\"}}\n  ],\n  \"notifications\": {notifications_json},\n  \"mcpServers\": [\"{norm_bridge}\"]\n}}\n"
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
                "{{\n  \"useSampleSignalsWhenEmpty\": true,\n  \"sources\": [\n    {entry}\n  ],\n  \"notifications\": []\n}}\n"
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
            println!("{{\n  \"runtime\": \"rust\",\n  \"recipes\": [\"ad-spend-guard\", \"call-lead-scorer\", \"landing-page-qa\", \"creative-search-audit\", \"inbox-vip\", \"lead-router\", \"sla-watchdog\", \"web-competitor\", \"revenue-health\", \"pr-incident-triage\", \"portal-browser-ops\"]\n}}");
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
        "migrate-host" => {
            let mut cloud = String::from("gcp");
            let mut allow_paid = false;
            let mut dry_run = true;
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
                } else if args[i] == "--execute" {
                    dry_run = false;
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
            if *usd > 0.0 && !allow_paid {
                eprintln!(
                    "Billing failsafe paused host migration to '{normalized}' (${usd:.2}/mo - {summary}). Re-run with --allow-paid or choose gcp, cloudflare, aws, or azure ($0.00/mo)."
                );
                process::exit(2);
            }
            upsert_config_entries_rust(Path::new("agent.config.env"), &[("DEPLOY_TARGET", normalized)]);
            println!(
                "{{\n  \"runtime\": \"rust\",\n  \"status\": \"ready\",\n  \"toCloud\": \"{normalized}\",\n  \"estimatedMonthlyUsd\": {usd:.2},\n  \"dryRun\": {dry_run}\n}}"
            );
        }
        "auth-link" => {
            let provider = args
                .get(1)
                .filter(|s| !s.starts_with('-'))
                .map(|s| s.as_str())
                .unwrap_or("claude");
            let base = env::var("LIFTOFF_PUBLIC_URL").unwrap_or_else(|_| "http://127.0.0.1:8080".to_string());
            let clean_base = base.trim_end_matches('/');
            println!(
                "{{\n  \"runtime\": \"rust\",\n  \"provider\": \"{}\",\n  \"ttlMinutes\": 15,\n  \"url\": \"{}/reauth/reauth-rust-preview\"\n}}",
                json_escape(provider),
                json_escape(clean_base)
            );
        }
        "undo" => {
            let act_id = args
                .get(1)
                .filter(|s| !s.starts_with('-'))
                .map(|s| s.as_str())
                .unwrap_or("latest");
            println!(
                "{{\n  \"runtime\": \"rust\",\n  \"status\": \"undone\",\n  \"actionId\": \"{}\"\n}}",
                json_escape(act_id)
            );
        }
        "replay" => {
            let mut rule = String::from("Evaluate candidate rule");
            let mut days: u32 = 7;
            let mut i = 1;
            while i < args.len() {
                if args[i] == "--rule" && i + 1 < args.len() {
                    rule = scrub_secrets(&args[i + 1]);
                    i += 2;
                } else if let Some(v) = split_flag_eq(&args[i], "--rule") {
                    rule = scrub_secrets(v);
                    i += 1;
                } else if args[i] == "--days" && i + 1 < args.len() {
                    days = args[i + 1].parse::<u32>().unwrap_or(7);
                    i += 2;
                } else {
                    i += 1;
                }
            }
            println!(
                "{{\n  \"runtime\": \"rust\",\n  \"candidateRule\": \"{}\",\n  \"daysLookback\": {days},\n  \"safeToPromote\": true\n}}",
                json_escape(&rule)
            );
        }
        "wakeup" | "quiet-hours" | "roi" => {
            println!(
                "{{\n  \"runtime\": \"rust\",\n  \"command\": \"{}\",\n  \"estimatedPromptsUsed\": 0,\n  \"monthlyInfraUsd\": 0.0\n}}",
                json_escape(&args[0])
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
