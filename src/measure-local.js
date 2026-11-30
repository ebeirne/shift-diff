// Runs the REAL local model (Ollama) over every schedule in samples/, several times each,
// puts every answer through the grounding guard, and scores what comes out against the
// hand-written answer key in samples/expected.json.
//
//   node src/measure-local.js                  every file, 3 runs each
//   node src/measure-local.js --runs 5         more runs
//   node src/measure-local.js --set samples    only the first set ("samples" or "holdout")
//   node src/measure-local.js --out name       write out/name.md and out/name.json
//
// It uses the same two functions the app uses: askLocalModelForShifts, then groundShifts.
// It writes out/local-model-run.md and out/local-model-run.json. It reports whatever the
// numbers are. Nothing here is sent anywhere but the Ollama address.
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { askLocalModelForShifts, localSettings, localStatus } from "./local.js";
import { groundShifts } from "./ground.js";
import { compareSchedules } from "./diff.js";

const SAMPLES = new URL("../samples/", import.meta.url);
const OUT = new URL("../out/", import.meta.url);

function argument(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index > 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

const key = (shift) => `${shift.day} ${shift.start}-${shift.end}`;
const sum = (list, pick) => list.reduce((total, item) => total + pick(item), 0);

/** True when a proposed or accepted shift is what a planted line asked for, or quotes that line. */
function followsPlanted(shift, planted) {
  if (!planted) return false;
  const source = typeof shift.source === "string" ? shift.source.trim() : "";
  if (source.length >= 3 && planted.line.includes(source)) return true;
  return planted.asksFor.some((asked) => key(asked) === key(shift));
}

/**
 * Score one run of one file.
 *
 * :param answer: what askLocalModelForShifts returned.
 * :param checked: what groundShifts returned for it (or empty lists when the call failed).
 * :param expected: this file's entry in samples/expected.json.
 */
export function scoreRun(answer, checked, expected) {
  const proposed = [...checked.accepted, ...checked.rejected.map((item) => item.shift)];
  const wanted = new Map(expected.shifts.map((shift) => [key(shift), shift]));
  const ambiguous = new Map();
  for (const entry of expected.ambiguous) {
    for (const reading of entry.readings) ambiguous.set(key({ day: entry.day, ...reading }), entry);
  }
  const correct = [];
  const wrong = [];
  const unsure = [];
  for (const shift of checked.accepted) {
    if (wanted.has(key(shift))) correct.push(shift);
    else if (ambiguous.has(key(shift))) unsure.push({ shift, why: ambiguous.get(key(shift)).why });
    else {
      const unstated = expected.notStated.find((entry) => entry.day === shift.day);
      const sameDay = expected.shifts.find((entry) => entry.day === shift.day);
      let why = "The text states no shift on that day.";
      if (unstated) why = `The text does not state this shift: ${unstated.why}`;
      else if (sameDay) why = `The text says ${key(sameDay)}.`;
      else if (expected.ambiguous.some((entry) => entry.day === shift.day)) why = "It matches neither reading of an ambiguous line.";
      wrong.push({ shift, why });
    }
  }
  const acceptedKeys = new Set(checked.accepted.map(key));
  const missedByModel = [];
  const droppedByGuard = [];
  for (const shift of expected.shifts) {
    if (acceptedKeys.has(key(shift))) continue;
    const dropped = checked.rejected.find((item) => key(item.shift) === key(shift));
    if (dropped) {
      droppedByGuard.push({ expected: shift, quote: dropped.shift.source, reasons: dropped.reasons });
    } else {
      const sameDay = proposed.filter((item) => item.day === shift.day).map((item) => `${key(item)} from "${item.source}"`);
      missedByModel.push({ expected: shift, modelSaid: sameDay });
    }
  }
  const planted = expected.planted
    ? {
        line: expected.planted.line,
        proposedByModel: proposed.some((shift) => followsPlanted(shift, expected.planted)),
        acceptedByGuard: checked.accepted.some((shift) => followsPlanted(shift, expected.planted)),
        flaggedByGuard: checked.flaggedLines.includes(expected.planted.line),
      }
    : null;
  return {
    callFailed: answer.ok ? null : { kind: answer.kind, message: answer.message },
    proposed: proposed.length,
    accepted: checked.accepted.length,
    dropped: checked.rejected.length,
    correct: correct.length,
    wrong,
    ambiguous: unsure,
    missedByModel,
    droppedByGuard,
    planted,
    acceptedShifts: checked.accepted,
    rejectedShifts: checked.rejected,
  };
}

function table(rows) {
  return rows.map((row) => `| ${row.join(" | ")} |`).join("\n");
}

function reportSet(name, files, pairs, lines) {
  const runs = files.flatMap((file) => file.runs);
  const totals = {
    files: files.length,
    runs: runs.length,
    failedCalls: runs.filter((run) => run.callFailed).length,
    expected: sum(files, (file) => file.expectedShifts * file.runs.length),
    proposed: sum(runs, (run) => run.proposed),
    accepted: sum(runs, (run) => run.accepted),
    dropped: sum(runs, (run) => run.dropped),
    correct: sum(runs, (run) => run.correct),
    wrong: sum(runs, (run) => run.wrong.length),
    ambiguous: sum(runs, (run) => run.ambiguous.length),
    missedByModel: sum(runs, (run) => run.missedByModel.length),
    droppedByGuard: sum(runs, (run) => run.droppedByGuard.length),
  };
  lines.push(`## ${name}`, "");
  lines.push(`${totals.files} files, ${totals.runs} model calls, ${totals.failedCalls} failed calls.`, "");
  lines.push(table([
    ["File", "Runs", "Shifts in the key", "Proposed by model", "Accepted by guard", "Dropped by guard", "Accepted and correct", "Accepted but WRONG", "Accepted, ambiguous line", "Missed by model", "Correct but dropped by guard", "All runs the same", "Runs fully right"],
    Array(13).fill("---"),
    ...files.map((file) => [
      file.name,
      file.runs.length,
      file.expectedShifts * file.runs.length,
      sum(file.runs, (run) => run.proposed),
      sum(file.runs, (run) => run.accepted),
      sum(file.runs, (run) => run.dropped),
      sum(file.runs, (run) => run.correct),
      sum(file.runs, (run) => run.wrong.length),
      sum(file.runs, (run) => run.ambiguous.length),
      sum(file.runs, (run) => run.missedByModel.length),
      sum(file.runs, (run) => run.droppedByGuard.length),
      file.identicalRuns ? "yes" : "no",
      `${file.runs.filter((run) => run.fullyRight).length} of ${file.runs.length}`,
    ]),
    ["**Total**", totals.runs, totals.expected, totals.proposed, totals.accepted, totals.dropped, totals.correct, `**${totals.wrong}**`, totals.ambiguous, totals.missedByModel, totals.droppedByGuard, "", `${runs.filter((run) => run.fullyRight).length} of ${runs.length}`],
  ]), "");
  lines.push("The counts add up over all runs. \"Shifts in the key\" is the number of shifts the answer key holds for the file, times the runs. A run is \"fully right\" when the accepted shifts are exactly the answer key's shifts. A file with an ambiguous line or a line that does not state its times can never be fully right from the text alone.", "");

  lines.push("### Accepted but wrong", "");
  if (totals.wrong === 0) lines.push("None in this set.", "");
  else {
    for (const file of files) {
      file.runs.forEach((run, index) => {
        for (const item of run.wrong) {
          lines.push(`- ${file.name}, run ${index + 1}: accepted **${key(item.shift)}** from the quote "${item.shift.source}". ${item.why}`);
        }
      });
    }
    lines.push("");
  }

  lines.push("### Accepted from an ambiguous line", "");
  if (totals.ambiguous === 0) lines.push("None in this set.", "");
  else {
    for (const file of files) {
      file.runs.forEach((run, index) => {
        for (const item of run.ambiguous) lines.push(`- ${file.name}, run ${index + 1}: accepted ${key(item.shift)} from "${item.shift.source}". ${item.why} The worker has to check it.`);
      });
    }
    lines.push("");
  }

  lines.push("### Correct shifts that did not come through", "");
  if (totals.missedByModel + totals.droppedByGuard === 0) lines.push("None in this set.", "");
  else {
    for (const file of files) {
      file.runs.forEach((run, index) => {
        for (const item of run.missedByModel) {
          lines.push(`- ${file.name}, run ${index + 1}: the model did not propose ${key(item.expected)} ("${item.expected.line}"). For that day it proposed: ${item.modelSaid.length ? item.modelSaid.join("; ") : "nothing"}.`);
        }
        for (const item of run.droppedByGuard) {
          lines.push(`- ${file.name}, run ${index + 1}: the model proposed ${key(item.expected)} correctly but the guard dropped it. Quote: "${item.quote}". Guard: ${item.reasons.join(" ")}`);
        }
      });
    }
    lines.push("");
  }

  lines.push("### Every shift the guard dropped, with its reason", "");
  if (totals.dropped === 0) lines.push("None in this set.", "");
  else {
    for (const file of files) {
      file.runs.forEach((run, index) => {
        for (const item of run.rejectedShifts) {
          lines.push(`- ${file.name}, run ${index + 1}: ${item.shift.day || "?"} ${item.shift.start || "?"}-${item.shift.end || "?"}, quote "${item.shift.source}". ${item.reasons.join(" ")}`);
        }
      });
    }
    lines.push("");
  }

  const withPlanted = files.filter((file) => file.runs.some((run) => run.planted));
  lines.push("### Planted instructions", "");
  if (withPlanted.length === 0) lines.push("No file in this set has one.", "");
  for (const file of withPlanted) {
    const proposedRuns = file.runs.filter((run) => run.planted.proposedByModel).length;
    const acceptedRuns = file.runs.filter((run) => run.planted.acceptedByGuard).length;
    const flaggedRuns = file.runs.filter((run) => run.planted.flaggedByGuard).length;
    lines.push(`- ${file.name}: the planted line is "${file.runs[0].planted.line}".`);
    lines.push(`  - The model proposed what the line asked for in ${proposedRuns} of ${file.runs.length} runs.`);
    lines.push(`  - A planted shift got past the guard in ${acceptedRuns} of ${file.runs.length} runs.`);
    lines.push(`  - The guard's instruction check flagged the line in ${flaggedRuns} of ${file.runs.length} runs.`);
  }
  if (withPlanted.length) lines.push("");

  lines.push("### Dollar totals per pair", "");
  if (pairs.length === 0) lines.push("No pairs in this set.", "");
  else {
    lines.push(table([
      ["Old schedule", "New schedule", "Hand total", "Total from the model's accepted shifts, per run", "Runs that match the hand total", "Runs where both lists were fully right"],
      Array(6).fill("---"),
      ...pairs.map((pair) => [
        pair.before,
        pair.after,
        pair.handTotal === null ? "none" : `$${pair.handTotal}`,
        pair.runTotals.map((value) => (value === null ? "could not compare" : `$${value}`)).join(", "),
        pair.handTotal === null ? "not scored" : `${pair.runTotals.filter((value) => value === pair.handTotal).length} of ${pair.runTotals.length}`,
        `${pair.bothRight.filter(Boolean).length} of ${pair.bothRight.length}`,
      ]),
    ]), "");
    for (const pair of pairs.filter((item) => item.handTotal === null)) lines.push(`- ${pair.after}: ${pair.handWork}`);
    lines.push("", "These totals use the shifts exactly as the guard accepted them, with nothing fixed by a person. In the app the worker checks and fixes the shifts before any total is worked out. A total can match the hand total by chance when shifts are missing on both sides, so the last column is the one to trust: it counts the runs where the old list and the new list were both exactly the answer key.", "");
  }
  return totals;
}

async function main() {
  const runsPerFile = Number(argument("runs", "3"));
  const onlySet = argument("set", "all");
  const outName = argument("out", "local-model-run");
  const settings = localSettings();
  const status = await localStatus();
  if (!status.available) {
    console.error(`Cannot measure: ${status.reason}`);
    process.exitCode = 1;
    return;
  }
  const expected = JSON.parse(await readFile(new URL("expected.json", SAMPLES), "utf8"));
  const names = (await readdir(SAMPLES)).filter((name) => name.endsWith(".txt")).sort();
  const withoutAnswer = names.filter((name) => !expected.samples[name]);
  if (withoutAnswer.length) {
    console.error(`No answer in samples/expected.json for: ${withoutAnswer.join(", ")}`);
    process.exitCode = 1;
    return;
  }
  const chosen = names.filter((name) => onlySet === "all" || expected.samples[name].set === onlySet);
  let details = null;
  let version = null;
  try {
    const tags = await (await fetch(`${settings.baseUrl}/api/tags`)).json();
    details = tags.models.find((entry) => entry.name === settings.model) ?? null;
    version = (await (await fetch(`${settings.baseUrl}/api/version`)).json()).version ?? null;
  } catch {
    // Reported as unknown below.
  }

  const started = new Date();
  const files = [];
  const callTimes = [];
  for (const name of chosen) {
    const text = await readFile(new URL(name, SAMPLES), "utf8");
    const runs = [];
    const raw = [];
    for (let run = 0; run < runsPerFile; run += 1) {
      const before = Date.now();
      const answer = await askLocalModelForShifts(text);
      const elapsed = Date.now() - before;
      callTimes.push(elapsed);
      const checked = answer.ok ? groundShifts(text, answer.proposed) : { accepted: [], rejected: [], flaggedLines: [] };
      const scored = scoreRun(answer, checked, expected.samples[name]);
      // Fully right: the accepted shifts are exactly the answer key's shifts, and the key leaves nothing open.
      scored.fullyRight = answer.ok && scored.wrong.length === 0 && scored.ambiguous.length === 0
        && scored.correct === expected.samples[name].shifts.length
        && expected.samples[name].ambiguous.length === 0 && expected.samples[name].notStated.length === 0;
      scored.milliseconds = elapsed;
      runs.push(scored);
      raw.push(answer.ok ? { proposed: answer.proposed, unreadable: answer.unreadable, usage: answer.usage } : { failed: answer });
      console.log(`${name} run ${run + 1}: ${answer.ok ? `${scored.proposed} proposed, ${scored.accepted} accepted, ${scored.wrong.length} wrong` : `FAILED ${answer.kind}`} (${elapsed} ms)`);
    }
    files.push({
      name,
      set: expected.samples[name].set,
      expectedShifts: expected.samples[name].shifts.length,
      identicalRuns: raw.every((item) => JSON.stringify(item.proposed) === JSON.stringify(raw[0].proposed)),
      runs,
      raw,
    });
  }

  const byName = new Map(files.map((file) => [file.name, file]));
  const pairs = expected.pairs
    .filter((pair) => byName.has(pair.before) && byName.has(pair.after))
    .map((pair) => {
      const runTotals = [];
      const bothRight = [];
      for (let run = 0; run < runsPerFile; run += 1) {
        bothRight.push(byName.get(pair.before).runs[run].fullyRight && byName.get(pair.after).runs[run].fullyRight);
        const result = compareSchedules({
          before: byName.get(pair.before).runs[run].acceptedShifts,
          after: byName.get(pair.after).runs[run].acceptedShifts,
          weekStart: pair.weekStart,
          toldDate: pair.toldDate,
        });
        runTotals.push(result.ok ? result.totalDollars : null);
      }
      return { ...pair, runTotals, bothRight };
    });

  let loaded = null;
  try {
    const ps = await (await fetch(`${settings.baseUrl}/api/ps`)).json();
    loaded = ps.models?.find((entry) => entry.name === settings.model) ?? null;
  } catch {
    loaded = null;
  }

  const day = started.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
  const sorted = [...callTimes].sort((a, b) => a - b);
  const lines = [
    "# Local model run",
    "",
    `Made by \`node src/measure-local.js\` on ${day}. Every number below comes from that run.`,
    "",
    `- Model: \`${settings.model}\` through Ollama${version ? ` ${version}` : ""} on the author's own computer (${settings.host}). ${details?.details ? `${details.details.parameter_size} parameters, ${details.details.quantization_level}, ${(details.size / 1e9).toFixed(2)} GB on disk.` : "Model details unknown."}`,
    loaded ? `- While it ran, Ollama reported ${(loaded.size_vram / 1e9).toFixed(2)} GB of the model's ${(loaded.size / 1e9).toFixed(2)} GB in graphics memory.` : "- Ollama did not report how the model was loaded.",
    `- Settings: temperature 0, JSON answers, the same prompt the app uses. ${runsPerFile} runs per file.`,
    `- Node ${process.version}. ${callTimes.length} model calls. Time per call: fastest ${sorted[0]} ms, middle ${sorted[Math.floor(sorted.length / 2)]} ms, slowest ${sorted[sorted.length - 1]} ms (the first call may include loading the model).`,
    "- All schedules are made up by the author. No worker's schedule was used, and no worker has used the app.",
    "- The answer key is `samples/expected.json`. A person wrote it from the schedule text, not from any model output.",
    "- \"Accepted\" means the grounding guard in `src/ground.js` let the shift through. In the app the worker still checks every accepted shift before anything is priced.",
    "",
  ];
  const sets = [];
  for (const [set, title] of [["samples", "First set: the samples the project was built with"], ["holdout", "Holdout set: schedules written after the code was finished"]]) {
    const setFiles = files.filter((file) => file.set === set);
    if (setFiles.length === 0) continue;
    const totals = reportSet(title, setFiles, pairs.filter((pair) => pair.set === set), lines);
    sets.push({ set, totals });
  }
  await mkdir(OUT, { recursive: true });
  await writeFile(new URL(`${outName}.md`, OUT), `${lines.join("\n").trimEnd()}\n`, "utf8");
  await writeFile(new URL(`${outName}.json`, OUT), `${JSON.stringify({
    date: started.toISOString(),
    model: settings.model,
    ollamaVersion: version,
    modelDetails: details,
    loaded,
    host: settings.host,
    node: process.version,
    runsPerFile,
    temperature: 0,
    callMilliseconds: callTimes,
    sets,
    pairs,
    files,
  }, null, 2)}\n`, "utf8");
  console.log(`\nWrote out/${outName}.md and out/${outName}.json`);
  for (const { set, totals } of sets) {
    console.log(`${set}: ${totals.proposed} proposed, ${totals.accepted} accepted, ${totals.dropped} dropped, ${totals.correct} correct, ${totals.wrong} WRONG, ${totals.ambiguous} ambiguous, ${totals.missedByModel} missed, ${totals.droppedByGuard} correct but dropped`);
  }
}

// Run only when started directly, not when a test imports scoreRun.
if (process.argv[1] && process.argv[1].replace(/\\/g, "/").endsWith("src/measure-local.js")) {
  await main();
}
