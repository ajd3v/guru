// The OpenAI-compatible path: provider selection, the Anthropic -> OpenAI body
// translation, and one real round trip against a stub. No key, no tokens.
// Run: node test/openai.test.ts
import { createServer } from "node:http";
import assert from "node:assert";
import { _resetLlmConfig, complete, generationModel, expandQuery, pickContent, rerank, resolveProvider, toOpenAiBody } from "../src/llm.ts";

// --- provider selection --------------------------------------------------

assert.equal(resolveProvider({} as NodeJS.ProcessEnv), "anthropic", "defaults to anthropic");
assert.equal(
  resolveProvider({ DEEPINFRA_BASE_URL: "https://api.deepinfra.com/v1/openai" } as NodeJS.ProcessEnv),
  "openai",
  "a base URL is the only reason to set one, so infer the protocol from it",
);
assert.equal(
  resolveProvider({ OPENAI_BASE_URL: "http://localhost:1234/v1" } as NodeJS.ProcessEnv),
  "openai",
);
assert.equal(
  resolveProvider({ GURU_PROVIDER: "anthropic", OPENAI_BASE_URL: "x" } as NodeJS.ProcessEnv),
  "anthropic",
  "explicit GURU_PROVIDER beats inference",
);

// --- body translation ----------------------------------------------------

// A plain string system prompt becomes a system message.
{
  const body = toOpenAiBody({
    model: "m",
    max_tokens: 10,
    system: "be helpful",
    messages: [{ role: "user", content: "hi" }],
  });
  assert.deepEqual(body.messages, [
    { role: "system", content: "be helpful" },
    { role: "user", content: "hi" },
  ]);
  assert.equal(body.max_tokens, 10);
}

// System BLOCKS (what contextualize() sends, carrying cache_control) flatten to
// one string, and cache_control is dropped rather than leaking into the body.
{
  const body = toOpenAiBody({
    model: "m",
    max_tokens: 150,
    system: [
      { type: "text", text: "<book>…</book>", cache_control: { type: "ephemeral" } },
      { type: "text", text: "second block" },
    ],
    messages: [{ role: "user", content: "chunk" }],
  } as any);
  assert.equal(body.messages[0].role, "system");
  assert.equal(body.messages[0].content, "<book>…</book>\n\nsecond block");
  assert(!JSON.stringify(body).includes("cache_control"), "cache_control must not reach OpenAI");
}

// No system at all: no system message, not an empty one (some endpoints 400 on it).
{
  const body = toOpenAiBody({ model: "m", max_tokens: 5, messages: [{ role: "user", content: "q" }] });
  assert.equal(body.messages.length, 1);
  assert.equal(body.messages[0].role, "user");
}

// The ask() retry loop sends assistant turns back; roles must survive.
{
  const body = toOpenAiBody({
    model: "m",
    max_tokens: 5,
    messages: [
      { role: "user", content: "q" },
      { role: "assistant", content: "a" },
      { role: "user", content: "fix it" },
    ],
  });
  assert.deepEqual(body.messages.map((m) => m.role), ["user", "assistant", "user"]);
}

// --- one real round trip -------------------------------------------------

const seen: any[] = [];
const server = createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    seen.push({ url: req.url, auth: req.headers.authorization, body: JSON.parse(raw) });
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ choices: [{ message: { content: "pong" } }] }));
  });
});
await new Promise<void>((r) => server.listen(0, r));
const port = (server.address() as { port: number }).port;

process.env.GURU_PROVIDER = "openai";
process.env.OPENAI_BASE_URL = `http://127.0.0.1:${port}/v1/`; // trailing slash on purpose
process.env.OPENAI_API_KEY = "test-key";

// No cache-busting import needed: config() reads env on first use, so clearing
// the cache is enough for the env set above to take effect.
_resetLlmConfig();
const out = await expandQuery("what is the way?");

assert(out.includes("pong"), "the model's text comes back to the caller");
assert.equal(seen.length, 1);
assert.equal(seen[0].url, "/v1/chat/completions", "trailing slash must not double up");
assert.equal(seen[0].auth, "Bearer test-key");
assert.equal(seen[0].body.messages.at(-1).role, "user");

process.env.GURU_GEN_MODEL = "evaluation-stub";
assert.equal(await complete({ model: generationModel(), max_tokens: 20, messages: [{ role: "user", content: "Write an evaluation case" }] }), "pong");
assert.equal(seen.at(-1).body.model, "evaluation-stub");
delete process.env.GURU_GEN_MODEL;

// Some models reason by default and spend the whole token limit on it. The setting is sent only
// when it is set, because endpoints that do not know the field may refuse it.
assert(!("reasoning_effort" in seen.at(-1).body), "nothing extra is sent by default");
process.env.GURU_REASONING_EFFORT = "none";
await expandQuery("what is the way?");
assert.equal(seen.at(-1).body.reasoning_effort, "none");
process.env.GURU_REASONING_EFFORT = "";
await expandQuery("what is the way?");
assert(!("reasoning_effort" in seen.at(-1).body), "empty means unset");
delete process.env.GURU_REASONING_EFFORT;

// An empty model override must fall back to the default, not be sent as the model id. Every
// layer of the deployment writes "" for "unset": compose interpolates `${VAR:-}` whether or
// not VAR exists, and clearing a field in a control panel stores an empty string rather than
// deleting the row. This shipped once and took answering down with `The model `` does not exist`.
process.env.GURU_ANSWER_MODEL = "";
process.env.GURU_PIPELINE_MODEL = "";
_resetLlmConfig();
seen.length = 0;
await expandQuery("what is the way?");
assert.equal(seen.at(-1).body.model, "deepseek-ai/DeepSeek-V4.1-Flash", "empty override falls back");
delete process.env.GURU_ANSWER_MODEL;
delete process.env.GURU_PIPELINE_MODEL;
_resetLlmConfig();

// A follow-up such as "does he agree?" means nothing alone, so ranking has to see what came
// before it. Without that, real follow-ups were judged irrelevant and refused.
{
  const hits = Array.from({ length: 25 }, (_, id) => ({ id, chunk_id: id, text: `Passage ${id}.`, page_start: 1, page_end: 1, title: "T", author: "A", paginated: 1, score: 1 }));
  seen.length = 0;
  await rerank("Does he agree?", hits, 5, [{ q: "What does Emerson say?", a: "Trust yourself." }]);
  assert(seen.length >= 2 && seen.every((s) => /Reader: What does Emerson say\?\nAnswer: Trust yourself\./.test(s.body.messages[0].content)), "every ranking call sees the conversation");
  seen.length = 0;
  await rerank("What is the soul?", hits.slice(0, 2));
  assert(seen[0].body.messages[0].content.startsWith("Question: What is the soul?"), "a first question is ranked exactly as before");
}

// A gateway that appends an SSE terminator to a NON-streaming reply. 9router does this, and
// res.json() threw on it, turning a perfectly good answer into "Something failed upstream".
const shaped = (c: string) => JSON.stringify({ choices: [{ message: { content: c } }] });
assert.equal(pickContent(shaped("clean")), "clean");
assert.equal(pickContent(shaped("trailing") + "data: [DONE]"), "trailing");
assert.equal(pickContent(shaped("spaced") + "\n\ndata: [DONE]\n"), "spaced");
// A body that is broken for any other reason must still fail loudly rather than answer "".
assert.throws(() => pickContent("<html>502 Bad Gateway</html>"), SyntaxError);

server.close();
console.error("openai-compatible tests ok");
