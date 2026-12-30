import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const dockerfile = readFileSync("Dockerfile", "utf8");
assert.match(dockerfile, /chown -R node:node \/app\/data \/app\/\.cache/);
// Check the setup commands in the final stage before the switch to node.
function hasRuntimeDirectory(source: string): boolean {
  const lines = source.replace(/^\s*#.*$/gm, "").replace(/\\\r?\n/g, " ").split(/\r?\n/);
  const stage = lines.slice(lines.findLastIndex(line => /^\s*FROM\s/i.test(line)) + 1);
  const user = stage.findIndex(line => /^\s*USER\s+node\s*$/i.test(line));
  return user >= 0 && stage.slice(0, user).some(line => {
    const run = /^\s*RUN\s+(.+)$/i.exec(line);
    if (!run) return false;
    const commands = run[1].split(/\s+#/, 1)[0].split("&&");
    return commands.some(command =>
      /^install -d -m 0700 -o node -g node (["']?)\/run\/guru\/?\1$/.test(command.trim().replace(/\s+/g, " ")));
  });
}

assert.ok(hasRuntimeDirectory(dockerfile), "create /run/guru for node with mode 0700");
assert.ok(!hasRuntimeDirectory("RUN echo 'install -d -m 0700 -o node -g node /run/guru'\nUSER node"));
assert.ok(hasRuntimeDirectory("RUN install -d -m 0700 -o node -g node '/run/guru'\nUSER node"));
assert.match(dockerfile, /USER node\s+HEALTHCHECK[^]*?deploy\/healthcheck\.mjs/);
assert.match(readFileSync("deploy/backup-verify.sh", "utf8"), /--user "\$\(id -u\):\$\(id -g\)" --entrypoint node/);
assert.match(readFileSync("docker-compose.yml", "utf8"), /GURU_TRUST_PROXY=\$\{GURU_TRUST_PROXY:-1\}/);
assert.match(readFileSync("docker-compose.yml", "utf8"), /^      start_interval: 1s$/m, "a deploy waits on the first probe, so it comes early");
console.log("container permissions ok");
