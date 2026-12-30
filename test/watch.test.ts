import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = mkdtempSync(join(tmpdir(), "guru-watch-"));
let account: unknown = { suspended: false }, models = ["m-one", "m-two"];
const provider = createServer((req, res) => {
  if (req.url === "/account" && req.headers.authorization !== "Bearer good") return void res.writeHead(401).end("{}");
  res.end(JSON.stringify(req.url === "/account" ? account : { data: models.map((id) => ({ id })) }));
});
await new Promise<void>((resolve) => provider.listen(0, "127.0.0.1", resolve));
try {
  // The provider check, fed on stdin from the project root as it is in the container.
  const base = `http://127.0.0.1:${(provider.address() as AddressInfo).port}`;
  const check = (key = "good", url = base) => new Promise<string>((resolve) => {
    const child = execFile(process.execPath, ["--input-type=module"], { env: { ...process.env, GURU_NO_DOTENV: "1", GURU_PROVIDER: "openai", OPENAI_BASE_URL: url, OPENAI_API_KEY: key, GURU_PIPELINE_MODEL: "m-one", GURU_ANSWER_MODEL: "m-two", GURU_ACCOUNT_URL: `${url}/account` } },
      (error, stdout) => resolve(`${error ? "down" : "up"} ${stdout.trim()}`.trim()));
    child.stdin!.end(readFileSync("deploy/provider-check.mjs"));
  });
  assert.equal(await check(), "up");
  assert.match(await check("bad"), /^down .*401/);
  assert.match(await check("good", "http://127.0.0.1:9"), /^down .*could not be reached/);
  account = { suspended: true };
  assert.match(await check(), /^down .*suspended/);
  account = {}; models = ["m-one"];
  assert.match(await check(), /^down .*no longer lists m-two/);

  // The outage logic, with stand-ins for curl, docker and the alert.
  const bin = join(root, "bin"), sent = join(root, "sent"), broken = join(root, "alert-broken"); mkdirSync(bin);
  const tool = (name: string, code: string) => writeFileSync(join(bin, name), `#!/bin/sh\n${code}\n`, { mode: 0o755 });
  tool("curl", 'exit "$SITE"');
  tool("docker", 'case "$1" in ps) echo guru-app;; exec) [ "$ASK" = 0 ] || echo "the model provider answered 402"; exit "$ASK";; esac');
  tool("alert", `[ ! -e '${broken}' ] || exit 1\nprintf '%s\\n' "$1" >> '${sent}'`);
  const run = (site: number, ask: number) => {
    spawnSync("bash", ["deploy/watch.sh"], { env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, SITE: String(site), ASK: String(ask), GURU_BACKUP_ENV: "/dev/null", GURU_ALERT: join(bin, "alert"), GURU_WATCH_STATE: join(root, "state") } });
    return existsSync(sent) ? readFileSync(sent, "utf8").trim().split("\n") : [];
  };
  assert.equal(run(0, 0).length, 0);
  assert.equal(run(7, 0).length, 0, "one failure, such as a deploy, stays quiet");
  assert.equal(run(0, 0).length, 0, "and recovering from it does too");
  run(7, 0);
  assert.match(run(7, 0)[0], /^guru is down\. .* is not answering\.$/);
  assert.equal(run(7, 0).length, 1, "a long outage is reported once");
  assert.match(run(0, 0)[1], /^guru is back/);
  assert.equal(run(0, 0).length, 2);
  run(0, 1);
  writeFileSync(broken, "");
  assert.equal(run(0, 1).length, 2);
  rmSync(broken);
  assert.match(run(0, 1)[2], /Ask is not working, the model provider answered 402/, "an alert that failed to send is sent next time");
} finally { provider.close(); provider.closeAllConnections(); rmSync(root, { recursive: true, force: true }); }
console.log("outage watch tests ok");
