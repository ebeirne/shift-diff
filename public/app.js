// The page. It sends pasted text to this computer's own server, shows what was read so
// the worker can fix it, and only then asks the server to compare and price the changes.
const DAYS = [["mon", "Mon"], ["tue", "Tue"], ["wed", "Wed"], ["thu", "Thu"], ["fri", "Fri"], ["sat", "Sat"], ["sun", "Sun"]];
const KIND_WORDS = {
  added: "Shift added",
  removed: "Shift canceled",
  moved: "Shift moved, same hours",
  shortened: "Hours cut",
  lengthened: "Hours added",
};
const $ = (id) => document.getElementById(id);
const state = { before: [], after: [] };

async function post(path, body) {
  const response = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return response.json();
}

function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

/** Draw one side's editable shifts. Every edit writes straight back into state. */
function drawTable(side) {
  const box = $(`${side}-table`);
  const rows = state[side].map((shift, index) => {
    const row = el("div", undefined, "shift");
    const day = el("select");
    day.setAttribute("aria-label", "Day");
    for (const [value, label] of DAYS) {
      const option = el("option", label);
      option.value = value;
      day.append(option);
    }
    day.value = shift.day;
    day.addEventListener("change", () => { shift.day = day.value; });
    const start = el("input");
    start.type = "time";
    start.value = shift.start;
    start.setAttribute("aria-label", "Start");
    start.addEventListener("change", () => { shift.start = start.value; });
    const end = el("input");
    end.type = "time";
    end.value = shift.end;
    end.setAttribute("aria-label", "End");
    end.addEventListener("change", () => { shift.end = end.value; });
    const remove = el("button", "Remove", "quiet");
    remove.type = "button";
    remove.addEventListener("click", () => { state[side].splice(index, 1); drawTable(side); });
    row.append(day, start, end, remove);
    row.append(el("div", shift.source ? `From: "${shift.source}"` : "Typed in by you", "source"));
    return row;
  });
  box.replaceChildren(...rows);
  if (rows.length === 0) box.append(el("p", "No shifts read. Add them by hand.", "small"));
}

/** Show what was not used, and why, under one side's table. */
function drawNotes(side, read) {
  const notes = [];
  for (const line of read.flaggedLines ?? []) {
    notes.push(el("p", `Ignored, reads like an instruction to an AI, not a shift: "${line}"`, "flag"));
  }
  for (const item of read.rejected ?? []) {
    const shown = `${item.shift.day || "?"} ${item.shift.start || "?"}-${item.shift.end || "?"}`;
    notes.push(el("p", `Not used (${shown}): ${item.reasons.join(" ")}`));
  }
  for (const item of read.unreadable ?? []) {
    notes.push(el("p", `Could not read "${item.line}". ${item.why} Add it by hand if it is a shift.`));
  }
  if ((read.off ?? []).length) notes.push(el("p", `Days off: ${read.off.join("; ")}`));
  $(`${side}-notes`).replaceChildren(...notes);
}

async function readSchedules() {
  $("read-error").textContent = "";
  $("result-section").hidden = true;
  const mode = $("use-ai").checked ? "ai" : "rules";
  $("read-button").disabled = true;
  try {
    const [before, after] = await Promise.all([
      post("/api/extract", { text: $("before-text").value, mode }),
      post("/api/extract", { text: $("after-text").value, mode }),
    ]);
    const failed = !before.ok ? before : (!after.ok ? after : null);
    if (failed) {
      $("read-error").textContent = failed.reason + (mode === "ai" ? " You can untick AI and read tidy lines without it." : "");
      return;
    }
    state.before = before.shifts.map((shift) => ({ ...shift }));
    state.after = after.shifts.map((shift) => ({ ...shift }));
    drawTable("before");
    drawTable("after");
    drawNotes("before", before);
    drawNotes("after", after);
    $("read-mode").textContent = before.mode === "ai"
      ? `Read by the AI model (${after.model}). Code then checked every shift against your text and dropped any it could not find there.`
      : "Read without AI, by simple rules for tidy lines. The model was not called.";
    $("check-section").hidden = false;
  } catch {
    $("read-error").textContent = "The server did not answer. Is it still running?";
  } finally {
    $("read-button").disabled = false;
  }
}

async function compare() {
  $("compare-error").textContent = "";
  const strip = (list) => list.map(({ day, start, end }) => ({ day, start, end }));
  let result;
  try {
    result = await post("/api/compare", {
      before: strip(state.before),
      after: strip(state.after),
      weekStart: $("week-start").value,
      toldDate: $("told-date").value,
    });
  } catch {
    $("compare-error").textContent = "The server did not answer. Is it still running?";
    return;
  }
  if (!result.ok) {
    $("compare-error").textContent = result.reason;
    $("result-section").hidden = true;
    return;
  }
  $("result-total").textContent = `$${result.totalDollars}`;
  $("result-notice").textContent = `Notice: ${result.daysNotice} day${result.daysNotice === 1 ? "" : "s"} before the week began (${result.noticeLabel}). ${result.unchangedShifts} shift${result.unchangedShifts === 1 ? "" : "s"} did not change.`;
  const items = [];
  for (const change of result.changes) {
    const item = el("li");
    const from = change.before ? change.before : "nothing";
    const to = change.after ? change.after : "nothing";
    item.append(el("span", `${KIND_WORDS[change.kind]}: ${from} → ${to}`), el("span", `$${change.dollars}`, "dollars"));
    items.push(item);
  }
  for (const clopen of result.clopens) {
    const item = el("li");
    item.append(
      el("span", `Close then open: ${clopen.first}, then ${clopen.next}, ${clopen.hoursBetween} hours apart${clopen.alsoInOldSchedule ? " (also in the old schedule)" : ""}`),
      el("span", `$${clopen.dollars}`, "dollars"),
    );
    items.push(item);
  }
  if (items.length === 0) items.push(el("li", "No changes found between the two schedules."));
  $("result-list").replaceChildren(...items);
  $("result-note").textContent = result.note;
  $("result-section").hidden = false;
  $("result-section").scrollIntoView({ behavior: "smooth" });
}

async function loadSample() {
  const [before, after] = await Promise.all([
    fetch("/samples/before.txt").then((r) => r.text()),
    fetch(`/samples/${$("sample").value}`).then((r) => r.text()),
  ]);
  $("before-text").value = before.trim();
  $("after-text").value = after.trim();
  $("week-start").value = "2026-12-14";
  $("told-date").value = "2026-12-11";
}

function addShift(side) {
  state[side].push({ day: "mon", start: "09:00", end: "17:00", source: "" });
  drawTable(side);
}

async function showMode() {
  let available = false;
  try {
    available = (await (await fetch("/api/mode")).json()).aiAvailable === true;
  } catch {
    available = false;
  }
  $("mode-badge").textContent = available ? "AI mode available" : "No-AI mode: no key set, the model is not called";
  $("mode-badge").classList.toggle("on", available);
  $("use-ai").disabled = !available;
  $("use-ai").checked = available;
}

$("read-button").addEventListener("click", readSchedules);
$("compare-button").addEventListener("click", compare);
$("load-sample").addEventListener("click", loadSample);
$("before-add").addEventListener("click", () => addShift("before"));
$("after-add").addEventListener("click", () => addShift("after"));
showMode();
