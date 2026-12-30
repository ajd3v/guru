// Can the model provider answer? Costs nothing: it reads the account and the model list, and
// never asks a model anything. Run inside the serving container, which holds the key.
import { modelConfiguration } from "./src/llm.ts";

const { provider, pipeline, answer } = modelConfiguration();
if (provider !== "openai") process.exit(0);
const base = (process.env.OPENAI_BASE_URL || process.env.DEEPINFRA_BASE_URL).replace(/\/$/, "");
const key = process.env.OPENAI_API_KEY || process.env.DEEPINFRA_API_KEY;
const get = async (url) => {
  const response = await fetch(url, { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new Error(`the model provider answered ${response.status}`);
  return response.json();
};
try {
  const ids = (await get(`${base}/models`)).data.map((model) => model.id);
  const missing = [...new Set([pipeline, answer])].filter((id) => !ids.includes(id));
  if (missing.length) throw new Error(`the model provider no longer lists ${missing.join(" or ")}`);
  // DeepInfra lists its models to anybody, so only the account shows a bad key or an unpaid bill.
  const account = process.env.GURU_ACCOUNT_URL ?? (new URL(base).hostname === "api.deepinfra.com" ? "https://api.deepinfra.com/payment/checklist" : "");
  if (account && (await get(account)).suspended) throw new Error("the model provider has suspended the account, usually an empty balance");
} catch (error) {
  console.log(error.name === "TimeoutError" || error.message === "fetch failed" ? "the model provider could not be reached" : error.message);
  process.exit(1);
}
