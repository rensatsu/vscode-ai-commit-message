# Changelog

## 0.2.0

- Add extension icon (`icon.png`, rendered from `icon.svg`).

## 0.1.0

- Initial release, derived from `codex-commit-message`.
- Generates commit messages through any OpenAI-compatible API instead of a local CLI.
- Supports both `/v1/chat/completions` and `/v1/responses` endpoints (auto-detected from the URL).
- Settings: `apiUrl`, `apiKey`, `model`, `additionalParams`, `extraHeaders`, `maxDiffChars`.
