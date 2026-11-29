"use strict";

// End-to-end wiring test: stubs the `vscode` module and VS Code's Git API,
// runs the real command handler against a real git repo and a real HTTP server.

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");
const { execFileSync } = require("node:child_process");

function makeRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aicm-e2e-"));
  const run = (args) => execFileSync("git", args, { cwd: dir, stdio: "ignore" });
  run(["init", "-q", "."]);
  run(["config", "user.email", "t@example.com"]);
  run(["config", "user.name", "Test"]);
  fs.mkdirSync(path.join(dir, "src"));
  fs.writeFileSync(path.join(dir, "src", "app.js"), "export const a = 1;\n");
  run(["add", "-A"]);
  run(["commit", "-qm", "init"]);
  fs.writeFileSync(path.join(dir, "src", "app.js"), "export const a = 1;\nexport const b = 2;\n");
  run(["add", "-A"]);
  return dir;
}

function startServer(reply) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      let raw = "";
      req.on("data", (chunk) => (raw += chunk));
      req.on("end", () => {
        reply({ body: JSON.parse(raw), res });
      });
    });
    server.listen(0, "127.0.0.1", () =>
      resolve({ server, base: `http://127.0.0.1:${server.address().port}` })
    );
  });
}

function installVscodeStub({ repoPath, settings, state }) {
  const commandHandlers = new Map();

  const stub = {
    ProgressLocation: { SourceControl: 1, Notification: 15 },
    extensions: {
      getExtension(id) {
        assert.equal(id, "vscode.git");
        return {
          isActive: true,
          exports: {
            getAPI: () => ({
              repositories: [
                {
                  rootUri: { fsPath: repoPath },
                  inputBox: {
                    get value() {
                      return state.commitMessage;
                    },
                    set value(next) {
                      state.commitMessage = next;
                    }
                  }
                }
              ]
            })
          }
        };
      }
    },
    workspace: {
      getConfiguration: () => ({
        get: (key, fallback) => (key in settings ? settings[key] : fallback)
      }),
      asRelativePath: () => "repo"
    },
    window: {
      activeTextEditor: undefined,
      createOutputChannel: () => ({
        appendLine: (line) => state.log.push(line),
        append: (line) => state.log.push(line),
        show: () => {},
        dispose: () => {}
      }),
      showErrorMessage: (message) => state.errors.push(message),
      showInformationMessage: (message) => state.info.push(message),
      showQuickPick: async () => undefined,
      withProgress: async (_options, task) =>
        task({ report: () => {} }, { isCancellationRequested: false, onCancellationRequested: () => ({ dispose() {} }) })
    },
    commands: {
      registerCommand: (id, handler) => {
        commandHandlers.set(id, handler);
        return { dispose() {} };
      }
    }
  };

  const originalLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === "vscode") return stub;
    return originalLoad.call(this, request, parent, isMain);
  };

  return {
    stub,
    run: async (commandId) => {
      const handler = commandHandlers.get(commandId);
      assert.ok(handler, `command ${commandId} was registered`);
      await handler({ rootUri: { fsPath: repoPath } });
    },
    restore: () => {
      Module._load = originalLoad;
    }
  };
}

function freshExtension() {
  const resolved = require.resolve("../src/extension.js");
  delete require.cache[resolved];
  return require("../src/extension.js");
}

test("command writes the generated message into the commit input", async () => {
  const repoPath = makeRepo();
  const state = { commitMessage: "", log: [], errors: [], info: [] };
  let received = null;

  const { server, base } = await startServer(({ body, res }) => {
    received = body;
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        choices: [{ message: { content: "feat(src): Add exported constant b" } }]
      })
    );
  });

  const settings = {
    apiUrl: `${base}/v1/chat/completions`,
    apiKey: "test-key",
    model: "deepseek-chat",
    additionalParams: '{"temperature":0.1,"reasoning_effort":"low"}',
    extraHeaders: {},
    maxDiffChars: 50000
  };

  const harness = installVscodeStub({ repoPath, settings, state });
  try {
    const extension = freshExtension();
    const registered = [];
    extension.activate({ subscriptions: registered });
    assert.equal(registered.length, 2, "output channel + command registered");

    await harness.run("aiCommitMessage.generate");
  } finally {
    harness.restore();
    await new Promise((resolve) => server.close(resolve));
  }

  assert.deepEqual(state.errors, [], `unexpected errors: ${state.errors.join(" | ")}`);
  assert.equal(state.commitMessage, "feat(src): add exported constant b");
  assert.equal(received.model, "deepseek-chat");
  assert.equal(received.temperature, 0.1);
  assert.equal(received.reasoning_effort, "low");
  assert.match(received.messages[1].content, /export const b = 2/);
  assert.ok(state.log.some((line) => line.includes("POST " + settings.apiUrl)));
});

test("missing apiUrl yields a helpful error instead of a crash", async () => {
  const repoPath = makeRepo();
  const state = { commitMessage: "untouched", log: [], errors: [], info: [] };
  const harness = installVscodeStub({
    repoPath,
    settings: { apiUrl: "", apiKey: "", model: "m", additionalParams: "{}", extraHeaders: {} },
    state
  });

  try {
    const extension = freshExtension();
    extension.activate({ subscriptions: [] });
    await harness.run("aiCommitMessage.generate");
  } finally {
    harness.restore();
  }

  assert.equal(state.commitMessage, "untouched");
  assert.equal(state.errors.length, 1);
  assert.match(state.errors[0], /aiCommitMessage\.apiUrl/);
});
