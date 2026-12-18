// LiftOff Rust Native Runtime & CLI (zero external crate dependencies, pure Rust std).
// Install directly: cargo install --git https://github.com/tntengineering/liftoff

use std::collections::HashMap;
use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{self, Command};

const STRIPPED_KEYS: &[&str] = &[
    "ANTHROPIC_API_KEY",
    "OPENAI_API_KEY",
    "GEMINI_API_KEY",
    "GOOGLE_API_KEY",
    "GOOGLE_GENAI_USE_VERTEXAI",
];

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
        println!("  liftoff doctor                              Verify Rust runtime, subscription env & SSRF guard");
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
