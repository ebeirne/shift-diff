// New York City fast-food Fair Workweek premium amounts, as plain code.
// Notice is counted in whole days from the day the worker was told to the first day of
// that week's posted schedule. A guide, not legal advice.

export const CHANGE_DOLLARS = [0, 10, 15, 15]; // hours added, or a shift moved with the same hours
export const CUT_DOLLARS = [0, 20, 45, 75]; // hours cut, or a shift canceled
export const CLOPEN_DOLLARS = 100; // a close, then an open less than 11 hours later
export const CLOPEN_GAP_MINUTES = 11 * 60;

export const TIER_LABELS = ["more than 14 days", "8 to 14 days", "2 to 7 days", "1 day or less, or after the week began"];

/** True for a real calendar date written YYYY-MM-DD. */
export function isDate(text) {
  if (typeof text !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const time = Date.parse(`${text}T00:00:00Z`);
  return !Number.isNaN(time) && new Date(time).toISOString().slice(0, 10) === text;
}

/** Whole days from the day told to the first day of the week. Negative when told after the week began. */
export function daysOfNotice(weekStart, toldDate) {
  return Math.round((Date.parse(`${weekStart}T00:00:00Z`) - Date.parse(`${toldDate}T00:00:00Z`)) / 86400000);
}

/** 0: more than 14 days. 1: 8 to 14. 2: 2 to 7. 3: 1 day or less. */
export function noticeTier(days) {
  if (days > 14) return 0;
  if (days > 7) return 1;
  if (days > 1) return 2;
  return 3;
}

/** Dollars owed for one change of the given kind at the given tier. */
export function premiumFor(kind, tier) {
  if (kind === "clopen") return CLOPEN_DOLLARS;
  if (kind === "removed" || kind === "shortened") return CUT_DOLLARS[tier];
  if (kind === "added" || kind === "lengthened" || kind === "moved") return CHANGE_DOLLARS[tier];
  return 0;
}
