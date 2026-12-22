"""Compare installed CLI behavior in temporary workspaces without provider tools."""

import argparse
import errno
import json
import os
from pathlib import Path
import pty
import select
import shutil
import subprocess
import sys
import tempfile
import time
import unittest

ROOT = Path(__file__).resolve().parents[1]
NODE = [shutil.which("node"), str(ROOT / "src/cli.ts")]
RUNTIMES = {"python": [sys.executable, "-m", "liftoff_runtime.cli"]}


class Offboard(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name).resolve()
        self.cwd = self.home / "workspace"
        self.cwd.mkdir()
        self.registry = self.home / "custom" / "agents.json"
        self.registry.parent.mkdir()
        self.env = {
            "HOME": str(self.cwd), "LIFTOFF_HOME_DIR": str(self.home),
            "LIFTOFF_REGISTRY_PATH": str(self.registry), "PYTHONPATH": str(ROOT / "python"),
            "PATH": str(self.home / "no-programs"), "LANG": "C.UTF-8", "PYTHONUTF8": "1",
        }

    def project(self, folder, slug, extra=""):
        path = self.home / folder
        path.mkdir(parents=True, exist_ok=True)
        (path / "agent.config.env").write_text(f'export AGENT_SLUG="{slug}"\n{extra}\nPRIVATE_VALUE=never-print-this\n')
        return path

    def register(self, *paths, hidden=()):
        agents = [dict(repoDir=str(d), name=d.name, slug=d.name, addedAt="", updatedAt="") for d in paths]
        self.registry.write_text(json.dumps(dict(agents=agents, removed=list(map(str, hidden)))))

    def run_cli(self, command, *flags, success=True):
        result = subprocess.run([*command, "offboard", *flags], cwd=self.cwd, env=self.env,
                                input="1\n1\nREMOVE test\n", capture_output=True, text=True, timeout=20)
        self.assertNotIn("never-print-this", result.stdout + result.stderr)
        self.assertEqual(result.returncode == 0, success, (command, result.stdout, result.stderr))
        return json.loads(result.stdout) if success else result.stderr

    def terminal(self, command, answers, success=False, before_last_answer=None, flags=()):
        master, slave = pty.openpty()
        output = b""
        try:
            with subprocess.Popen([*command, "offboard", *flags], cwd=self.cwd, env=self.env,
                                  stdin=slave, stdout=slave, stderr=slave) as proc:
                os.close(slave)
                slave = None
                deadline = time.monotonic() + 12
                pending = list(answers)
                try:
                    while time.monotonic() < deadline:
                        if not select.select([master], [], [], 0.2)[0]:
                            continue
                        try:
                            chunk = os.read(master, 16384)
                        except OSError as exc:
                            if exc.errno != errno.EIO:
                                raise
                            break
                        if not chunk:
                            break
                        output += chunk
                        if pending and output.count(b"cancel: ") > len(answers) - len(pending):
                            if len(pending) == 1 and before_last_answer:
                                before_last_answer()
                            os.write(master, (pending.pop(0) + "\n").encode())
                    self.assertFalse(pending, output)
                    self.assertEqual(proc.wait(timeout=2) == 0, success, output)
                finally:
                    if proc.poll() is None:
                        proc.kill()
        finally:
            os.close(master)
            if slave is not None:
                os.close(slave)
        self.assertNotIn(b"never-print-this", output)
        return output.decode()

    def test_inventory_matches_node_without_a_checkout(self):
        current = self.project("workspace", "current", "AGENT_NAME='Team 🚀'\nGCP_PROJECT_ID=my-project")
        alias = self.home / "duplicate"
        alias.symlink_to(current, target_is_directory=True)
        hidden = self.project('other/paused "desk" 🚀', "paused", "AGENT_NAME=Hidden\nAGENT_PAUSED=true\nDEPLOY_SSH_HOST=root@192.0.2.1")
        self.register(current, alias, hidden=[hidden])
        examples = {
            "shared": "VPS_PROVIDER=hetzner\nDEPLOY_SSH_HOST=team@192.0.2.1",
            "hetzner": "VPS_PROVIDER=hetzner\nDEPLOY_SSH_HOST=192.0.2.2",
            "linode": "VPS_PROVIDER=linode\nDEPLOY_SSH_HOST=192.0.2.3",
            "digitalocean": "HOST_PROVIDER=digitalocean\nDEPLOY_SSH_HOST=192.0.2.4",
            "azure": "DEPLOY_TARGET=azure\nAZURE_RESOURCE_GROUP=group\nDEPLOY_SSH_HOST=192.0.2.5",
            "fly": "DEPLOY_TARGET=fly\nFLY_APP_NAME=app",
            "aws": "VPS_PROVIDER=lightsail\nAWS_REGION=us-west-2\nDEPLOY_SSH_HOST=192.0.2.6\nS3_BUCKET=aws-state-123456789012",
            "external": "VPS_PROVIDER=aws\nS3_REGION=us-west-2\nS3_ENDPOINT=https://example.org\nS3_BUCKET=external-state-123456789012",
            "legacy": "DEPLOY_TARGET=gcp\nGCP_PROJECT_ID=your-gcp-project-id",
            "custom": "GCP_PROJECT_ID=other\nGCE_INSTANCE_NAME=other-server",
            "duplicate": "GCP_PROJECT_ID=desk",
            "duplicate-2": "AGENT_SLUG=duplicate\nGCP_PROJECT_ID=desk\nAGENT_PAUSED=true",
            "bucket": "GCP_PROJECT_ID=my-project",
            "reader": "S3_BUCKET=my-project-bucket",
            "unsafe": "AGENT_SLUG=--oops\nGCP_PROJECT_ID=desk",
            "missing": "AGENT_SLUG=\nGCP_PROJECT_ID=desk",
        }
        for name, body in examples.items():
            self.project("CloudAgents/" + name, name, body)
        example = self.home / "CloudAgents/template"
        example.mkdir()
        (example / "agent.config.env.example").write_text("AGENT_SLUG=example\nGCP_PROJECT_ID=example")
        original = self.registry.read_bytes()
        expected = self.run_cli(NODE, "--json")
        self.assertEqual(len(expected), len(examples) + 2)
        by_slug = {r["slug"]: r for r in expected}
        self.assertEqual(by_slug["shared"]["shared"], ["Hidden"])
        self.assertEqual(by_slug["duplicate"]["scopes"], ["remove"])
        self.assertEqual(by_slug["bucket"]["scopes"], ["remove", "vm", "vm-ui"])
        self.assertEqual(by_slug["aws"]["scopes"], ["remove", "vm", "storage"])
        self.assertEqual(by_slug["template"]["scopes"], ["remove"])
        for name, cli in RUNTIMES.items():
            for flags in [[], ["--json"], ["--dry-run"]]:
                with self.subTest(runtime=name, flags=flags):
                    self.assertEqual(self.run_cli(cli, *flags), expected)
                    self.assertEqual(self.registry.read_bytes(), original)
            self.run_cli(cli, "--yes", success=False)

    def test_invalid_registry_blocks_even_a_dedicated_server(self):
        self.project("workspace", "test", "GCP_PROJECT_ID=project")
        for raw in ['{"agents":[]', '{"agents":null}', '{"agents":[],"removed":["relative"]}', '{"agents":[{}]}']:
            self.registry.write_text(raw)
            for cli in RUNTIMES.values():
                self.assertIn("registry", self.run_cli(cli, "--json", success=False))
                self.assertEqual(self.registry.read_text(), raw)

    def test_terminal_requires_current_configuration_and_exact_confirmation(self):
        first = self.project("CloudAgents/first", "test", "GCP_PROJECT_ID=project")
        second = self.project("other/second 🚀", "test", "GCP_PROJECT_ID=project\nAGENT_PAUSED=true")
        for name, cli in RUNTIMES.items():
            with self.subTest(runtime=name):
                self.register(first, second)
                before = self.registry.read_bytes()
                self.assertIn("Shared with", self.terminal(cli, ["1", "2"]))
                self.assertIn("did not match", self.terminal(cli, ["2", "1", "REMOVE Test"]))
                config = second / "agent.config.env"
                def change():
                    with config.open("a") as file:
                        file.write("AGENT_NAME=Changed\n")
                self.assertIn("changed", self.terminal(cli, ["2", "1", "REMOVE test"], before_last_answer=change))
                self.assertEqual(self.registry.read_bytes(), before)
                data = config.read_bytes()
                self.assertIn("Removed from the list", self.terminal(cli, ["2", "1", "REMOVE test"], success=True))
                self.assertEqual(config.read_bytes(), data)
                registry = json.loads(self.registry.read_text())
                self.assertEqual([r["repoDir"] for r in registry["agents"]], [str(first)])
                self.assertEqual(registry["removed"], [str(second)])
                self.assertEqual(self.registry.stat().st_mode & 0o077, 0)
                remaining = self.run_cli(cli, "--json")
                self.assertEqual(remaining, self.run_cli(NODE, "--json"))
                self.assertEqual(remaining[0]["scopes"], ["remove"])

    def test_new_cohost_blocks_server_action_after_selection(self):
        self.project("workspace", "test", "GCP_PROJECT_ID=project")

        def add_peer():
            self.project("CloudAgents/peer", "test", "GCP_PROJECT_ID=project")

        for name, cli in RUNTIMES.items():
            with self.subTest(runtime=name):
                output = self.terminal(cli, ["1", "2"], before_last_answer=add_peer)
                self.assertIn("changed", output)
                self.assertNotIn("Type DELETE", output)
                self.assertFalse(self.registry.exists())
                (self.home / "CloudAgents/peer/agent.config.env").unlink()

    def test_preview_flags_stay_read_only_in_a_terminal(self):
        self.project("workspace", "test", "GCP_PROJECT_ID=project")
        expected = self.run_cli(NODE, "--json")
        for name, cli in RUNTIMES.items():
            for flag in ["--dry-run", "--json"]:
                with self.subTest(runtime=name, flag=flag):
                    output = self.terminal(cli, [], success=True, flags=[flag])
                    self.assertEqual(json.loads(output[output.index("["):]), expected)
                    self.assertFalse(self.registry.exists())

    def test_missing_cli_preserves_the_listing(self):
        providers = {
            "gcp": "GCP_PROJECT_ID=project",
            "fly": "FLY_APP=test",
            "aws": "AWS_REGION=us-west-2\nS3_BUCKET=test-state-123456789012",
            "azure": "AZURE_RESOURCE_GROUP=group",
            "linode": "", "hetzner": "", "digitalocean": "",
        }
        for provider, settings in providers.items():
            ip = "" if provider in ("gcp", "fly") else "DEPLOY_SSH_HOST=192.0.2.1"
            self.project("workspace", "test", f"DEPLOY_TARGET={provider}\n{settings}\n{ip}")
            scopes = {"gcp": ["2", "3", "4"], "aws": ["2", "3"]}.get(provider, ["2"])
            for name, cli in RUNTIMES.items():
                for scope in scopes:
                    with self.subTest(runtime=name, provider=provider, scope=scope):
                        self.assertIn("Nothing was deleted", self.terminal(cli, ["1", scope]))
                        self.assertFalse(self.registry.exists())

    def test_default_home_and_discovery_only_removal(self):
        self.env.pop("LIFTOFF_REGISTRY_PATH")
        self.env.pop("LIFTOFF_HOME_DIR")
        for name, cli in RUNTIMES.items():
            with self.subTest(runtime=name):
                self.env["HOME"] = str(self.home / name)
                self.assertEqual(self.run_cli(cli), [])
                folder = self.home / name / "CloudAgents/test"
                subprocess.run([*cli, "bootstrap", "test"], cwd=self.cwd, env=self.env, check=True,
                               capture_output=True, timeout=15)
                self.assertTrue((folder / "agent.config.env").exists())
                self.assertEqual(self.run_cli(cli), self.run_cli(NODE, "--json"))
                self.assertIn("Removed from the list", self.terminal(cli, ["1", "1", "REMOVE test"], success=True))
                self.assertTrue(folder.exists())
                self.assertEqual(self.run_cli(cli), [])
                self.assertEqual(self.run_cli(NODE, "--json"), [])


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--go", type=Path)
    parser.add_argument("--rust", type=Path)
    args = parser.parse_args()
    for runtime, path in vars(args).items():
        if path:
            RUNTIMES[runtime] = [str(path.resolve(strict=True))]
    print("Checking Node inventory and standalone CLIs:", ", ".join(RUNTIMES), flush=True)
    unittest.main(argv=[sys.argv[0]], verbosity=2)
