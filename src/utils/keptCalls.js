// A ledger bet or settle as plain data (#260), so it can be kept over a page reload (sessionStorage: this tab only, no token or code):
// { kind: "bet" | "settle", amount, requestId, roundId, newRound (bets), round (settle summary), at }.
const KEY = "bj.owed";
// The API forgets a requestId after 90 days, and an old bet sent again then would be charged again.
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

export const isFresh = (job) => Date.now() - job.at < MAX_AGE_MS;
export const payoutOf = (job) => (job?.kind === "settle" ? job.amount : 0);

// The calls of decided rounds, those with a settle (amount 0 included): the only ones worth keeping.
export function decided(jobs) {
  const rounds = new Set(jobs.filter((job) => job.kind === "settle").map((job) => job.roundId));
  return jobs.filter((job) => rounds.has(job.roundId));
}

const isText = (v) => typeof v === "string" && v !== "";
// The stored text may be damaged or edited: anything not shaped like a job is skipped.
const usable = (job) => (job?.kind === "settle" || (job?.kind === "bet" && typeof job.newRound === "boolean"))
  && Number.isFinite(job.amount) && job.amount >= 0 && isText(job.requestId) && (job.roundId === undefined || isText(job.roundId))
  && (job.round === undefined || typeof job.round === "object") && Number.isFinite(job.at) && isFresh(job);

// What was kept, by player: a Map of identity -> jobs in the order they are to be sent.
export function loadKept() {
  const kept = new Map();
  try {
    for (const [who, jobs] of Object.entries(JSON.parse(sessionStorage.getItem(KEY)) ?? {})) {
      const good = Array.isArray(jobs) ? jobs.filter(usable) : [];
      if (good.length) kept.set(who, good);
    }
  } catch { /* storage blocked or damaged: nothing was kept */ }
  return kept;
}

// The stored text as it is, null when there is none or storage is blocked: to see whether another page of this tab has written since.
export function keptText() {
  try { return sessionStorage.getItem(KEY); } catch { return null; }
}

let stopped = false;
// For a page about to be replaced (utils/restoredPage.js): what it holds is old, and must not go over what is stored.
export function stopSaving() { stopped = true; }

export function saveKept(kept) {
  if (stopped) return;
  try {
    if (kept.size) sessionStorage.setItem(KEY, JSON.stringify(Object.fromEntries(kept)));
    else sessionStorage.removeItem(KEY);
  } catch {
    // Not written (blocked or full): memory only. An older copy must go, or a reload would send calls already answered or refused.
    try { sessionStorage.removeItem(KEY); } catch { /* storage blocked */ }
  }
}
