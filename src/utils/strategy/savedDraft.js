// An unsaved strategy draft kept across a sign-out (#238): a session that expires signs the player out, and the draft is handed back after signing
// in again to the same account. sessionStorage, so it is tab-scoped and gone with the tab; it holds the chart and name only, no token or password.
// It is read back only for the user name it was written under, a different account's sign-in deletes it unread, and a deliberate log out or an
// account delete clears it (PlayerProvider).
import { validRules } from "./deviations";
import { END_MOVES, STEP_MOVES } from "./betting";

const CHART = /^[HSDdPpRrq]{340}$/;

const ok = ({ id, name, chart, deviations, bet, unit, units, exists, base, countRules = null } = {}) =>
  typeof id === "string" && typeof name === "string" && CHART.test(chart) && typeof deviations === "boolean" && typeof bet === "boolean"
  && typeof unit === "string" && Array.isArray(units) && units.length === 5 && units.every((u) => typeof u === "string")
  && typeof exists === "boolean" && typeof base === "string" && (countRules === null || validRules(countRules));

// A betting strategy's draft (#252): the inputs' text, valid or not.
const strings = (...values) => values.every((v) => typeof v === "string");
const okPlan = ({ id, name, unit, maxBet, steps, onWin, onLoss, atEnd, byCount, count, exists, base } = {}) =>
  strings(id, name, unit, maxBet, steps, base) && STEP_MOVES.includes(onWin) && STEP_MOVES.includes(onLoss) && END_MOVES.includes(atEnd)
  && typeof byCount === "boolean" && Array.isArray(count) && count.length === 5 && strings(...count) && typeof exists === "boolean";

// One kept draft: { keep(user, draft), holds(user, draft), take(user), drop() }. Storage can be blocked or full: a draft not kept is no worse than
// before, and `holds` says whether this very draft would be handed back.
function keptAt(key, valid) {
  // A conflict is not kept: the next save asks the server again.
  const written = (user, draft) => JSON.stringify({ user, draft: { ...draft, conflict: undefined, error: "", note: "" } });
  const drop = () => {
    try {
      sessionStorage.removeItem(key);
    } catch { /* nothing to do */ }
  };
  return {
    drop,
    keep(user, draft) {
      try {
        sessionStorage.setItem(key, written(user, draft));
      } catch { /* nothing to do */ }
    },
    holds(user, draft) {
      try {
        return valid(draft) && sessionStorage.getItem(key) === written(user, draft);
      } catch {
        return false;
      }
    },
    // The kept draft for `user`, or null. Anyone else's, or a damaged one, is deleted.
    take(user) {
      try {
        const kept = JSON.parse(sessionStorage.getItem(key));
        if (kept?.user === user && valid(kept.draft)) return kept.draft;
      } catch { /* unreadable: dropped below */ }
      drop();
      return null;
    },
  };
}

export const strategyDrafts = keptAt("bj.strategyDraft", ok);
export const planDrafts = keptAt("bj.bettingDraft", okPlan);
export const keepDraft = strategyDrafts.keep;
export const takeDraft = strategyDrafts.take;
// Both of them: a deliberate sign-out forgets whatever was kept.
export function dropDraft() {
  strategyDrafts.drop();
  planDrafts.drop();
}
