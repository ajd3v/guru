import { existsSync, statSync } from "node:fs";

// The worker has no HTTP listener. It starts its heartbeat after opening the queue.
const heartbeat = "/run/guru/worker.ready";
if (existsSync(heartbeat)) {
  const age = Date.now() - statSync(heartbeat).mtimeMs;
  process.exit(age >= 0 && age < 90000 ? 0 : 1);
}
const response = await fetch(`http://127.0.0.1:${process.env.PORT || 8080}/`, {
  redirect: "manual",
  signal: AbortSignal.timeout(8000),
});
process.exit(response.status < 500 ? 0 : 1);
