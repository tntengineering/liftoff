import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import net from "node:net";
import { createInterface } from "node:readline";

export const recipes = ["ad-spend-guard", "landing-page-qa", "call-lead-scorer"];

export async function verifySetup(command, args, options, legacySetup) {
  const probe = net.createServer();
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  const base = "http://127.0.0.1:" + port;
  const server = spawn(command, [...args, "setup", "--port", String(port)], {
    ...options,
    stdio: ["ignore", "pipe", "inherit"],
  });
  const stopped = once(server, "close");
  const timeout = setTimeout(() => server.kill("SIGKILL"), 45000);
  async function request(route, form, location = /^\/setup(?!.*error=)/) {
    const response = await fetch(base + route, {
      method: form ? "POST" : "GET",
      headers: { Origin: base },
      body: form ? new URLSearchParams(form) : undefined,
      redirect: "manual",
      signal: AbortSignal.timeout(15000),
    });
    const body = await response.text();
    if (form) {
      assert.ok([302, 303].includes(response.status), route + " expected a redirect");
      assert.match(response.headers.get("location") ?? "", location);
    } else {
      assert.equal(response.status, 200, route);
    }
    return body;
  }
  try {
    const lines = createInterface({ input: server.stdout });
    let listening = false;
    for await (const line of lines) {
      if (line.includes(base + "/setup")) {
        listening = true;
        break;
      }
    }
    assert.ok(listening, "Setup did not start on the requested loopback port");
    const page = await request("/setup");
    for (const recipe of recipes) {
      assert.ok(page.includes("/setup?demo=" + recipe), "Missing setup link for " + recipe);
      const demo = await request("/setup?demo=" + recipe);
      assert.ok(demo.includes('id="practice-preview-card"'), "Missing preview for " + recipe);
      if (recipe !== "landing-page-qa") {
        assert.ok(demo.includes('action="/setup/sheets"'), "Missing Google Sheets form for " + recipe);
      }
    }
    const state = async () => JSON.parse(await request("/setup/checks"));
    assert.equal((await state()).active, false);
    await request("/setup/apply-recipe", { recipe_id: recipes[0], rows: "Budget check\t120\t100" });
    const saved = await request(legacySetup ? "/setup?preview=1" : "/setup");
    assert.ok(saved.includes("Budget check") && saved.includes("Over budget"), "Missing spend finding");
    const source = saved.match(/name="source" value="([a-f0-9]{64})"/)?.[1];
    assert.ok(source, "Missing local check controls");
    if (legacySetup) {
      await request("/setup/checks", { action: "start", source, interval: "60" });
      const started = await state();
      assert.ok(started.active && started.last);
      await request("/setup/checks", { action: "pause", source });
      assert.equal((await state()).active, false);
      assert.match(await request("/setup"), /Over budget/);
      console.log("Previous public CLI preview and timer compatibility passed.");
      return;
    }
    const first = await state();
    assert.ok(first.last, "No initial local check");
    assert.equal(first.attention, 1);
    assert.ok(!saved.includes('id="frequency"'));
    await request("/setup?preview=1");
    await request("/setup?demo=" + recipes[0]);
    assert.equal((await state()).last, first.last);
    await request("/setup/checks", { action: "start", source, interval: "60" }, /^\/setup\?error=Paste/);
    assert.equal((await state()).active, false);
    assert.match(await request("/setup"), /Over budget/);
    console.log("Loopback setup, saved data, local history and schedule guard passed.");
  } finally {
    server.kill("SIGTERM");
    await stopped;
    clearTimeout(timeout);
  }
}
