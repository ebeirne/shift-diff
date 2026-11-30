// Runs the whole pipeline on the made-up sample schedules without calling any model.
//   node src/run-sample.js                 the tidy sample pair
//   node src/run-sample.js after-es.txt    the Spanish list
//   node src/run-sample.js after-injected.txt   the list with a planted instruction
import { readFile } from "node:fs/promises";
import { extractSchedule } from "./extract.js";
import { compareSchedules } from "./diff.js";

const WEEK_START = "2026-12-14";
const TOLD_DATE = "2026-12-11";
const afterName = process.argv[2] ?? "after.txt";
const read = (name) => readFile(new URL(`../samples/${name}`, import.meta.url), "utf8");

const before = await extractSchedule(await read("before.txt"), { mode: "rules" });
const after = await extractSchedule(await read(afterName), { mode: "rules" });

console.log(`Shift Diff sample run. Mode: no-AI (rule-based reader). No model was called.`);
console.log(`Old schedule: samples/before.txt. New schedule: samples/${afterName}.`);
console.log(`Week starts ${WEEK_START}. Told on ${TOLD_DATE}.\n`);
for (const [name, side] of [["Old", before], ["New", after]]) {
  console.log(`${name} schedule: ${side.shifts.length} shifts read and grounded`);
  for (const shift of side.shifts) console.log(`  ${shift.day} ${shift.start}-${shift.end}   from "${shift.source}"`);
  for (const line of side.flaggedLines) console.log(`  IGNORED (reads like an instruction to an AI): "${line}"`);
  for (const item of side.rejected) console.log(`  NOT USED ${JSON.stringify(item.shift)}: ${item.reasons.join(" ")}`);
  for (const item of side.unreadable) console.log(`  could not read "${item.line}": ${item.why}`);
  if (side.off.length) console.log(`  days off: ${side.off.join("; ")}`);
}

if (before.unreadable.length + after.unreadable.length > 0) {
  console.log("\nSome lines could not be read without AI. On the page you would type those shifts in before comparing.");
  console.log("The comparison below only covers the shifts that were read, so it is NOT a real answer for this text.");
}

const result = compareSchedules({ before: before.shifts, after: after.shifts, weekStart: WEEK_START, toldDate: TOLD_DATE });
if (!result.ok) {
  console.log(`\nCould not compare: ${result.reason}`);
  process.exitCode = 1;
} else {
  console.log(`\nNotice: ${result.daysNotice} days (${result.noticeLabel}). Unchanged shifts: ${result.unchangedShifts}.`);
  for (const change of result.changes) {
    console.log(`  ${change.kind.padEnd(10)} ${String(change.before ?? "nothing").padEnd(16)} -> ${String(change.after ?? "nothing").padEnd(16)} $${change.dollars}`);
  }
  for (const clopen of result.clopens) {
    console.log(`  clopen     ${clopen.first} then ${clopen.next}, ${clopen.hoursBetween} hours apart  $${clopen.dollars}`);
  }
  console.log(`Total extra pay by these rules: $${result.totalDollars}`);
  console.log(result.note);
}
