// The local model reader. This file holds the ONE function that calls a model running on
// the worker's own computer, through Ollama (https://ollama.com). No key, no account.
// When OLLAMA_URL points at this computer, the pasted text never leaves it.
//
// Same contract as askModelForShifts in src/model.js, same prompt, plain fetch.
// Whatever it returns is only a proposal: src/ground.js decides what is used.
import { SYSTEM_PROMPT, jsonFromText } from "./model.js";

export const DEFAULT_OLLAMA_URL = "http://127.0.0.1:11434";
export const DEFAULT_OLLAMA_MODEL = "qwen2.5:3b";
/** Long on purpose: the first call after a restart has to load the model into memory. */
export const LOCAL_TIMEOUT_MS = 180000;
export const STATUS_TIMEOUT_MS = 2000;
export const MAX_ANSWER_TOKENS = 2048;

function fromEnv(name) {
  const value = process.env[name];
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

/** True when the address is this computer itself. */
export function isThisComputer(baseUrl) {
  let host;
  try {
    host = new URL(baseUrl).hostname.toLowerCase();
  } catch {
    return false;
  }
  return host === "localhost" || host === "[::1]" || host === "::1" || host.endsWith(".localhost") || /^127(\.\d{1,3}){3}$/.test(host);
}

/**
 * Where the local model is and which one to use.
 * OLLAMA_URL and OLLAMA_MODEL in the environment, or the defaults. `options` is for tests.
 */
export function localSettings(options = {}) {
  const baseUrl = String(options.baseUrl ?? fromEnv("OLLAMA_URL") ?? DEFAULT_OLLAMA_URL).replace(/\/+$/, "");
  const model = String(options.model ?? fromEnv("OLLAMA_MODEL") ?? DEFAULT_OLLAMA_MODEL);
  let host = baseUrl;
  try {
    host = new URL(baseUrl).host;
  } catch {
    // An address that is not a URL is reported as written; the call will fail with a clear reason.
  }
  return { baseUrl, model, host, onThisComputer: isThisComputer(baseUrl) };
}

/**
 * Ask Ollama what it has, by calling its /api/tags. Nothing is assumed.
 *
 * :return: {available, running, modelPresent, model, host, onThisComputer, reason}.
 */
export async function localStatus(options = {}) {
  const settings = localSettings(options);
  const send = options.fetchImpl ?? fetch;
  const base = { model: settings.model, host: settings.host, onThisComputer: settings.onThisComputer };
  let body;
  try {
    const response = await send(`${settings.baseUrl}/api/tags`, { signal: AbortSignal.timeout(options.statusTimeoutMs ?? STATUS_TIMEOUT_MS) });
    if (!response.ok) {
      return { ...base, available: false, running: false, modelPresent: false, reason: `Ollama answered ${response.status} at ${settings.host}.` };
    }
    body = await response.json();
  } catch {
    return { ...base, available: false, running: false, modelPresent: false, reason: `Ollama is not running at ${settings.host}.` };
  }
  if (!body || !Array.isArray(body.models)) {
    return { ...base, available: false, running: false, modelPresent: false, reason: `The program at ${settings.host} did not answer like Ollama.` };
  }
  const names = body.models.map((entry) => entry?.name ?? entry?.model).filter((name) => typeof name === "string");
  const modelPresent = names.includes(settings.model) || names.includes(`${settings.model}:latest`);
  return {
    ...base,
    available: modelPresent,
    running: true,
    modelPresent,
    reason: modelPresent ? null : `Ollama is running but does not have the model ${settings.model}. Get it with: ollama pull ${settings.model}`,
  };
}

// ======================================================================================
// THE ONE FUNCTION THAT CALLS THE LOCAL MODEL.
// ======================================================================================
/**
 * Ask the local model to read one pasted schedule.
 *
 * :param scheduleText: exactly what the worker pasted.
 * :param options: {baseUrl, model, fetchImpl, timeoutMs} for tests. In normal use, pass nothing.
 * :return: {ok: true, proposed, unreadable, model, usage} or {ok: false, kind, message}.
 */
export async function askLocalModelForShifts(scheduleText, options = {}) {
  const settings = localSettings(options);
  const send = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? LOCAL_TIMEOUT_MS;
  let response;
  try {
    response = await send(`${settings.baseUrl}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: settings.model,
        stream: false,
        format: "json",
        options: { temperature: 0, num_predict: MAX_ANSWER_TOKENS },
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          { role: "user", content: `<schedule>\n${scheduleText}\n</schedule>` },
        ],
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    if (error?.name === "TimeoutError" || error?.name === "AbortError") {
      return {
        ok: false,
        kind: "timeout",
        message: `The local model did not answer within ${Math.round(timeoutMs / 1000)} seconds. The first call after a restart loads the model and can be slow. Try again.`,
      };
    }
    return {
      ok: false,
      kind: "network",
      message: `Ollama could not be reached at ${settings.host}. Start Ollama on this computer and try again.`,
    };
  }
  let body = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  if (!response.ok) {
    const detail = typeof body?.error === "string" ? body.error : "no detail given";
    if (response.status === 404 && /not found/i.test(detail)) {
      return {
        ok: false,
        kind: "no_model",
        status: 404,
        message: `Ollama does not have the model ${settings.model}. Get it with: ollama pull ${settings.model}`,
      };
    }
    return {
      ok: false,
      kind: "http",
      status: response.status,
      retryable: response.status === 429 || response.status >= 500,
      message: `Ollama answered ${response.status}: ${detail}`,
    };
  }
  if (!body || typeof body.message?.content !== "string") {
    return { ok: false, kind: "bad_response", message: "Ollama sent an answer in a shape this app does not know." };
  }
  // Check why the model stopped before reading what it wrote.
  if (body.done_reason === "length") {
    return { ok: false, kind: "max_tokens", message: "The local model's answer was cut off before it finished." };
  }
  const parsed = jsonFromText(body.message.content);
  if (!parsed || !Array.isArray(parsed.shifts)) {
    return { ok: false, kind: "bad_json", message: "The local model did not answer with the JSON this app asked for." };
  }
  const milliseconds = (nanoseconds) => (typeof nanoseconds === "number" ? Math.round(nanoseconds / 1e6) : null);
  return {
    ok: true,
    proposed: parsed.shifts,
    unreadable: Array.isArray(parsed.unreadable) ? parsed.unreadable.filter((item) => typeof item === "string") : [],
    model: typeof body.model === "string" ? body.model : settings.model,
    usage: {
      input_tokens: body.prompt_eval_count ?? null,
      output_tokens: body.eval_count ?? null,
      total_ms: milliseconds(body.total_duration),
      load_ms: milliseconds(body.load_duration),
    },
  };
}
