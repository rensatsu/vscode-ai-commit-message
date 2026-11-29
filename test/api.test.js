"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");

const {
  requestCommitMessage,
  buildBody,
  buildHeaders,
  extractText,
  isResponsesEndpoint
} = require("../src/api");
const {
  buildInstructions,
  buildInput,
  normalizeCommitMessage,
  parseJsonSetting
} = require("../src/commit-message");

function startServer(handler) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const chunks = [];
      req.on("data", (chunk) => chunks.push(chunk));
      req.on("end", () => {
        const raw = Buffer.concat(chunks).toString("utf8");
        let body = null;
        try {
          body = JSON.parse(raw);
        } catch {
          body = raw;
        }
        handler({ req, res, body, url: req.url });
      });
    });
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({ server, base: `http://127.0.0.1:${port}` });
    });
  });
}

async function withServer(handler, fn) {
  const { server, base } = await startServer(handler);
  try {
    return await fn(base);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test("isResponsesEndpoint detects the responses path", () => {
  assert.equal(isResponsesEndpoint("https://api.openai.com/v1/responses"), true);
  assert.equal(isResponsesEndpoint("https://api.openai.com/v1/responses/"), true);
  assert.equal(isResponsesEndpoint("https://api.openai.com/v1/chat/completions"), false);
  assert.equal(isResponsesEndpoint("https://api.deepseek.com/beta/completions"), false);
});

test("buildBody uses messages for chat and instructions/input for responses", () => {
  const chat = buildBody({
    mode: "chat",
    model: "m",
    instructions: "SYS",
    input: "USER",
    params: {}
  });
  assert.deepEqual(chat.messages, [
    { role: "system", content: "SYS" },
    { role: "user", content: "USER" }
  ]);

  const responses = buildBody({
    mode: "responses",
    model: "m",
    instructions: "SYS",
    input: "USER",
    params: {}
  });
  assert.equal(responses.instructions, "SYS");
  assert.equal(responses.input, "USER");
  assert.equal(responses.store, false);
});

test("additional params override generated defaults", () => {
  const body = buildBody({
    mode: "chat",
    model: "gpt-4o-mini",
    instructions: "SYS",
    input: "USER",
    params: { model: "deepseek-reasoner", temperature: 0.2, reasoning_effort: "low" }
  });
  assert.equal(body.model, "deepseek-reasoner");
  assert.equal(body.temperature, 0.2);
  assert.equal(body.reasoning_effort, "low");
});

test("headers default to bearer auth and can be overridden", () => {
  assert.equal(buildHeaders({ apiKey: "k", extraHeaders: {} }).Authorization, "Bearer k");
  const azure = buildHeaders({ apiKey: "k", extraHeaders: { "api-key": "z" } });
  assert.equal(azure["api-key"], "z");
  assert.equal(azure.Authorization, undefined);
});

test("extractText handles chat, responses and array content", () => {
  assert.equal(extractText({ choices: [{ message: { content: "a" } }] }), "a");
  assert.equal(extractText({ output_text: "b" }), "b");
  assert.equal(
    extractText({
      output: [
        { type: "reasoning", summary: [] },
        { type: "message", content: [{ type: "output_text", text: "c" }] }
      ]
    }),
    "c"
  );
  assert.equal(extractText({ choices: [{ message: { content: [{ text: "d" }] } }] }), "d");
  assert.equal(extractText({}), "");
});

test("chat completions round trip", async () => {
  let seen = null;
  await withServer(
    ({ res, body, req }) => {
      seen = { body, auth: req.headers.authorization };
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({ choices: [{ message: { content: "feat(api): add retries" } }] })
      );
    },
    async (base) => {
      const text = await requestCommitMessage({
        apiUrl: `${base}/v1/chat/completions`,
        apiKey: "secret",
        model: "deepseek-chat",
        additionalParams: { temperature: 0.1, stream: false },
        extraHeaders: {},
        instructions: "SYS",
        input: "DIFF"
      });
      assert.equal(text, "feat(api): add retries");
      assert.equal(seen.auth, "Bearer secret");
      assert.equal(seen.body.model, "deepseek-chat");
      assert.equal(seen.body.temperature, 0.1);
      assert.equal(seen.body.messages[0].content, "SYS");
      assert.equal(seen.body.messages[1].content, "DIFF");
    }
  );
});

test("responses endpoint round trip", async () => {
  let seen = null;
  await withServer(
    ({ res, body }) => {
      seen = body;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          id: "resp_1",
          output: [
            { type: "reasoning", summary: [] },
            {
              type: "message",
              content: [{ type: "output_text", text: "fix(git): guard null input" }]
            }
          ]
        })
      );
    },
    async (base) => {
      const text = await requestCommitMessage({
        apiUrl: `${base}/v1/responses`,
        apiKey: "k",
        model: "gpt-5",
        additionalParams: { reasoning: { effort: "low" } },
        extraHeaders: {},
        instructions: "SYS",
        input: "DIFF"
      });
      assert.equal(text, "fix(git): guard null input");
      assert.equal(seen.input, "DIFF");
      assert.equal(seen.instructions, "SYS");
      assert.deepEqual(seen.reasoning, { effort: "low" });
    }
  );
});

test("http errors surface the provider message", async () => {
  await withServer(
    ({ res }) => {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "Incorrect API key provided" } }));
    },
    async (base) => {
      await assert.rejects(
        requestCommitMessage({
          apiUrl: `${base}/v1/chat/completions`,
          apiKey: "bad",
          model: "m",
          additionalParams: {},
          extraHeaders: {},
          instructions: "SYS",
          input: "DIFF"
        }),
        /401.*Incorrect API key provided/s
      );
    }
  );
});

test("streaming responses are assembled", async () => {
  await withServer(
    ({ res }) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write('data: {"choices":[{"delta":{"content":"refactor(ui): "}}]}\n\n');
      res.write('data: {"choices":[{"delta":{"content":"drop dead code"}}]}\n\n');
      res.end("data: [DONE]\n\n");
    },
    async (base) => {
      const text = await requestCommitMessage({
        apiUrl: `${base}/v1/chat/completions`,
        apiKey: "k",
        model: "m",
        additionalParams: { stream: true },
        extraHeaders: {},
        instructions: "SYS",
        input: "DIFF"
      });
      assert.equal(text, "refactor(ui): drop dead code");
    }
  );
});

test("buildInstructions mentions the scope candidates", () => {
  const text = buildInstructions("staged", ["src/a.js", "src/b.js", "docs/x.md"]);
  assert.match(text, /src, docs/);
  assert.match(text, /Return only the commit message/);
  assert.match(buildInput("staged", "diff --git a b"), /diff --git/);
});

test("normalizeCommitMessage cleans up messy model output", () => {
  assert.equal(
    normalizeCommitMessage("```text\nfeat(api): Add retry logic.\n```"),
    "feat(api): add retry logic"
  );
  assert.equal(normalizeCommitMessage('"fix(git): guard null input"'), "fix(git): guard null input");
  assert.equal(normalizeCommitMessage("chore: bump deps"), "chore: bump deps");
  assert.equal(normalizeCommitMessage("Here you go:\n\ndocs(readme): explain api key"), "docs(readme): explain api key");
  assert.throws(() => normalizeCommitMessage("I made some changes"), /Conventional Commit/);
  assert.throws(() => normalizeCommitMessage("wibble(api): thing"), /unsupported commit type/);
});

test("subjects longer than 50 chars are trimmed on a word boundary", () => {
  const message = normalizeCommitMessage(
    "feat(backend): add a very long subject that definitely exceeds the fifty character limit"
  );
  const subject = message.split(": ").slice(1).join(": ");
  assert.ok(subject.length <= 50, subject);
  assert.ok(!subject.endsWith(" "));
});

test("parseJsonSetting validates json", () => {
  assert.deepEqual(parseJsonSetting("{\"a\":1}", "x"), { a: 1 });
  assert.deepEqual(parseJsonSetting("", "x"), {});
  assert.throws(() => parseJsonSetting("[1,2]", "x"), /must be a JSON object/);
  assert.throws(() => parseJsonSetting("{oops", "x"), /not valid JSON/);
});
