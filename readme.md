# AI Commit Message

![AI Commit Message icon](icon.png)

Adds a sparkle button to VS Code's Source Control title bar. It reads your Git
changes and asks **any OpenAI-compatible API** to write a Conventional Commit
message for them, then puts the result in the commit input box.

No CLI, no local model, no vendor SDK — one HTTPS request you fully control.

## Behavior

- Uses staged changes whenever at least one file is staged.
- Otherwise uses unstaged tracked changes plus untracked text files.
- Shows cancellable progress in Source Control.
- Writes the generated message into the selected repository's commit input.
- Logs the request (URL, model, params, raw response) to the
  `AI Commit Message` output channel, so you can debug settings without guessing.

Generated messages follow:

```text
<type>(<scope>): <subject>
```

Types are `feat`, `fix`, `docs`, `style`, `refactor`, `perf`, `test`, `chore`,
`build`, `ci`, `revert`. Subjects are one line, imperative, and at most 50
characters. The scope is optional; the model is asked for the most relevant
top-level directory or module.

## Settings

### `aiCommitMessage.apiUrl`

Full endpoint URL **including the API path**:

- `https://api.openai.com/v1/chat/completions`
- `https://api.openai.com/v1/responses`
- `https://api.deepseek.com/v1/chat/completions`
- `https://openrouter.ai/api/v1/chat/completions`
- `https://generativelanguage.googleapis.com/v1beta/openai/chat/completions`

If the path ends with `/responses`, the request uses the OpenAI Responses API
shape (`instructions` + `input`). Anything else is sent as a chat completions
request (`messages`).

### `aiCommitMessage.apiKey`

Sent as `Authorization: Bearer <key>`. Leave empty when you authenticate with a
custom header (see `extraHeaders`).

### `aiCommitMessage.model`

Model name placed in the request body. Default `gpt-4o-mini`. Anything in
`additionalParams` overrides it.

### `aiCommitMessage.additionalParams`

Extra JSON merged into the request body — this is where provider-specific knobs
go:

```jsonc
// turn reasoning off (OpenAI chat completions, gpt-5 family)
{ "reasoning_effort": "none" }

// low reasoning effort on the Responses API
{ "reasoning": { "effort": "low" } }

// DeepSeek / Qwen-style
{ "reasoning_effort": "low", "temperature": 0.2 }

// plain temperature
{ "temperature": 0.1, "max_tokens": 200 }
```

Values here win over everything the extension would send, including `model`,
`messages`, `input` and `instructions`, so a bad key can break the request — the
output channel shows the final body.

### `aiCommitMessage.extraHeaders`

Extra HTTP headers as JSON, for providers that don't take a bearer token:

```jsonc
{ "api-key": "..." }        // Azure OpenAI
{ "x-api-key": "..." }      // Anthropic-compatible gateways
```

### `aiCommitMessage.maxDiffChars`

Cap on how much diff text is sent (default `120000`). Long diffs are truncated.

## Usage

Open Source Control and click the sparkle icon in the view's title bar, or run
**AI Commit Message: Generate Commit Message with AI** from the command palette.

With multiple repositories open, the clicked repository is used when VS Code
provides it; otherwise the extension picks the repository containing the active
editor or asks you to choose.

## Development

```sh
npm test        # node:test suite, includes mock HTTP servers for both API shapes
npm run package # vsce package --no-dependencies
```
