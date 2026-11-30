// Reads one pasted schedule into shifts the worker can check.
// Two readers, one guard: the AI model or the no-AI rules propose shifts, and
// src/ground.js decides which of them are really in the pasted text.
import { groundShifts, linesOf } from "./ground.js";
import { askModelForShifts, readKey } from "./model.js";
import { readWithRules } from "./parse.js";

export const MAX_TEXT = 4000;

/**
 * :param text: what the worker pasted.
 * :param options: {mode: "ai" | "rules", model: options passed to the model call (tests only)}.
 * :return: {ok, mode, shifts, rejected, flaggedLines, unreadable, skipped, off, error?}
 */
export async function extractSchedule(text, options = {}) {
  if (typeof text !== "string" || text.trim() === "") {
    return { ok: false, reason: "Paste a schedule first." };
  }
  if (text.length > MAX_TEXT) {
    return { ok: false, reason: `The schedule must be ${MAX_TEXT} characters or fewer.` };
  }
  const wantAi = options.mode === "ai";
  if (!wantAi) {
    const read = readWithRules(text);
    const checked = groundShifts(text, read.proposed);
    return {
      ok: true,
      mode: "no-ai",
      shifts: checked.accepted,
      rejected: checked.rejected,
      flaggedLines: checked.flaggedLines,
      unreadable: read.unreadable,
      skipped: read.skipped,
      off: read.off,
    };
  }
  const answer = await askModelForShifts(text, options.model);
  if (!answer.ok) {
    return { ok: false, mode: "ai", reason: answer.message, kind: answer.kind };
  }
  const checked = groundShifts(text, answer.proposed);
  const lines = new Set(linesOf(text));
  return {
    ok: true,
    mode: "ai",
    model: answer.model,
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

/** Whether AI mode can be offered: true only when a key is set on the server. */
export function aiAvailable() {
  return readKey() !== null;
}
