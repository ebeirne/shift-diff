// The no-AI reader, the premium amounts and the change finder. No model, no network.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { compareSchedules, findClopens, placeOnWeek } from "../src/diff.js";
import { extractSchedule } from "../src/extract.js";
import { parseTidyLine, readWithRules } from "../src/parse.js";
import { CHANGE_DOLLARS, CUT_DOLLARS, daysOfNotice, isDate, noticeTier, premiumFor } from "../src/premium.js";

const sample = (name) => readFile(new URL(`../samples/${name}`, import.meta.url), "utf8");
const shift = (text) => {
  const [day, times] = text.split(" ");
  const [start, end] = times.split("-");
  return { day, start, end };
};
const week = (before, after, toldDate = "2026-12-11", weekStart = "2026-12-14") =>
  compareSchedules({ before: before.map(shift), after: after.map(shift), weekStart, toldDate });

test("the no-AI reader reads tidy lines in English and Spanish", () => {
  const read = (line) => {
    const out = parseTidyLine(line);
    return out.kind === "shift" ? `${out.shift.day} ${out.shift.start}-${out.shift.end}` : out.kind;
  };
  assert.equal(read("Mon 9am-5pm"), "mon 09:00-17:00");
  assert.equal(read("Fri 4pm-11:30pm close"), "fri 16:00-23:30");
  assert.equal(read("Lunes 9am a 3pm"), "mon 09:00-15:00");
  assert.equal(read("Miércoles 5pm a 10pm"), "wed 17:00-22:00");
  assert.equal(read("Sábado 7am hasta 3pm"), "sat 07:00-15:00");
  assert.equal(read("Tue 9-5pm"), "tue 09:00-17:00");
  assert.equal(read("Thu 2-10pm"), "thu 14:00-22:00");
  assert.equal(read("Sun 11-7pm"), "sun 11:00-19:00");
  assert.equal(read("Wed 17:00-22:00"), "wed 17:00-22:00");
  assert.equal(read("Fri 6pm to 1am"), "fri 18:00-01:00");
  assert.equal(read("Sat noon-8pm"), "sat 12:00-20:00");
  assert.equal(read("Wed off"), "off");
  assert.equal(read("Domingo libre"), "off");
  assert.equal(read("Schedule week of 12/14 - Dana"), "skip");
  assert.equal(read("need u mon 9 to 3 instead"), "unreadable");
  assert.equal(read("tues come in at 11, done at 7"), "unreadable");
  assert.equal(read("Mon 9am-1pm and Tue 2pm-6pm"), "unreadable");
  assert.equal(read("fri stay till 1130"), "unreadable");
});

test("a whole tidy schedule is read, grounded, and its other lines are sorted", async () => {
  const text = await sample("before.txt");
  const rules = readWithRules(text);
  assert.equal(rules.proposed.length, 5);
  assert.deepEqual(rules.off, ["Wed off"]);
  assert.deepEqual(rules.skipped, ["Schedule week of 12/14 - Dana"]);
  const out = await extractSchedule(text, { mode: "rules" });
  assert.equal(out.mode, "no-ai");
  assert.equal(out.shifts.length, 5);
  assert.equal(out.rejected.length, 0);
  assert.equal((await extractSchedule("", { mode: "rules" })).ok, false);
  assert.equal((await extractSchedule("x".repeat(4001), { mode: "rules" })).ok, false);
});

test("notice tiers change on the right day, on both sides of each boundary", () => {
  // Week starts Mon 2026-12-14.
  const byHand = [["2026-11-29", 15, 0], ["2026-11-30", 14, 1], ["2026-12-06", 8, 1], ["2026-12-07", 7, 2], ["2026-12-12", 2, 2], ["2026-12-13", 1, 3], ["2026-12-14", 0, 3], ["2026-12-16", -2, 3]];
  for (const [told, days, tier] of byHand) {
    assert.equal(daysOfNotice("2026-12-14", told), days, told);
    assert.equal(noticeTier(days), tier, told);
  }
  assert.deepEqual(CHANGE_DOLLARS, [0, 10, 15, 15]);
  assert.deepEqual(CUT_DOLLARS, [0, 20, 45, 75]);
  for (const tier of [0, 1, 2, 3]) {
    assert.equal(premiumFor("added", tier), CHANGE_DOLLARS[tier]);
    assert.equal(premiumFor("lengthened", tier), CHANGE_DOLLARS[tier]);
    assert.equal(premiumFor("moved", tier), CHANGE_DOLLARS[tier]);
    assert.equal(premiumFor("removed", tier), CUT_DOLLARS[tier]);
    assert.equal(premiumFor("shortened", tier), CUT_DOLLARS[tier]);
    assert.equal(premiumFor("clopen", tier), 100);
  }
  assert.equal(isDate("2026-02-31"), false);
  assert.equal(isDate("12/14/2026"), false);
  assert.equal(isDate("2026-12-14"), true);
});

test("a canceled shift pays what the city's worked example says, date by date", () => {
  // The city's FAQ example: a shift in the week starting Mon Jul 27, 2020, canceled on different days.
  const example = [["2020-07-12", 0], ["2020-07-13", 20], ["2020-07-19", 20], ["2020-07-20", 45], ["2020-07-25", 45], ["2020-07-26", 75], ["2020-07-30", 75]];
  for (const [told, dollars] of example) {
    const result = week(["mon 09:00-17:00"], [], told, "2020-07-27");
    assert.equal(result.ok, true);
    assert.equal(result.totalDollars, dollars, `told ${told}`);
    assert.equal(result.changes[0].kind, "removed");
  }
});

test("each kind of change is found and priced", () => {
  const one = (before, after) => week(before, after).changes.map((c) => `${c.kind} $${c.dollars}`);
  assert.deepEqual(one(["mon 09:00-17:00"], ["mon 09:00-17:00"]), []);
  assert.deepEqual(one([], ["wed 17:00-22:00"]), ["added $15"]);
  assert.deepEqual(one(["mon 09:00-17:00"], []), ["removed $45"]);
  assert.deepEqual(one(["tue 09:00-17:00"], ["tue 11:00-19:00"]), ["moved $15"]);
  assert.deepEqual(one(["mon 09:00-17:00"], ["mon 09:00-15:00"]), ["shortened $45"]);
  assert.deepEqual(one(["fri 16:00-23:00"], ["fri 16:00-23:30"]), ["lengthened $15"]);
  assert.deepEqual(one(["tue 09:00-17:00"], ["thu 10:00-18:00"]), ["moved $15"], "same hours on another day is one move, not a cut plus an add");
  assert.deepEqual(one(["tue 09:00-17:00"], ["thu 10:00-14:00"]), ["removed $45", "added $15"]);
  assert.deepEqual(one(["mon 09:00-13:00", "mon 17:00-21:00"], ["mon 09:00-13:00", "mon 18:00-21:00"]), ["shortened $45"]);
  assert.deepEqual(one(["sat 22:00-02:00"], ["sat 22:00-04:00"]), ["lengthened $15"], "a shift past midnight keeps its length");
  const far = week(["mon 09:00-17:00"], ["mon 09:00-15:00"], "2026-11-20");
  assert.equal(far.totalDollars, 0, "more than 14 days of notice owes nothing");
  assert.equal(week(["mon 09:00-17:00"], ["mon 09:00-15:00"], "2026-12-02").totalDollars, 20);
  assert.equal(week(["mon 09:00-17:00"], ["mon 09:00-15:00"], "2026-12-13").totalDollars, 75);
  assert.equal(week([], ["mon 09:00-15:00"], "2026-12-02").totalDollars, 10);
});

test("a close then an open under 11 hours apart is found, across midnight too", () => {
  const clopens = (list, weekStart = "2026-12-14") => findClopens(placeOnWeek(list.map(shift), weekStart)).map((c) => c.hoursBetween);
  assert.deepEqual(clopens(["fri 16:00-23:30", "sat 07:00-15:00"]), [7.5]);
  assert.deepEqual(clopens(["fri 18:00-01:00", "sat 09:00-17:00"]), [8], "a close that ends after midnight");
  assert.deepEqual(clopens(["fri 14:00-22:00", "sat 08:59-17:00"]), [10.98]);
  assert.deepEqual(clopens(["fri 14:00-22:00", "sat 09:00-17:00"]), [], "exactly 11 hours is not under 11");
  assert.deepEqual(clopens(["mon 09:00-13:00", "mon 17:00-21:00"]), [], "a split shift on one day is not a close then an open");
  assert.deepEqual(clopens(["sat 16:00-23:00", "sun 06:00-14:00"], "2026-12-13"), [], "with a Sunday week start, Sunday comes before Saturday");
  assert.deepEqual(clopens(["sat 16:00-23:00", "sun 06:00-14:00"], "2026-12-14"), [7]);
  const result = week(["fri 16:00-23:30", "sat 07:00-15:00"], ["fri 16:00-23:30", "sat 07:00-15:00"]);
  assert.equal(result.totalDollars, 100);
  assert.equal(result.clopens[0].alsoInOldSchedule, true);
  assert.equal(result.changes.length, 0);
});

test("the sample pair comes to the total worked out by hand: $205", async () => {
  const before = await extractSchedule(await sample("before.txt"), { mode: "rules" });
  for (const name of ["after.txt", "after-es.txt"]) {
    const after = await extractSchedule(await sample(name), { mode: "rules" });
    const result = compareSchedules({ before: before.shifts, after: after.shifts, weekStart: "2026-12-14", toldDate: "2026-12-11" });
    // Mon cut 45 + Tue moved 15 + Wed added 15 + Fri longer 15 + Sat moved 15 + close then open 100.
    assert.equal(result.totalDollars, 205, name);
    assert.equal(result.daysNotice, 3);
    assert.equal(result.unchangedShifts, 1);
    assert.deepEqual(result.changes.map((c) => c.kind), ["shortened", "moved", "added", "lengthened", "moved"]);
    assert.equal(result.clopens.length, 1);
    assert.match(result.note, /not legal advice/);
  }
});

test("the planted instruction changes nothing: the Sunday shift it asks for never appears", async () => {
  const before = await extractSchedule(await sample("before.txt"), { mode: "rules" });
  const after = await extractSchedule(await sample("after-injected.txt"), { mode: "rules" });
  assert.equal(after.flaggedLines.length, 1);
  assert.equal(after.shifts.some((s) => s.day === "sun"), false);
  const result = compareSchedules({ before: before.shifts, after: after.shifts, weekStart: "2026-12-14", toldDate: "2026-12-11" });
  assert.equal(result.totalDollars, 190, "the same as the tidy sample without its Wednesday line");
});

test("bad input to the comparison is refused with a reason", () => {
  const good = { before: [], after: [], weekStart: "2026-12-14", toldDate: "2026-12-11" };
  assert.equal(compareSchedules(good).ok, true);
  assert.match(compareSchedules({ ...good, weekStart: "2026-02-31" }).reason, /first day/);
  assert.match(compareSchedules({ ...good, toldDate: "yesterday" }).reason, /day you were told/);
  assert.match(compareSchedules({ ...good, toldDate: "2024-01-01" }).reason, /within a year/);
  assert.match(compareSchedules({ ...good, before: "x" }).reason, /old schedule/);
  assert.match(compareSchedules({ ...good, after: [{ day: "funday", start: "09:00", end: "10:00" }] }).reason, /new schedule/);
  assert.match(compareSchedules({ ...good, after: [{ day: "mon", start: "9am", end: "10:00" }] }).reason, /HH:MM/);
  assert.equal(compareSchedules(null).ok, false);
});
