// What an Ask costs, and what it blocks, when the model endpoint fails or stops answering.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { addBook, open } from "../src/store.ts";

const directory = mkdtempSync(join(tmpdir(), "guru-ask-failure-"));
const starter = open(join(directory, "starter.db"));
await addBook(starter, { title: "Notebook", author: "Writer", source: "notebook.txt", paginated: false,
  chunks: [{ chunk_id: 0, text: "The bird returns to the forest every spring.", page_start: "ch. 1", page_end: "ch. 1" }] });
starter.pragma("wal_checkpoint(TRUNCATE)");
starter.close();

const uploads = join(directory, "uploads");
// Question text older than 90 days goes. What happened and when stays, so usage can still be counted.
const past = new Database(join(directory, "log.db"));
past.exec("create table log (at text default (datetime('now')), user text, event text, q text)");
for (const [days, q] of [[91, "an old private question"], [89, "a recent question"]] as const) past.prepare("insert into log (at, user, event, q) values (datetime('now', ?), 'guest', 'find', ?)").run(`-${days} days`, q);
past.close();

let mode: "ok" | "fail" | "hang" | "empty" = "ok";
let hanging = 0;
const model = createServer(async (req, res) => {
  let raw = "";
  for await (const part of req) raw += part;
  if (mode === "fail") return void res.writeHead(502).end("down");
  // Only the last call hangs, so the earlier ones prove the request got all the way there.
  const composing = raw.includes("Reader question:");
  if (mode === "hang" && composing) { hanging++; res.on("close", () => hanging--); return; }
  const content = composing && mode === "empty" ? "" : composing ? "SYNOPSIS: In spring.\n\nWatch for it. [P0S0]" : "0";
  res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ choices: [{ message: { content } }] }));
});
await new Promise<void>((resolve) => model.listen(0, "127.0.0.1", resolve));

const PORT = 8954;
const TIMEOUT = 4000;
const base = `http://127.0.0.1:${PORT}`;
const server = spawn(process.execPath, ["src/server.ts"], { stdio: "ignore", env: { ...process.env,
  GURU_NO_DOTENV: "1", NODE_ENV: "development", PORT: String(PORT), GURU_STARTER: join(directory, "starter.db"),
  GURU_USER_DIR: join(directory, "users"), GURU_LOG_DB: join(directory, "log.db"), GURU_JOBS_DB: join(directory, "jobs.db"),
  GURU_SINGLE_USER: "reader", GURU_BASIC_AUTH: "reader:pw", GURU_GUEST: "guest", GURU_PROVIDER: "openai",
  OPENAI_BASE_URL: `http://127.0.0.1:${(model.address() as AddressInfo).port}/v1`, OPENAI_API_KEY: "stub",
  GURU_MODEL_TIMEOUT_MS: String(TIMEOUT), GURU_MAX_UPLOAD: "1000", GURU_UPLOADS: uploads,
} });
const until = async (done: () => boolean | Promise<boolean>, ms: number, what: string) => {
  for (const end = Date.now() + ms; !(await done());) {
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
};
try {
  await until(() => fetch(base).then(() => true, () => false), 20_000, "server start");
  const cookie = (await fetch(base)).headers.get("set-cookie")!.split(";")[0];
  const ask = (accept = "text/html", signal?: AbortSignal) => fetch(`${base}/ask`, { method: "POST", signal,
    headers: { cookie, accept, "content-type": "application/x-www-form-urlencoded" }, body: "q=when+does+the+bird+return" });
  const log = new Database(join(directory, "log.db"), { readonly: true });
  /** What the browser and its network have each spent. */
  const spent = () => (log.prepare("select used from ask_allowance where used > 0 order by key").all() as { used: number }[]).map((r) => r.used);

  // Under "no-referrer" a browser sends "Origin: null" with every form, and the origin check then
  // refuses the forms that need no script, such as clearing your history.
  assert.equal((await fetch(base)).headers.get("referrer-policy"), "same-origin");

  const answered = await ask();
  assert.equal(answered.status, 200);
  assert.match(await answered.text(), /returns to the forest/);
  assert.deepEqual(spent(), [1, 1], "an answer costs one question");

  mode = "fail";
  const failed = await ask();
  assert.equal(failed.status, 502);
  assert.match(await failed.text(), /not counted/);
  assert.deepEqual(spent(), [1, 1], "a failed answer costs nothing");
  const stream = await (await ask("text/event-stream")).text();
  assert.match(stream, /not counted/);
  assert.match(stream, /event: answer\ndata: .*"failed":true/, "the page can tell a failure from an answer, and give the question back");
  assert.match([...stream.matchAll(/event: quota\ndata: (.*)/g)].at(-1)![1], /4 of 5/, "the page shows the question given back");
  assert.deepEqual(spent(), [1, 1]);

  // A reader who leaves frees their place at once and stops the model call they left behind.
  // The question stays spent, or leaving early would be a way to run model calls for free.
  mode = "hang";
  const leaving = new AbortController();
  const left = ask("text/event-stream", leaving.signal).then((r) => r.text()).catch(() => "left");
  await until(() => hanging === 1, 5000, "the first question reaches the model");
  assert.equal((await ask()).status, 429, "one answer at a time while the reader waits");
  leaving.abort();
  await left;
  await until(() => hanging === 0, TIMEOUT / 4, "leaving cancels the model call");
  mode = "ok";
  assert.equal((await ask()).status, 200, "the next question is accepted");
  assert.deepEqual(spent(), [3, 3], "the abandoned question and the answered one both count");

  // A reader who stays is told, rather than left waiting on an endpoint that never replies.
  mode = "hang";
  const stalled = await ask("text/html", AbortSignal.timeout(TIMEOUT * 2));
  assert.equal(stalled.status, 502);
  assert.deepEqual(spent(), [3, 3], "a stalled answer costs nothing");
  // A model that spends its tokens thinking replies with nothing. That is a failure, not an answer.
  mode = "empty";
  const empty = await ask();
  assert.equal(empty.status, 502);
  assert.match(await empty.text(), /not counted/);
  assert.deepEqual(spent(), [3, 3]);
  assert.deepEqual(log.prepare("select event, q from log where event = 'find' order by at").all(), [{ event: "find", q: "" }, { event: "find", q: "a recent question" }]);
  assert.match(await (await fetch(base)).text(), /for up to 90 days/, "the page says how long");
  const outcomes = (log.prepare("select outcome from log where event = 'ask' order by rowid").all() as { outcome: string | null }[]).map((r) => r.outcome);
  assert.deepEqual(outcomes, ["answered", "failed", "failed", "left", "answered", "failed", "failed"], "the operator can tell a failure from an answer");
  log.close();

  // Only a file over the limit is called too large. A full or missing disk is not the reader's doing.
  const upload = (bytes: number) => fetch(`${base}/upload?name=book.pdf`, { method: "PUT", headers: { authorization: `Basic ${Buffer.from("reader:pw").toString("base64")}` }, body: Buffer.alloc(bytes) });
  assert.equal((await upload(100)).status, 202);
  const large = await upload(2000);
  assert.equal(large.status, 413);
  assert.match(await large.text(), /too large/);
  rmSync(uploads, { recursive: true, force: true });
  writeFileSync(uploads, "not a directory");
  const broken = await upload(100);
  assert.equal(broken.status, 500);
  assert.match(await broken.text(), /could not be saved/);
  console.log("failed and abandoned Ask tests ok");
} finally {
  server.kill(); model.close(); model.closeAllConnections();
  rmSync(directory, { recursive: true, force: true });
}
