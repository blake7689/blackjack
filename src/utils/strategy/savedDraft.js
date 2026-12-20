// An unsaved strategy draft kept across a sign-out (#238): a session that expires signs the player out, and the draft is handed back after signing
// in again to the same account. sessionStorage, so it is tab-scoped and gone with the tab; it holds the chart and name only, no token or password.
// It is read back only for the user name it was written under, a different account's sign-in deletes it unread, and a deliberate log out or an
// account delete clears it (PlayerProvider).
const KEY = "bj.strategyDraft";
const CHART = /^[HSDdPpRrq]{340}$/;

const ok = ({ id, name, chart, deviations, bet, unit, units, exists, base } = {}) =>
  typeof id === "string" && typeof name === "string" && CHART.test(chart) && typeof deviations === "boolean" && typeof bet === "boolean"
  && typeof unit === "string" && Array.isArray(units) && units.length === 5 && units.every((u) => typeof u === "string")
  && typeof exists === "boolean" && typeof base === "string";

// Storage can be blocked or full: a draft not kept is no worse than before.
export function keepDraft(user, draft) {
  try {
    sessionStorage.setItem(KEY, JSON.stringify({ user, draft: { ...draft, error: "", note: "" } }));
  } catch { /* nothing to do */ }
}

export function dropDraft() {
  try {
    sessionStorage.removeItem(KEY);
  } catch { /* nothing to do */ }
}

// The kept draft for `user`, or null. Anyone else's, or a damaged one, is deleted.
export function takeDraft(user) {
  try {
    const kept = JSON.parse(sessionStorage.getItem(KEY));
    if (kept?.user === user && ok(kept.draft)) return kept.draft;
  } catch { /* unreadable: dropped below */ }
  dropDraft();
  return null;
}
