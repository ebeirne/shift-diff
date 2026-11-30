// Reads one pasted schedule into shifts the worker can check.
// Three readers, one guard: the no-AI rules, a local model on this computer (Ollama) or
// the Claude API propose shifts, and src/ground.js decides which of them are really in
// the pasted text.
import { groundShifts, linesOf } from "./ground.js";
import { askModelForShifts, readKey } from "./model.js";
import { askLocalModelForShifts, localSettings, localStatus } from "./local.js";
import { readWithRules } from "./parse.js";

export const MAX_TEXT = 4000;

/**
 * The exact words the page shows for a reader. One place, so the badge, the picker and
 * the "read by" line can never disagree.
 *
 * :param reader: "rules" | "local" | "claude".
 * :param local: {model, host, onThisComputer} for the local reader.
 */
export function readerLabel(reader, local = localSettings()) {
  if (reader === "claude") return "AI: Claude API (text is sent to Anthropic)";
  if (reader === "local") {
    return local.onThisComputer
      ? `AI: local model ${local.model} on this computer (nothing leaves it)`
      : `AI: local model ${local.model} at ${local.host} (text is sent to that computer)`;
  }
  return "No-AI mode (rules)";
}

/** Which reader a request asks for. "ai" is the older name for the Claude API reader. */
export function readerFor(mode) {
  if (mode === "local") return "local";
  if (mode === "ai" || mode === "claude") return "claude";
  return "rules";
}

/**
 * :param text: what the worker pasted.
 * :param options: {mode: "rules" | "local" | "claude" (or "ai"), model: options for the Claude
 *   call (tests only), local: options for the local model call (tests only)}.
 * :return: {ok, mode, reader, readerLabel, shifts, rejected, flaggedLines, unreadable, skipped, off, error?}
 */
export async function extractSchedule(text, options = {}) {
  if (typeof text !== "string" || text.trim() === "") {
    return { ok: false, reason: "Paste a schedule first." };
  }
  if (text.length > MAX_TEXT) {
    return { ok: false, reason: `The schedule must be ${MAX_TEXT} characters or fewer.` };
  }
  const reader = readerFor(options.mode);
  if (reader === "rules") {
    const read = readWithRules(text);
    const checked = groundShifts(text, read.proposed);
    return {
      ok: true,
      mode: "no-ai",
      reader,
      readerLabel: readerLabel(reader),
      shifts: checked.accepted,
      rejected: checked.rejected,
      flaggedLines: checked.flaggedLines,
      unreadable: read.unreadable,
      skipped: read.skipped,
      off: read.off,
    };
  }
  const local = localSettings(options.local);
  const label = readerLabel(reader, local);
  const answer = reader === "local"
    ? await askLocalModelForShifts(text, options.local)
    : await askModelForShifts(text, options.model);
  if (!answer.ok) {
    return { ok: false, mode: "ai", reader, readerLabel: label, reason: answer.message, kind: answer.kind };
  }
  const checked = groundShifts(text, answer.proposed);
  const lines = new Set(linesOf(text));
  return {
    ok: true,
    mode: "ai",
    reader,
    readerLabel: label,
    model: answer.model,
    proposedCount: answer.proposed.length,
    shifts: checked.accepted,
    rejected: checked.rejected,
    flaggedLines: checked.flaggedLines,
    // Only keep "unreadable" pieces that are really in the pasted text.
    unreadable: answer.unreadable
      .filter((piece) => [...lines].some((line) => line.includes(piece.trim())) && piece.trim() !== "")
      .map((piece) => ({ line: piece.trim(), why: "The model could not find both a start and an end time." })),
    skipped: [],
    off: [],
  };
}

/** Whether the Claude API reader can be offered: true only when a key is set on the server. */
export function aiAvailable() {
  return readKey() !== null;
}

/**
 * What the page may offer. The local reader is offered only when Ollama answers its
 * /api/tags right now and lists the model.
 *
 * :param options: {forceAi: treat the Claude reader as available (tests only), local: options for the local check}.
 */
export async function modeReport(options = {}) {
  const status = await localStatus(options.local);
  const claude = options.forceAi === true || aiAvailable();
  const readers = {
    rules: { available: true, label: readerLabel("rules"), reason: null },
    local: {
      available: status.available,
      label: readerLabel("local", status),
      reason: status.reason,
      model: status.model,
      running: status.running,
      modelPresent: status.modelPresent,
      onThisComputer: status.onThisComputer,
    },
    claude: {
      available: claude,
      label: readerLabel("claude"),
      reason: claude ? null : "No Claude API key is set on the server.",
    },
  };
  // The reader picked first on the page: the most private one that can read messy text.
  const suggested = readers.local.available ? "local" : (claude ? "claude" : "rules");
  return { aiAvailable: readers.local.available || claude, suggested, readers };
}
