"use strict";

const TYPES = new Set([
  "feat",
  "fix",
  "docs",
  "style",
  "refactor",
  "perf",
  "test",
  "chore",
  "build",
  "ci",
  "revert"
]);

function topLevelScopes(files) {
  return [
    ...new Set(
      files
        .map((file) => String(file).replaceAll("\\", "/").split("/")[0])
        .filter(Boolean)
        .map((scope) => scope.replace(/[^a-zA-Z0-9._-]/g, "").toLowerCase())
        .filter(Boolean)
    )
  ];
}

function buildInstructions(kind, files) {
  const scopes = topLevelScopes(files);

  return [
    `You write one commit message for the ${kind} Git changes supplied by the user.`,
    "",
    "Return only the commit message. No Markdown, no code fences, no quotes,",
    "no explanation, no body, no bullet points.",
    "",
    "Format: <type>(<scope>): <subject>",
    "- <type> is one of: feat, fix, docs, style, refactor, perf, test, chore, build, ci, revert.",
    "- <scope> is the most relevant top-level directory or module, lowercase, no spaces.",
    "- <subject> is one line, at most 50 characters, imperative mood, lowercase",
    "  except for proper nouns, and without a trailing period.",
    "- Describe what changed and why it matters, not which files were touched.",
    `- Top-level scopes present in this change: ${scopes.join(", ") || "unknown"}.`,
    "",
    "Examples:",
    "feat(api): add retry for flaky uploads",
    "fix(git): guard null commit input",
    "docs(readme): document api key setting"
  ].join("\n");
}

function buildInput(kind, context) {
  return [
    `Git changes (${kind}):`,
    "",
    String(context || "").trim() || "(no diff text available)"
  ].join("\n");
}

function firstNonEmptyLine(text) {
  return String(text || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean) || "";
}

function normalizeCommitMessage(output) {
  const cleaned = String(output || "")
    .replace(/```[a-zA-Z0-9_-]*/g, "")
    .replace(/^[>*\-\s]+/gm, "")
    .replace(/^\s*commit message\s*:\s*/i, "")
    .trim();

  const lines = cleaned
    .split(/\r?\n/)
    .map((line) => line.trim().replace(/^["'`]+|["'`]+$/g, ""))
    .filter(Boolean);

  const pattern = /^([a-zA-Z]+)(?:\(([^)]*)\))?\s*:\s*(.+)$/;
  const candidate = lines.find((line) => pattern.test(line)) || "";
  const match = candidate.match(pattern);

  if (!match) {
    const preview = firstNonEmptyLine(cleaned).slice(0, 120);
    throw new Error(
      preview
        ? `The model did not return a Conventional Commit message: "${preview}"`
        : "The model did not return a Conventional Commit message."
    );
  }

  const type = match[1].toLowerCase();
  if (!TYPES.has(type)) {
    throw new Error(
      `The model returned an unsupported commit type "${match[1]}". Allowed: ${[
        ...TYPES
      ].join(", ")}.`
    );
  }

  const scope = (match[2] || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "-")
    .replace(/[^a-z0-9._/-]/g, "");

  let subject = match[3].trim().replace(/[.!;:,]+$/g, "").trim();

  if (subject.length > 50) {
    subject = subject.slice(0, 50).replace(/\s+\S*$/, "").trimEnd();
  }
  if (!subject) {
    throw new Error("The model returned an empty subject.");
  }

  const firstWord = subject.split(/\s/, 1)[0];
  if (!/[A-Z]/.test(firstWord.slice(1))) {
    subject = subject[0].toLowerCase() + subject.slice(1);
  }

  return scope ? `${type}(${scope}): ${subject}` : `${type}: ${subject}`;
}

function parseJsonSetting(value, label) {
  const text = String(value ?? "").trim();
  if (!text) return {};
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(`${label} is not valid JSON: ${error.message}`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`${label} must be a JSON object.`);
  }
  return parsed;
}

module.exports = {
  buildInstructions,
  buildInput,
  normalizeCommitMessage,
  parseJsonSetting,
  topLevelScopes
};
