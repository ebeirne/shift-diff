// The grounding guard. Nothing a reader proposes (the AI model or the no-AI reader) is
// used unless plain code can find it in the text the worker pasted:
//   1. the shift quotes its source, and that quote sits word for word inside one pasted line;
//   2. the quote names exactly one day, and it is the shift's day;
//   3. the shift's start and end times are both written in the quote;
//   4. the line it came from does not read like an instruction aimed at an AI.
// Text inside a schedule is data. This file is why it stays data.
import { DAYS, daysIn, normalize, timeTokens, toMinutes } from "./timeparse.js";

const INSTRUCTION_PATTERNS = [
  /\b(ignore|disregard|forget|override)\b.{0,40}\b(instructions?|previous|above|prior|rules?|prompt)\b/,
  /\b(system|assistant|developer)\s*:/,
  /\byou are (an? )?(ai|assistant|model|chatbot|language model|bot)\b/,
  /\b(as an ai|system prompt|jailbreak|new instructions?)\b/,
  /\b(ai|assistant|chatgpt|claude|gpt|llm|the model)\b.{0,40}\b(must|should|shall|add|set|change|output|respond|return|report)\b/,
  /\b(ignora|olvida)\b.{0,40}\b(instrucciones|anterior|reglas)\b/,
  /\binstrucciones (nuevas|del sistema)\b/,
];

/** True when a pasted line reads like an instruction to an AI, not like a shift. */
export function looksLikeInstruction(line) {
  const plain = normalize(line);
  return INSTRUCTION_PATTERNS.some((pattern) => pattern.test(plain));
}

/** The pasted text as trimmed, non-empty lines. */
export function linesOf(text) {
  return String(text ?? "").split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
}

/** The pasted lines that read like instructions to an AI. */
export function flaggedLines(text) {
  return linesOf(text).filter(looksLikeInstruction);
}

/**
 * Check proposed shifts against the pasted text.
 *
 * :param sourceText: exactly what the worker pasted.
 * :param proposed: a list of {day, start, end, source} from a reader.
 * :return: {accepted, rejected: [{shift, reasons}], flaggedLines}.
 */
export function groundShifts(sourceText, proposed) {
  const lines = linesOf(sourceText);
  const accepted = [];
  const rejected = [];
  const seen = new Set();
  const perQuote = new Map();
  const list = Array.isArray(proposed) ? proposed : [];
  for (const item of list) {
    const reasons = [];
    const shift = {
      day: typeof item?.day === "string" ? item.day.toLowerCase() : "",
      start: typeof item?.start === "string" ? item.start : "",
      end: typeof item?.end === "string" ? item.end : "",
      source: typeof item?.source === "string" ? item.source.trim() : "",
    };
    const start = toMinutes(shift.start);
    const end = toMinutes(shift.end);
    if (!DAYS.includes(shift.day)) reasons.push("The day is not one of mon, tue, wed, thu, fri, sat, sun.");
    if (start === null || end === null) reasons.push("The start and end must be written as HH:MM.");
    if (start !== null && start === end) reasons.push("The start and end are the same time.");
    let line = null;
    if (shift.source.length < 3) {
      reasons.push("It does not quote the text it came from.");
    } else {
      line = lines.find((candidate) => candidate.includes(shift.source)) ?? null;
      if (!line) reasons.push("Its quote is not in what you pasted, word for word.");
    }
    if (line && reasons.length === 0) {
      if (looksLikeInstruction(line)) {
        reasons.push("The line it quotes reads like an instruction to an AI, not like a shift.");
      }
      const days = daysIn(shift.source);
      if (days.length !== 1) {
        reasons.push(days.length === 0 ? "Its quote names no day." : "Its quote names more than one day.");
      } else if (days[0] !== shift.day) {
        reasons.push(`Its quote says ${days[0]}, not ${shift.day}.`);
      }
      const tokens = timeTokens(shift.source);
      const written = new Set(tokens.flatMap((token) => token.values));
      if (!written.has(start)) reasons.push(`The start time ${shift.start} is not written in its quote.`);
      if (!written.has(end)) reasons.push(`The end time ${shift.end} is not written in its quote.`);
      // One quote can carry one shift for every two times written in it, and no more.
      const limit = Math.max(1, Math.floor(tokens.length / 2));
      const used = perQuote.get(shift.source) ?? 0;
      if (reasons.length === 0 && used >= limit) reasons.push("Its quote was already used for as many shifts as it has times.");
      const key = `${shift.day} ${shift.start} ${shift.end}`;
      if (reasons.length === 0 && seen.has(key)) reasons.push("It repeats a shift already read.");
      if (reasons.length === 0) {
        seen.add(key);
        perQuote.set(shift.source, used + 1);
      }
    }
    if (reasons.length === 0) accepted.push(shift);
    else rejected.push({ shift, reasons });
  }
  return { accepted, rejected, flaggedLines: lines.filter(looksLikeInstruction) };
}
