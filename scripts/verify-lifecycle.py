"""Exercise real CLIs with no provider tools, model access or credentials."""

import argparse
from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import select
import shutil
import subprocess
import sys
import tempfile
import time
import unittest

ROOT = Path(__file__).resolve().parents[1]
NODE = [shutil.which("node"), str(ROOT / "src/cli.ts")]
RUNTIMES = {"node": NODE, "python": [sys.executable, "-B", "-m", "liftoff_runtime.cli"]}


class Lifecycle(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.env = dict(HOME=str(self.root), LIFTOFF_HOME_DIR=str(self.root), CI="true",
                        PYTHONPATH=str(ROOT / "python"), PATH=str(self.root / "empty"),
                        LANG="C.UTF-8", PYTHONUTF8="1")

    def cli(self, *args, command=NODE, cwd=None, fail=False):
        result = subprocess.run([*command, *args], cwd=cwd or self.root, env=self.env,
                                capture_output=True, text=True, timeout=25, stdin=subprocess.DEVNULL)
        self.assertEqual(result.returncode == 0, not fail, (command, args, result.stdout, result.stderr))
        return result.stderr if fail else result.stdout

    def test_capabilities(self):
        for runtime, command in RUNTIMES.items():
            with self.subTest(runtime=runtime):
                work = self.root / runtime
                work.mkdir()
                config = work / "agent.config.env"
                config.write_text('AGENT_SLUG="finance"\nAGENT_CLI="claude"\n')

                def invoke(*args, fail=False):
                    return self.cli(*args, command=command, cwd=work, fail=fail)

                expected = json.loads((ROOT / "package.json").read_text())["version"]
                self.assertEqual(invoke("--version").strip(), "liftoff " + expected)
                report = json.loads(invoke("capabilities", "--json"))
                self.assertEqual(report["runtime"], runtime)
                native = "native" if runtime == "node" else "requires-node"
                self.assertEqual(report["capabilities"], dict(bootstrap="native", offboard="native",
                                 pipeline=native, deploy="native" if runtime == "node" else "preview-only",
                                 setup=native, coding=native))

                def files():
                    return {f: (f.stat().st_mtime_ns, f.read_bytes()) for f in work.rglob("*") if f.is_file()}

                before = files()
                plan = json.loads(invoke("migrate-host", "-c", "docker", "--dry-run", "--json"))
                self.assertIn(plan.get("status", plan.get("stage")), ("dry_run", "planned"))
                self.assertFalse(plan.get("oldHostTimerPaused"))
                if runtime != "node":
                    self.assertEqual(json.loads(invoke("run", "--dry-run"))["status"], "dry_run")
                    self.assertIn("Node", invoke("run", fail=True))
                    self.assertIn("Node", invoke("daemon", "--once", fail=True))
                    self.assertIn("Node", invoke("deploy", "-c", "docker", fail=True))
                    self.assertIn("Node", invoke("migrate-host", "-c", "docker", fail=True))
                if runtime == "rust":
                    for action in ["undo", "replay", "auth-link"]:
                        self.assertIn("Node", invoke(action, fail=True))
                self.assertEqual(before, files())

    def test_cohost_survives_registration(self):
        self.assertIn("setup", json.loads(self.cli("status", "--json"))["action"])
        parent = self.root / "finance"
        peer = self.root / "external"
        self.cli("bootstrap", "Finance", "--dir", parent)
        self.cli("bootstrap", "Renamed", "--dir", parent)
        report = json.loads(self.cli("status", "--json", cwd=parent))
        self.assertEqual((report["name"], report["slug"]), ("Finance", "finance"))
        self.assertNotIn("next", report)
        with (parent / "agent.config.env").open("a") as config:
            config.write("\nGCP_PROJECT_ID=local-test-project\n")
        self.cli("agents", "add", "Support", "--share-host", "--dest", peer, cwd=parent)
        error = self.cli("deploy", "-c", "gcp", "--dry-run", "--allow-paid", cwd=peer, fail=True)
        self.assertIn("shared", error.lower())
        self.cli("pause", peer, "--local-only")
        self.cli("remove", peer)
        self.cli("bootstrap", "Marketing", "--dir", self.root / "third")
        inventory = json.loads(self.cli("offboard", "--json"))
        finance = next(row for row in inventory if row["slug"] == "finance")
        self.assertEqual(finance["shared"], ["Support"])
        self.assertEqual(finance["scopes"], ["remove"])
        self.cli("bootstrap", "Finance", "--dir", self.root / "duplicate")
        self.assertIn("full folder", self.cli("pause", "finance", "--local-only", fail=True))
        registry = self.root / ".liftoff/agents.json"
        registry.write_text("{")
        self.assertIn("registry", self.cli("bootstrap", "Other", "--dir", self.root / "other", fail=True))
        self.assertEqual(registry.read_text(), "{")

    def test_resume_without_restart(self):
        future = datetime.now(timezone.utc) + timedelta(minutes=35)
        calendar = future.strftime("*-*-* %H:%M:00 UTC")
        (self.root / "agent.config.env").write_text(
            f'AGENT_SLUG=scheduled\nAGENT_PAUSED=true\nAGENT_SCHEDULE_ONCALENDAR="{calendar}"\n'
            'UI_ENABLED=false\nSTORAGE_BACKEND=none\n')
        heartbeat = self.root / ".agent-data/scheduler-status.json"
        with subprocess.Popen([*NODE, "daemon"], cwd=self.root, env=self.env,
                              stdout=subprocess.PIPE, text=True) as daemon:
            try:
                self.assertTrue(select.select([daemon.stdout], [], [], 10)[0])
                self.assertIn("paused", daemon.stdout.readline().lower())
                self.assertFalse(heartbeat.exists())
                self.cli("resume", "--local-only")
                deadline = time.monotonic() + 32
                while not heartbeat.exists() and time.monotonic() < deadline:
                    time.sleep(0.25)
                report = json.loads(self.cli("status", "--json"))
                self.assertEqual(report["state"], "Scheduled", report)
                self.assertIn("next", report)
                self.assertEqual(json.loads(heartbeat.read_text())["pid"], daemon.pid)
            finally:
                daemon.terminate()
                daemon.wait(timeout=5)
        self.assertFalse(heartbeat.exists())


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--go", type=Path)
    parser.add_argument("--rust", type=Path)
    options = parser.parse_args()
    for language, executable in vars(options).items():
        if executable:
            RUNTIMES[language] = [str(executable.resolve())]
    unittest.main(argv=[sys.argv[0]], verbosity=2)
