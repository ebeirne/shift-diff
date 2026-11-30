// Finds day names and clock times in a piece of schedule text, in English or Spanish.
// The grounding guard and the no-AI reader both use it, so they agree on what a line says.

export const DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];

const DAY_WORDS = {
  mon: ["mon", "monday", "lunes", "lun"],
  tue: ["tue", "tues", "tuesday", "martes", "mar"],
  wed: ["wed", "weds", "wednesday", "miercoles", "mie"],
  thu: ["thu", "thur", "thurs", "thursday", "jueves", "jue"],
  fri: ["fri", "friday", "viernes", "vie"],
  sat: ["sat", "saturday", "sabado", "sab"],
  sun: ["sun", "sunday", "domingo", "dom"],
};

/** Lower-case the text and strip accents, so "Miércoles" reads as "miercoles". */
export function normalize(text) {
  return String(text ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

/** The distinct days named in the text, in week order. */
export function daysIn(text) {
  const plain = normalize(text);
  const found = [];
  for (const day of DAYS) {
    const pattern = new RegExp(`(?<![a-z])(${DAY_WORDS[day].join("|")})(?![a-z])`);
    if (pattern.test(plain)) found.push(day);
  }
  return found;
}

/** "09:30" -> 570. Returns null when the text is not HH:MM. */
export function toMinutes(hhmm) {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(hhmm ?? ""));
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

/** 570 -> "09:30". */
export function toClock(minutes) {
  const wrapped = ((minutes % 1440) + 1440) % 1440;
  return `${String(Math.floor(wrapped / 60)).padStart(2, "0")}:${String(wrapped % 60).padStart(2, "0")}`;
}

/**
 * Every clock time written in the text.
 * Each token lists the minutes-after-midnight values it can honestly mean:
 * "9pm" means one value, "17:00" means one value, a bare "9" can mean 09:00 or 21:00.
 */
export function timeTokens(text) {
  let plain = normalize(text)
    .replace(/\b\d{1,2}\/\d{1,2}(\/\d{2,4})?\b/g, (date) => " ".repeat(date.length)) // dates are not times
    .replace(/a\.\s?m\.?/g, "am ")
    .replace(/p\.\s?m\.?/g, "pm ");
  const tokens = [];
  const words = [
    [/(?<![a-z])(noon|mediodia)(?![a-z])/g, 720],
    [/(?<![a-z])(midnight|medianoche)(?![a-z])/g, 0],
  ];
  for (const [pattern, value] of words) {
    for (const match of plain.matchAll(pattern)) {
      tokens.push({ raw: match[0], index: match.index, end: match.index + match[0].length, values: [value], explicit: true });
    }
  }
  const number = /(?<![\d:.])(\d{1,4})(?::(\d{2}))?(?:\s?(am|pm)(?![a-z])|([ap])(?![a-z]))?(?![\d:])/g;
  for (const match of plain.matchAll(number)) {
    const digits = match[1];
    let hour;
    let minute;
    if (match[2] !== undefined) {
      if (digits.length > 2) continue;
      hour = Number(digits);
      minute = Number(match[2]);
    } else if (digits.length >= 3) {
      hour = Math.floor(Number(digits) / 100); // "1130" is 11:30
      minute = Number(digits) % 100;
    } else {
      hour = Number(digits);
      minute = 0;
    }
    if (minute > 59 || hour > 24) continue;
    const meridiem = match[3] || (match[4] ? `${match[4]}m` : null);
    let values;
    if (meridiem) {
      if (hour < 1 || hour > 12) continue;
      values = [(hour % 12) * 60 + minute + (meridiem === "pm" ? 720 : 0)];
    } else if (hour === 0 || hour === 24) {
      values = [minute];
    } else if (hour > 12) {
      values = [hour * 60 + minute];
    } else {
      values = [(hour % 12) * 60 + minute, (hour % 12) * 60 + minute + 720];
    }
    tokens.push({ raw: match[0], index: match.index, end: match.index + match[0].length, values, explicit: values.length === 1 });
  }
  return tokens.sort((a, b) => a.index - b.index);
}
