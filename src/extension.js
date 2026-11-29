"use strict";

const vscode = require("vscode");
const { collectChanges } = require("./git-changes");
const {
  buildInstructions,
  buildInput,
  normalizeCommitMessage,
  parseJsonSetting
} = require("./commit-message");
const { requestCommitMessage, isResponsesEndpoint } = require("./api");

const SECTION = "aiCommitMessage";

async function getGitApi() {
  const extension = vscode.extensions.getExtension("vscode.git");
  if (!extension) {
    throw new Error("VS Code's built-in Git extension is unavailable.");
  }
  const exports = extension.isActive ? extension.exports : await extension.activate();
  return exports.getAPI(1);
}

function rootPath(repository) {
  return repository.rootUri?.fsPath || repository.rootUri?.path;
}

async function chooseRepository(api, sourceControl) {
  const clickedRoot = sourceControl?.rootUri?.fsPath;
  if (clickedRoot) {
    const exact = api.repositories.find(
      (repository) => rootPath(repository) === clickedRoot
    );
    if (exact) return exact;
  }

  if (api.repositories.length === 0) {
    throw new Error("Open a Git repository first.");
  }
  if (api.repositories.length === 1) {
    return api.repositories[0];
  }

  const activePath = vscode.window.activeTextEditor?.document.uri.fsPath;
  if (activePath) {
    const matches = api.repositories
      .filter((repository) => activePath.startsWith(rootPath(repository)))
      .sort((a, b) => rootPath(b).length - rootPath(a).length);
    if (matches[0]) return matches[0];
  }

  const picked = await vscode.window.showQuickPick(
    api.repositories.map((repository) => ({
      label: vscode.workspace.asRelativePath(repository.rootUri, false) || rootPath(repository),
      repository
    })),
    { placeHolder: "Choose the Git repository" }
  );
  return picked?.repository;
}

function readJsonSetting(configuration, key) {
  const value = configuration.get(key, {});
  if (typeof value === "string") {
    return parseJsonSetting(value, `"${SECTION}.${key}"`);
  }
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value;
  }
  throw new Error(`"${SECTION}.${key}" must be a JSON object.`);
}

function readSettings(scopeUri) {
  const configuration = vscode.workspace.getConfiguration(SECTION, scopeUri);
  const apiUrl = configuration.get("apiUrl", "").trim();
  const apiKey = configuration.get("apiKey", "").trim();
  const model = configuration.get("model", "").trim();
  const maxDiffChars = configuration.get("maxDiffChars", 120_000);

  if (!apiUrl) {
    throw new Error(
      `Set "${SECTION}.apiUrl" first, e.g. https://api.deepseek.com/v1/chat/completions or https://api.openai.com/v1/responses.`
    );
  }
  if (!/^https?:\/\//i.test(apiUrl)) {
    throw new Error(`"${SECTION}.apiUrl" must start with http:// or https://.`);
  }
  if (!model) {
    throw new Error(`Set "${SECTION}.model" first, e.g. deepseek-chat or gpt-5.`);
  }

  return {
    apiUrl,
    apiKey,
    model,
    maxDiffChars: Number(maxDiffChars) > 0 ? Number(maxDiffChars) : 120_000,
    additionalParams: readJsonSetting(configuration, "additionalParams"),
    extraHeaders: readJsonSetting(configuration, "extraHeaders")
  };
}

async function generate(sourceControl, outputChannel) {
  try {
    const api = await getGitApi();
    const repository = await chooseRepository(api, sourceControl);
    if (!repository) return;

    const root = rootPath(repository);
    const settings = readSettings(repository.rootUri);

    const changes = await collectChanges(root, settings.maxDiffChars);
    if (changes.files.length === 0) {
      vscode.window.showInformationMessage("There are no changes to describe.");
      return;
    }

    const instructions = buildInstructions(changes.kind, changes.files);
    const input = buildInput(changes.kind, changes.context);

    outputChannel.appendLine("");
    outputChannel.appendLine(`=== ${new Date().toISOString()} ===`);
    outputChannel.appendLine(`repository: ${root}`);
    outputChannel.appendLine(`changes: ${changes.kind} (${changes.files.length} files)`);
    outputChannel.appendLine(
      `endpoint: ${settings.apiUrl} [${isResponsesEndpoint(settings.apiUrl) ? "responses" : "chat/completions"}]`
    );
    outputChannel.appendLine(`model: ${settings.model}`);
    outputChannel.appendLine(
      `additionalParams: ${JSON.stringify(settings.additionalParams)}`
    );

    const text = await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.SourceControl,
        title: `Generating ${changes.kind} commit message…`,
        cancellable: true
      },
      (_progress, token) => {
        const controller = new AbortController();
        const subscription = token.onCancellationRequested(() => controller.abort());
        return requestCommitMessage({
          apiUrl: settings.apiUrl,
          apiKey: settings.apiKey,
          model: settings.model,
          additionalParams: settings.additionalParams,
          extraHeaders: settings.extraHeaders,
          instructions,
          input,
          signal: controller.signal,
          log: (line) => outputChannel.appendLine(line)
        }).finally(() => subscription.dispose());
      }
    );

    const message = normalizeCommitMessage(text);
    outputChannel.appendLine(`result: ${message}`);
    repository.inputBox.value = message;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    outputChannel.appendLine(`[error] ${message}`);
    outputChannel.show(true);
    vscode.window.showErrorMessage(message);
  }
}

function activate(context) {
  const outputChannel = vscode.window.createOutputChannel("AI Commit Message");
  context.subscriptions.push(
    outputChannel,
    vscode.commands.registerCommand("aiCommitMessage.generate", (sourceControl) =>
      generate(sourceControl, outputChannel)
    )
  );
}

function deactivate() {}

module.exports = { activate, deactivate };
