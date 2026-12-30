#!/usr/bin/env node
/**
 * The guest allowance, end to end.
 *
 * The unit-level half of this lives in `server.ts --selfcheck`, which proves a device cookie
 * cannot be forged. This proves the part that only shows up over HTTP: that two browsers
 * behind one address get separate allowances, and that the address still stops handing them
 * out. Those two pull in opposite directions and the whole design is where they meet, so a
 * regression in either one is silent without this.
 *
 * The model endpoint is a local stub that always succeeds. A failed model call gives its
 * question back, so an endpoint that refuses connections would never spend an allowance.
 */
import assert from "node:assert";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { open } from "../src/store.ts";

const PORT = 8952;
const ASKS = 5;
const DEVICES = 2;
const dir = mkdtempSync(join(tmpdir(), "guru-quota-"));
const starter = open(join(dir, "starter.db"));
starter.prepare("insert into books (id, title, author, source, paginated) values (1, 'Notebook', 'Writer', 'notebook.txt', 0)").run();
starter.close();

const model = createServer((_req, res) => {
  res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ choices: [{ message: { content: "stillness" } }] }));
});
await new Promise<void>((resolve) => model.listen(0, "127.0.0.1", resolve));

const srv = spawn("node", ["src/server.ts"], {
  stdio: ["ignore", "ignore", "ignore"],
  env: {
    ...process.env,
    PORT: String(PORT),
    NODE_ENV: "development",
    GURU_DB: join(dir, "lib.db"),
    GURU_STARTER: join(dir, "starter.db"),
    GURU_JOBS_DB: join(dir, "jobs.db"),
    GURU_LOG_DB: join(dir, "log.db"),
    GURU_USER_DIR: join(dir, "users"),
    GURU_SINGLE_USER: "reader",
    GURU_BASIC_AUTH: "reader:pw,owner:ownerpw",
    GURU_OPERATORS: "owner",
    GURU_LIBRARIAN: "owner",
    GURU_DEMO: "1",
    GURU_GUEST: "guest",
    GURU_GUEST_DEVICES: String(DEVICES),
    GURU_TRUST_PROXY: "1",
    DEEPINFRA_API_KEY: "unused",
    DEEPINFRA_BASE_URL: `http://127.0.0.1:${(model.address() as AddressInfo).port}/v1`,
  },
});

const base = `http://127.0.0.1:${PORT}`;
const cleanup = () => {
  srv.kill();
  model.close();
  model.closeAllConnections();
  rmSync(dir, { recursive: true, force: true });
};

try {
  for (let i = 0; ; i++) {
    try {
      await fetch(base + "/");
      break;
    } catch {
      if (i > 80) throw new Error("server did not start");
      await new Promise((r) => setTimeout(r, 250));
    }
  }

  /** A browser that has never been here: takes whatever `gd` cookie it is handed. */
  const browser = async () => {
    const response = await fetch(base + "/");
    assert.equal(response.status, 200, "isolated starter serves the guest page");
    const c = response.headers.get("set-cookie");
    assert.ok(c?.startsWith("gd="), "a first visit is issued a device cookie");
    assert.match(c!, /HttpOnly/, "the id is not readable from script");
    return c!.split(";")[0];
  };

  /** `xff` is what the client claims; the last entry is what our own proxy appended. */
  const ask = async (cookie: string, seenBy: string) =>
    (
      await fetch(base + "/ask", {
        method: "POST",
        redirect: "manual",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          cookie,
          "x-forwarded-for": `1.2.3.4, ${seenBy}`,
        },
        body: "q=" + encodeURIComponent("what is stillness?"),
      })
    ).status;
  const spent = (s: number) => s === 429;

  // Shared links arrive with tracking parameters, and link checkers send HEAD.
  for (const [method, path, status] of [["GET", "/?fbclid=abc&utm_source=x", 200], ["HEAD", "/", 200], ["HEAD", "/?utm_source=x", 200], ["GET", "/nope", 404], ["GET", "/nope?utm_source=x", 404], ["POST", "/", 404]] as const) {
    assert.equal((await fetch(base + path, { method })).status, status, `${method} ${path}`);
  }

  const a = await browser();
  const b = await browser();
  assert.notEqual(a, b, "each browser gets its own id");

  const HERE = "9.9.9.9";
  for (let i = 0; i < 11; i++) {
    const response = await fetch(base + (i % 2 ? "/ask" : "/find"), {
      method: "POST", headers: { "x-forwarded-for": "203.0.113.200" }, body: "mode=find&q=",
    });
    assert.equal(response.status, i < 10 ? 400 : 429, "Find aliases share the guest request limit");
  }
  for (let i = 0; i < ASKS; i++) assert.ok(!spent(await ask(a, HERE)), `A ask ${i + 1} is allowed`);
  assert.ok(spent(await ask(a, HERE)), "A is out after its own allowance");
  const scopedLimit = await fetch(base + "/ask", {
    method: "POST", headers: { cookie: a, "x-forwarded-for": `1.2.3.4, ${HERE}` }, body: "q=stillness&book=1",
  });
  assert.equal(scopedLimit.status, 429);
  assert.match(await scopedLimit.text(), /<option value="1"[^>]* selected>/, "Find keeps the selected book after the guest allowance runs out");

  // The whole point: B shares an address with a browser that is already out, and is not
  // punished for it. This is what per-address counting got wrong.
  for (let i = 0; i < ASKS; i++) assert.ok(!spent(await ask(b, HERE)), `B ask ${i + 1} is its own`);
  assert.ok(spent(await ask(b, HERE)), "B is out after its own allowance");

  // And the other direction: clearing the cookie asks for a new id, and the server will give
  // one, so the address has to be what stops the loop.
  const c = await browser();
  assert.ok(spent(await ask(c, HERE)), "the address ceiling refuses a fresh browser");

  const forged = "gd=" + "0".repeat(32) + "." + "f".repeat(32);
  assert.ok(spent(await ask(forged, HERE)), "a forged cookie opens no bucket");

  // A different network is untouched by this one's spending.
  assert.ok(!spent(await ask(await browser(), "8.8.8.8")), "another address still has its own");

  const counters = new Database(join(dir, "log.db"));
  counters.prepare("update ask_allowance set trial_ended = '2000-01-01', day = '2000-01-01', daily_used = 0").run();
  for (let i = 0; i < 5; i++) assert(!spent(await ask(a, HERE)), `returning guest gets daily request ${i + 1}`);
  assert(spent(await ask(a, HERE)), "sixth daily request refused");
  const auth = { authorization: 'Basic ' + Buffer.from('reader:pw').toString('base64') };
  const signedAsk = () => fetch(base + '/ask', { method: 'POST', headers: auth, body: 'q=stillness' }).then((r) => r.status);
  for (let i = 0; i < 5; i++) assert(!spent(await signedAsk()), "signed-in initial request allowed");
  assert(spent(await signedAsk()), "signed-in sixth initial request refused");
  counters.prepare("update ask_allowance set trial_ended = '2000-01-01', day = '2000-01-01', daily_used = 0 where key = 'reader:reader'").run();
  const simultaneous = await Promise.all(Array.from({ length: 8 }, signedAsk));
  // One answer at a time per reader, so some of these wait their turn. None may add a slot.
  let accepted = simultaneous.filter((code) => !spent(code)).length;
  assert(accepted >= 1 && accepted <= 5, "parallel requests never exceed the daily slots");
  while (!spent(await signedAsk())) accepted++;
  assert.equal(accepted, 5, "parallel and later requests share exactly five daily slots");
  const ownerAuth = { authorization: 'Basic ' + Buffer.from('owner:ownerpw').toString('base64') };
  const ownerHome = await (await fetch(base + '/', { headers: ownerAuth })).text();
  assert.match(ownerHome, /Owner access. Ask requests are unlimited/);
  assert.match(ownerHome, /Add a book/, "owner controls remain visible in demo mode");
  for (let i = 0; i < 7; i++) assert(!spent(await fetch(base + '/ask', { method: 'POST', headers: ownerAuth, body: 'q=stillness' }).then((r) => r.status)), "owner bypasses request allowance");
  assert.equal(counters.prepare("select count(*) n from ask_allowance where key = 'reader:owner'").get().n, 0);
  counters.close();
  console.log("guest and signed-in quota tests ok");
} finally {
  cleanup();
}
