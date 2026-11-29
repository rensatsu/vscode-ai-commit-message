"use strict";

// Pure Node module (no `vscode` dependency) so it can be unit tested.

const DEFAULT_TIMEOUT_MS = 180_000;

function isResponsesEndpoint(url) {
  try {
    const path = new URL(url).pathname.replace(/\/+$/, "").toLowerCase();
    return path.endsWith("/responses");
  } catch {
    return /\/responses\/?$/i.test(String(url || ""));
  }
}

function stripCodeFences(text) {
  return String(text || "")
    .replace(/```[a-zA-Z0-9_-]*\r?\n?/g, "")
    .replace(/```/g, "");
}

function mergeParams(params) {
  if (!params || typeof params !== "object" || Array.isArray(params)) {
    return {};
  }
  const clean = {};
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) clean[key] = value;
  }
  return clean;
}

function buildBody({ mode, model, instructions, input, params }) {
  const body =
    mode === "responses"
      ? { model, instructions, input, store: false }
      : {
          model,
          messages: [
            { role: "system", content: instructions },
            { role: "user", content: input }
          ]
        };

  // Additional params win, so callers can override model, reasoning, etc.
  return { ...body, ...mergeParams(params) };
}

function buildHeaders({ apiKey, extraHeaders }) {
  const headers = { "Content-Type": "application/json" };
  for (const [key, value] of Object.entries(mergeParams(extraHeaders))) {
    headers[key] = String(value);
  }
  const hasAuth = Object.keys(headers).some(
    (key) => key.toLowerCase() === "authorization" || key.toLowerCase() === "api-key"
  );
  if (apiKey && !hasAuth) {
    headers.Authorization = `Bearer ${apiKey}`;
  }
  return headers;
}

function contentToText(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === "string") return part;
        if (!part || typeof part !== "object") return "";
        if (typeof part.text === "string") return part.text;
        if (typeof part.content === "string") return part.content;
        return "";
      })
      .join("");
  }
  if (content && typeof content === "object" && typeof content.text === "string") {
    return content.text;
  }
  return "";
}

function extractText(data) {
  if (!data || typeof data !== "object") return "";

  if (typeof data.output_text === "string" && data.output_text.trim()) {
    return data.output_text;
  }

  if (Array.isArray(data.output)) {
    const parts = [];
    for (const item of data.output) {
      if (!item || typeof item !== "object") continue;
      if (item.type && item.type !== "message") continue;
      if (item.content) parts.push(contentToText(item.content));
    }
    const joined = parts.join("");
    if (joined.trim()) return joined;
  }

  if (Array.isArray(data.choices) && data.choices.length > 0) {
    const choice = data.choices[0] || {};
    const fromMessage = contentToText(choice.message && choice.message.content);
    if (fromMessage.trim()) return fromMessage;
    const fromDelta = contentToText(choice.delta && choice.delta.content);
    if (fromDelta.trim()) return fromDelta;
    if (typeof choice.text === "string" && choice.text.trim()) return choice.text;
  }

  if (typeof data.response === "string" && data.response.trim()) return data.response;

  return "";
}

function describeHttpError(status, statusText, bodyText) {
  let detail = "";
  const raw = String(bodyText || "").trim();
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      detail =
        parsed?.error?.message ||
        parsed?.error?.detail ||
        parsed?.message ||
        parsed?.detail ||
        parsed?.error ||
        "";
      if (typeof detail !== "string") detail = JSON.stringify(detail);
    } catch {
      detail = raw;
    }
  }
  detail = String(detail || "").replace(/\s+/g, " ").trim().slice(0, 500);
  const head = `API request failed (${status}${statusText ? ` ${statusText}` : ""})`;
  return detail ? new Error(`${head}: ${detail}`) : new Error(head);
}

async function readEventStream(response, mode, log) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let text = "";

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    let newline;
    while ((newline = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, newline).replace(/\r$/, "");
      buffer = buffer.slice(newline + 1);
      if (!line.startsWith("data:")) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === "[DONE]") continue;
      let event;
      try {
        event = JSON.parse(payload);
      } catch {
        continue;
      }
      if (event?.type === "error" || event?.error) {
        throw new Error(
          String(event?.error?.message || event?.message || "Streaming error")
        );
      }
      if (mode === "responses") {
        if (typeof event?.delta === "string" && String(event.type || "").includes("output_text.delta")) {
          text += event.delta;
        } else if (event?.type === "response.completed") {
          const full = extractText(event.response);
          if (full.trim()) text = full;
        }
      } else {
        const choice = Array.isArray(event?.choices) ? event.choices[0] : null;
        if (choice) {
          const part = contentToText(choice.delta && choice.delta.content);
          if (part) text += part;
        }
      }
    }
    if (log) log(`[stream] ${Buffer.byteLength(text, "utf8")} bytes of text received`);
  }

  return text;
}

/**
 * Performs one OpenAI-compatible request and returns the raw model output text.
 */
async function requestCommitMessage(options) {
  const {
    apiUrl,
    apiKey,
    model,
    additionalParams,
    extraHeaders,
    instructions,
    input,
    signal,
    log = () => {},
    timeoutMs = DEFAULT_TIMEOUT_MS,
    fetchImpl = globalThis.fetch
  } = options;

  if (typeof fetchImpl !== "function") {
    throw new Error("This VS Code build has no global fetch(); update VS Code.");
  }

  const mode = isResponsesEndpoint(apiUrl) ? "responses" : "chat";
  const body = buildBody({ mode, model, instructions, input, params: additionalParams });
  const headers = buildHeaders({ apiKey, extraHeaders });

  const timeoutSignals =
    typeof AbortSignal.timeout === "function" ? [AbortSignal.timeout(timeoutMs)] : [];
  const combined = signal && typeof AbortSignal.any === "function"
    ? AbortSignal.any([signal, ...timeoutSignals])
    : signal || timeoutSignals[0];

  log(`POST ${apiUrl}`);
  log(`mode: ${mode === "responses" ? "responses" : "chat/completions"}`);
  log(`headers: ${JSON.stringify(Object.keys(headers))}`);
  log(`body: ${JSON.stringify(body).slice(0, 4000)}`);

  let response;
  try {
    response = await fetchImpl(apiUrl, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: combined
    });
  } catch (error) {
    if (error?.name === "AbortError") {
      throw new Error("Commit message generation was cancelled or timed out.");
    }
    throw new Error(
      `Could not reach ${apiUrl}: ${error?.cause?.message || error?.message || error}`
    );
  }

  if (!response.ok) {
    const text = await response.text().catch(() => "");
    log(`[error] ${response.status} ${response.statusText} ${text.slice(0, 2000)}`);
    throw describeHttpError(response.status, response.statusText, text);
  }

  const contentType = String(response.headers?.get?.("content-type") || "");
  let text;

  if (contentType.includes("text/event-stream") || (contentType === "" && body.stream === true)) {
    text = await readEventStream(response, mode, log);
  } else {
    const raw = await response.text();
    log(`[raw] ${raw.slice(0, 4000)}`);
    let data;
    try {
      data = JSON.parse(raw);
    } catch {
      throw new Error(`API returned a non-JSON response: ${raw.slice(0, 300)}`);
    }
    if (data?.error) {
      throw describeHttpError(response.status, "", raw);
    }
    text = extractText(data);
  }

  text = stripCodeFences(text).trim();
  if (!text) {
    throw new Error(
      "The API returned an empty message. Check the model name and additional params."
    );
  }
  return text;
}

module.exports = {
  requestCommitMessage,
  buildBody,
  buildHeaders,
  extractText,
  isResponsesEndpoint,
  describeHttpError
};
