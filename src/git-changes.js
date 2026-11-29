"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");

const execFileAsync = promisify(execFile);
const DEFAULT_MAX_CONTEXT = 120_000;
const MAX_UNTRACKED_FILE_LENGTH = 20_000;

async function git(root, args) {
  const { stdout } = await execFileAsync("git", args, {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
    windowsHide: true
  });
  return stdout;
}

function splitNull(value) {
  return value.split("\0").filter(Boolean);
}

async function readUntrackedFiles(root, files) {
  const sections = [];

  for (const file of files) {
    try {
      const absolute = path.resolve(root, file);
      const relative = path.relative(root, absolute);
      if (relative.startsWith("..") || path.isAbsolute(relative)) {
        continue;
      }

      const buffer = await fs.readFile(absolute);
      if (buffer.includes(0)) {
        sections.push(`\n--- untracked binary file: ${file} ---\n`);
        continue;
      }

      const content = buffer
        .toString("utf8", 0, MAX_UNTRACKED_FILE_LENGTH)
        .replace(/\r\n/g, "\n");
      const suffix =
        buffer.length > MAX_UNTRACKED_FILE_LENGTH ? "\n[truncated]\n" : "\n";
      sections.push(`\n--- untracked file: ${file} ---\n${content}${suffix}`);
    } catch {
      sections.push(`\n--- unreadable untracked file: ${file} ---\n`);
    }
  }

  return sections.join("");
}

/**
 * Collects staged changes, or unstaged + untracked changes when nothing is staged.
 */
async function collectChanges(root, maxContext = DEFAULT_MAX_CONTEXT) {
  const limit = Number.isFinite(maxContext) && maxContext > 0 ? maxContext : DEFAULT_MAX_CONTEXT;

  const stagedFiles = splitNull(
    await git(root, ["diff", "--cached", "--name-only", "-z"])
  );

  if (stagedFiles.length > 0) {
    const diff = await git(root, [
      "diff",
      "--cached",
      "--no-ext-diff",
      "--unified=3",
      "--"
    ]);
    return {
      kind: "staged",
      files: stagedFiles,
      context: diff.slice(0, limit)
    };
  }

  const [trackedFilesOutput, untrackedFilesOutput, diff] = await Promise.all([
    git(root, ["diff", "--name-only", "-z"]),
    git(root, ["ls-files", "--others", "--exclude-standard", "-z"]),
    git(root, ["diff", "--no-ext-diff", "--unified=3", "--"])
  ]);

  const trackedFiles = splitNull(trackedFilesOutput);
  const untrackedFiles = splitNull(untrackedFilesOutput);
  const untrackedContext = await readUntrackedFiles(root, untrackedFiles);
  const files = [...trackedFiles, ...untrackedFiles];

  return {
    kind: "unstaged",
    files,
    context: `${diff}${untrackedContext}`.slice(0, limit)
  };
}

module.exports = { collectChanges };
