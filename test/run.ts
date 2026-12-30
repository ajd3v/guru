import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const directory = mkdtempSync(join(tmpdir(), "guru-tests-"));
const env = { ...process.env, GURU_NO_DOTENV: "1", NODE_ENV: "test", GURU_PROFILE: join(process.cwd(), "guru.config.json"), GURU_USER_DIR: join(directory, "users"), GURU_JOBS_DB: join(directory, "jobs.db"), GURU_LOG_DB: join(directory, "log.db") };
for (const key of Object.keys(env)) {
  if (/API_KEY|BASE_URL|CLERK_|GURU_(SINGLE_USER|BASIC_AUTH|GUEST|DEMO|PIPELINE_MODEL|ANSWER_MODEL|VECTOR_WEIGHT|CANDIDATES|SNIPPET)/.test(key)) delete env[key];
}
try {
  const signIn = spawnSync(process.execPath, ["test/sign-in.test.ts"], { env, stdio: "inherit" });
  if (signIn.status !== 0) process.exitCode = 1;
  const body = spawnSync(process.execPath, ["test/upload-body.test.ts"], { env, stdio: "inherit" });
  if (body.status !== 0) process.exitCode = 1;
  const request = spawnSync(process.execPath, ["test/request.test.ts"], { env, stdio: "inherit" });
  if (request.status !== 0) process.exitCode = 1;
  const upload = spawnSync(process.execPath, ["test/upload.test.ts"], { env, stdio: "inherit" });
  if (upload.status !== 0) process.exitCode = 1;
  const auth = spawnSync(process.execPath, ["test/auth.test.ts"], { env, stdio: "inherit" });
  if (auth.status !== 0) process.exitCode = 1;
  const jobs = spawnSync(process.execPath, ["test/jobs.test.ts"], { env, stdio: "inherit" });
  if (jobs.status !== 0) process.exitCode = 1;
  const container = spawnSync(process.execPath, ["test/container.test.ts"], { env, stdio: "inherit" });
  if (container.status !== 0) process.exitCode = 1;
  const render = spawnSync(process.execPath, ["test/render.test.ts"], { env, stdio: "inherit" });
  if (render.status !== 0) process.exitCode = 1;
  for (const args of [["src/cli.ts", "selfcheck"], ["src/server.ts", "--selfcheck"], ["test/llm.test.ts"], ["test/openai.test.ts"], ["test/allowance.test.ts"], ["test/quota.test.ts"], ["test/ask-failure.test.ts"], ["test/profile.test.ts"], ["test/source.test.ts"], ["test/search.test.ts"], ["test/backup.test.ts"], ["test/watch.test.ts"], ["test/source-files.test.ts"], ["test/reconcile.test.ts"]]) {
    const result = spawnSync(process.execPath, args, { env, stdio: "inherit" });
    if (result.status !== 0) process.exitCode = 1;
    if (process.exitCode) break;
  }
  if (!process.exitCode) {
    const result = spawnSync(".venv/bin/python", ["ingest/ingest.py", "--selfcheck"], { env, stdio: "inherit" });
    if (result.status !== 0) process.exitCode = 1;
  }
} finally { rmSync(directory, { recursive: true, force: true }); }
