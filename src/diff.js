// The change finder. Plain code compares the old schedule with the new one and prices
// every change. The AI model never sees this step and never produces an amount.
import { DAYS, toMinutes } from "./timeparse.js";
import { CLOPEN_GAP_MINUTES, TIER_LABELS, daysOfNotice, isDate, noticeTier, premiumFor } from "./premium.js";

const DAY_MINUTES = 1440;

/** Check a list of shifts the worker confirmed. Returns a reason, or null when it is fine. */
export function shiftListProblem(list, name) {
  if (!Array.isArray(list)) return `${name} must be a list of shifts.`;
  if (list.length > 40) return `${name} has more than 40 shifts.`;
  for (const shift of list) {
    if (!shift || !DAYS.includes(shift.day)) return `${name} has a shift with no valid day.`;
    const start = toMinutes(shift.start);
    const end = toMinutes(shift.end);
    if (start === null || end === null) return `${name} has a shift whose times are not HH:MM.`;
    if (start === end) return `${name} has a shift that starts and ends at the same time.`;
  }
  return null;
}

/** Place each shift on the week's clock: minutes from midnight on the week's first day. */
export function placeOnWeek(list, weekStart) {
  const firstDay = (new Date(`${weekStart}T00:00:00Z`).getUTCDay() + 6) % 7; // 0 = mon
  return list.map((shift) => {
    const offset = (DAYS.indexOf(shift.day) - firstDay + 7) % 7;
    const start = toMinutes(shift.start);
    const end = toMinutes(shift.end);
    const from = offset * DAY_MINUTES + start;
    const to = offset * DAY_MINUTES + end + (end <= start ? DAY_MINUTES : 0); // past midnight
    return { day: shift.day, start: shift.start, end: shift.end, offset, from, to, minutes: to - from };
  }).sort((a, b) => a.from - b.from);
}

function label(shift) {
  return `${shift.day} ${shift.start}-${shift.end}`;
}

function overlap(a, b) {
  return Math.max(0, Math.min(a.to, b.to) - Math.max(a.from, b.from));
}

/** Pair the two lists greedily by the score, best first. Returns pairs and what is left. */
function pairUp(before, after, score) {
  const pairs = [];
  const leftBefore = [...before];
  const leftAfter = [...after];
  while (leftBefore.length && leftAfter.length) {
    let best = null;
    for (const b of leftBefore) {
      for (const a of leftAfter) {
        const value = score(b, a);
        if (value !== null && (best === null || value > best.value)) best = { b, a, value };
      }
    }
    if (!best) break;
    pairs.push([best.b, best.a]);
    leftBefore.splice(leftBefore.indexOf(best.b), 1);
    leftAfter.splice(leftAfter.indexOf(best.a), 1);
  }
  return { pairs, leftBefore, leftAfter };
}

/** Find closes followed by opens: the next shift starts on a later day, less than 11 hours after this one ends. */
export function findClopens(placed) {
  const found = [];
  for (let index = 0; index + 1 < placed.length; index += 1) {
    const first = placed[index];
    const next = placed[index + 1];
    const gap = next.from - first.to;
    const laterDay = Math.floor(next.from / DAY_MINUTES) > Math.floor(first.from / DAY_MINUTES);
    if (laterDay && gap >= 0 && gap < CLOPEN_GAP_MINUTES) {
      found.push({ first: label(first), next: label(next), hoursBetween: Math.round((gap / 60) * 100) / 100 });
    }
  }
  return found;
}

/**
 * Compare two confirmed schedules for the same week and price the changes.
 *
 * :param input: {before, after, weekStart, toldDate}. Shifts are {day, start, end}.
 * :return: {ok: true, changes, clopens, daysNotice, noticeTier, totalDollars, ...} or {ok: false, reason}.
 */
export function compareSchedules(input) {
  const { before, after, weekStart, toldDate } = input ?? {};
  if (!isDate(weekStart)) return { ok: false, reason: "Give the first day of that week's posted schedule as a real date, YYYY-MM-DD." };
  if (!isDate(toldDate)) return { ok: false, reason: "Give the day you were told about the change as a real date, YYYY-MM-DD." };
  const problem = shiftListProblem(before, "The old schedule") ?? shiftListProblem(after, "The new schedule");
  if (problem) return { ok: false, reason: problem };
  const days = daysOfNotice(weekStart, toldDate);
  if (days > 366 || days < -7) return { ok: false, reason: "The day you were told must be within a year before that week, or during it." };
  const tier = noticeTier(days);
  const oldPlaced = placeOnWeek(before, weekStart);
  const newPlaced = placeOnWeek(after, weekStart);

  const changes = [];
  let unchanged = 0;
  let leftOld = [];
  let leftNew = [];
  for (let offset = 0; offset < 7; offset += 1) {
    let dayOld = oldPlaced.filter((shift) => shift.offset === offset);
    let dayNew = newPlaced.filter((shift) => shift.offset === offset);
    // Shifts that did not change at all.
    const same = pairUp(dayOld, dayNew, (b, a) => (b.from === a.from && b.to === a.to ? 1 : null));
    unchanged += same.pairs.length;
    // Shifts changed on the same day, paired by how much they overlap.
    const changed = pairUp(same.leftBefore, same.leftAfter, (b, a) => overlap(b, a));
    for (const [b, a] of changed.pairs) {
      let kind = "moved";
      if (a.minutes < b.minutes) kind = "shortened";
      else if (a.minutes > b.minutes) kind = "lengthened";
      changes.push({ kind, before: label(b), after: label(a), minutesBefore: b.minutes, minutesAfter: a.minutes });
    }
    leftOld = leftOld.concat(changed.leftBefore);
    leftNew = leftNew.concat(changed.leftAfter);
  }
  // A shift that vanished on one day and came back the same length on another day was moved.
  const moved = pairUp(leftOld, leftNew, (b, a) => (b.minutes === a.minutes ? -Math.abs(b.offset - a.offset) : null));
  for (const [b, a] of moved.pairs) {
    changes.push({ kind: "moved", before: label(b), after: label(a), minutesBefore: b.minutes, minutesAfter: a.minutes });
  }
  for (const b of moved.leftBefore) changes.push({ kind: "removed", before: label(b), after: null, minutesBefore: b.minutes, minutesAfter: 0 });
  for (const a of moved.leftAfter) changes.push({ kind: "added", before: null, after: label(a), minutesBefore: 0, minutesAfter: a.minutes });

  let total = 0;
  for (const change of changes) {
    change.dollars = premiumFor(change.kind, tier);
    total += change.dollars;
  }
  const oldClopens = new Set(findClopens(oldPlaced).map((c) => `${c.first}|${c.next}`));
  const clopens = findClopens(newPlaced).map((c) => ({
    ...c,
    alsoInOldSchedule: oldClopens.has(`${c.first}|${c.next}`),
    dollars: premiumFor("clopen", tier),
  }));
  for (const clopen of clopens) total += clopen.dollars;
  const order = (change) => DAYS.indexOf((change.after ?? change.before).slice(0, 3));
  changes.sort((a, b) => order(a) - order(b));
  return {
    ok: true,
    weekStart,
    toldDate,
    daysNotice: days,
    noticeTier: tier,
    noticeLabel: TIER_LABELS[tier],
    unchangedShifts: unchanged,
    changes,
    clopens,
    totalDollars: total,
    note: "A guide, not legal advice. It follows New York City's Fast Food Fair Workweek premium amounts. It does not handle changes you asked for, trades, emergencies or overtime.",
  };
}
