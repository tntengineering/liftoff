mod inventory;
mod json;
mod provider;

use inventory::{clean, Agent, Fleet};
use provider::{inspect, Resource};
use std::io::{self, IsTerminal, Write};

const HELP:&str="liftoff offboard [--json | --dry-run]\nRun without flags in a terminal to choose an agent. Both flags only list agents.";
const CHANGED: &str = "The agent or host changed. Review the list again.";
const CANCELLED: &str = "Cancelled. Nothing was removed.";

fn prompt(message: &str) -> Result<String, &'static str> {
    print!("{message}");
    io::stdout().flush().map_err(|_| CANCELLED)?;
    let mut answer = String::new();
    io::stdin().read_line(&mut answer).map_err(|_| CANCELLED)?;
    if !answer.ends_with('\n') {
        return Err(CANCELLED);
    }
    answer.pop();
    if answer.ends_with('\r') {
        answer.pop();
    }
    Ok(answer)
}

fn choose(question: &str, labels: &[String]) -> Result<usize, &'static str> {
    println!("{question}");
    for (index, label) in labels.iter().enumerate() {
        println!("{}. {}", index + 1, clean(label));
    }
    let answer = prompt("Enter a number or press Enter to cancel: ")?;
    (0..labels.len())
        .find(|i| (i + 1).to_string() == answer)
        .ok_or(CANCELLED)
}

fn current(selected: &Agent, scope: &str) -> Result<Fleet, &'static str> {
    let fleet = Fleet::discover()?;
    if !fleet
        .agents
        .iter()
        .any(|agent| agent.matches(selected, scope))
    {
        return Err(CHANGED);
    }
    Ok(fleet)
}

fn preview(a: &Agent, scope: &str) -> Result<Vec<Resource>, &'static str> {
    current(a, scope)?;
    if scope == "remove" {
        return Ok(vec![]);
    }
    let targets=inspect(a,scope).ok_or("Could not verify ownership. Check the provider CLI, account and resource ID. Buckets need a matching liftoff-agent tag. Nothing was deleted.")?;
    current(a, scope)?;
    Ok(targets)
}

fn confirm(a: &Agent, scope: &str) -> Result<(), &'static str> {
    let plan = preview(a, scope)?;
    println!("{}\n{}", clean(&a.dir), a.host);
    for target in &plan {
        println!("{} · {}", target.label, target.id);
    }
    let phrase = match scope {
        "remove" => {
            println!("Files, schedules and cloud charges remain. This only hides the agent from the list.");
            format!("REMOVE {}", a.slug)
        }
        "storage" => {
            println!("This deletes all backups in the bucket. Stop writes first. The VM and local files stay.");
            format!("DELETE {}", a.bucket)
        }
        _ => {
            println!("Server data and attached disks may be lost. Backups and local files stay. Other services may still cost money.");
            format!("DELETE {}", a.slug)
        }
    };
    if clean(&phrase) != phrase
        || prompt(&format!(
            "Type {phrase} to confirm or press Enter to cancel: "
        ))? != phrase
    {
        return Err("Confirmation did not match. Nothing was removed.");
    }
    if scope == "remove" {
        current(a, scope)?.hide(a)?;
        println!("Removed from the list. Files and cloud services are unchanged.");
        return Ok(());
    }
    if preview(a, scope)? != plan {
        return Err(CHANGED);
    }
    for target in plan {
        if target
            .request(a.provider == "aws" && scope == "vm")
            .is_none()
        {
            eprintln!("Deletion unconfirmed for {}.", target.label);
            return Err("Check the provider before retrying. The agent remains listed.");
        }
        println!("Deletion requested for {}.", target.label);
    }
    println!("Verify completion and remaining charges with the provider before removing the agent from this list.");
    Ok(())
}

pub fn run(args: &[String]) -> Result<(), &'static str> {
    if args.len() == 1 && matches!(args[0].as_str(), "--help" | "-h") {
        println!("{HELP}");
        return Ok(());
    }
    if args
        .iter()
        .any(|arg| !matches!(arg.as_str(), "--json" | "--dry-run"))
    {
        return Err(HELP);
    }
    let fleet = Fleet::discover()?;
    if !args.is_empty() || !io::stdin().is_terminal() || !io::stdout().is_terminal() {
        let items = fleet.agents.iter().map(Agent::summary).collect::<Vec<_>>();
        println!("[{}]", items.join(",\n"));
        return Ok(());
    }
    if fleet.agents.is_empty() {
        println!("No agents listed on this computer.");
        return Ok(());
    }
    let labels = fleet
        .agents
        .iter()
        .map(|a| {
            if a.host == a.provider {
                format!("{} · {} · {}", a.name, a.provider, a.dir)
            } else {
                format!("{} · {} · {} · {}", a.name, a.provider, a.host, a.dir)
            }
        })
        .collect::<Vec<_>>();
    let a = &fleet.agents[choose("Which agent?", &labels)?];
    println!("{}", a.note);
    let actions = a
        .scopes
        .iter()
        .map(|scope| {
            match *scope {
                "remove" => "Remove from this list only",
                "vm" => "Delete the server only",
                "vm-ui" => "Delete the server and its dedicated dashboard",
                "storage" => "Delete the dedicated backup bucket and its contents",
                _ => unreachable!(),
            }
            .to_owned()
        })
        .collect::<Vec<_>>();
    confirm(
        a,
        a.scopes[choose("What should LiftOff remove?", &actions)?],
    )
}
