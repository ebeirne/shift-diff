// The no-AI reader. It only reads tidy lines: one day name and one time range with
// am or pm (or 24-hour times), such as "Mon 9am-5pm" or "Lunes 9am a 3pm".
// Anything else it leaves for the worker to type in, or for AI mode.
import { daysIn, normalize, timeTokens, toClock } from "./timeparse.js";
import { linesOf, looksLikeInstruction } from "./ground.js";

const OFF = /(?<![a-z])(off|libre|descanso|descansas|no work|no trabajas)(?![a-z])/;
const BETWEEN = /^\s*(-|–|—|to|a|al|till|til|until|hasta)\s*$/;

/**
 * Read one pasted line.
 *
 * :return: {kind: "shift", shift} | {kind: "off"} | {kind: "skip"} | {kind: "unreadable", why}.
 */
export function parseTidyLine(line) {
  const days = daysIn(line);
  if (days.length === 0) return { kind: "skip" };
  const plain = normalize(line);
  if (days.length > 1) return { kind: "unreadable", why: "It names more than one day." };
  const tokens = timeTokens(line);
  if (tokens.length === 0) {
    return OFF.test(plain) ? { kind: "off" } : { kind: "unreadable", why: "It names a day but no times." };
  }
  if (tokens.length !== 2) return { kind: "unreadable", why: "It does not have exactly one start and one end time." };
  const [first, second] = tokens;
  const gap = normalizeGap(line, first, second);
  if (!BETWEEN.test(gap)) return { kind: "unreadable", why: "The two times are not written as a range, such as 9am-5pm." };
  if (!second.explicit) return { kind: "unreadable", why: "The end time needs am or pm." };
  const end = second.values[0];
  let start;
  if (first.explicit) {
    start = first.values[0];
  } else {
    // "9-5pm": take the reading of 9 that comes before the end, same half of the day first.
    const sameHalf = first.values.find((value) => (value >= 720) === (end >= 720));
    start = sameHalf !== undefined && sameHalf < end ? sameHalf : first.values.find((value) => value !== sameHalf);
  }
  if (start === undefined || start === end) return { kind: "unreadable", why: "The times could not be read." };
  return { kind: "shift", shift: { day: days[0], start: toClock(start), end: toClock(end), source: line.trim() } };
}

/** The text between two time tokens, read from the same normalized form the tokens use. */
function normalizeGap(line, first, second) {
  const plain = normalize(line)
    .replace(/\b\d{1,2}\/\d{1,2}(\/\d{2,4})?\b/g, (date) => " ".repeat(date.length))
    .replace(/a\.\s?m\.?/g, "am ")
    .replace(/p\.\s?m\.?/g, "pm ");
  return plain.slice(first.end, second.index);
}

/**
 * Read a whole pasted schedule with rules only.
 *
 * :return: {proposed, off, skipped, unreadable}. "proposed" still goes through the grounding guard.
 */
export function readWithRules(text) {
  const result = { proposed: [], off: [], skipped: [], unreadable: [] };
  for (const line of linesOf(text)) {
    if (looksLikeInstruction(line)) continue; // reported by the guard as a flagged line
    const read = parseTidyLine(line);
    if (read.kind === "shift") result.proposed.push(read.shift);
    else if (read.kind === "off") result.off.push(line);
    else if (read.kind === "skip") result.skipped.push(line);
    else result.unreadable.push({ line, why: read.why });
  }
  return result;
}
