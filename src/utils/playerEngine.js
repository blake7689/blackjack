import { apiGet, apiPost, apiPut, apiPatch, apiDelete, getToken, setToken, clearToken, swapToken, COLD_START_TIMEOUT_MS } from "./api";
import { dropDraft } from "./strategy/savedDraft";
import { cleanPlan, validPlan } from "./strategy/betting";

// The API's /api/player/me profile; it never includes a password or a player id. //
export function normalizePlayer(profile) {
  return {
    userName: profile.userName,
    email: profile.email,
    firstName: profile.firstName ?? "",
    lastName: profile.lastName ?? "",
    credits: Number(profile.credits),
  };
}

// The default 10 s suits a balance reload inside the serial ledger queue; sign-in and the session restore pass a long one.
export async function getMe(timeout) {
  return normalizePlayer(await apiGet("/player/me", timeout));
}

async function signInWith(url, body) {
  const { accessToken } = await apiPost(url, body, COLD_START_TIMEOUT_MS);
  setToken(accessToken);
  try {
    return await getMe(COLD_START_TIMEOUT_MS);
  } catch (err) {
    clearToken(); // a failed sign-in must leave no session to restore (#212)
    err.accepted = true; // the server took the sign-in itself, so a new account exists (#256)
    throw err;
  }
}

export const loginPlayer = ({ usernameOrEmail, password }) => signInWith("/auth/login", { usernameOrEmail, password });

// The server sets the starting balance; signup never sends one.
export const registerPlayer = ({ userName, email, password, firstName, lastName }) =>
  signInWith("/auth/register", { userName, email, password, firstName: firstName || null, lastName: lastName || null });

// currentPassword is needed only to change the username or email (BlackJackAPI#71); without one the field is not sent.
// A write to the account or the settings waits out a cold API: the server makes the change even when nobody waits for its answer (#238).
export async function updateProfile({ userName, email, firstName, lastName, currentPassword }) {
  return normalizePlayer(await apiPut("/player/me", { userName, email, firstName: firstName || null, lastName: lastName || null, currentPassword: currentPassword || undefined }, false, COLD_START_TIMEOUT_MS));
}

// The API revokes the token on a password change (#171), so sign in again at once with the new password and keep the
// new token, holding every other request meanwhile. The password is only in this call's arguments. Resolves true when
// that sign-in failed (the token is cleared; the caller signs out). When the change's own answer was lost it may have been made all the same (#238):
// the sign-in then tells, and if it fails too the change's error stands and the session is left as it was.
export const changePassword = (currentPassword, newPassword, userName) => swapToken(async () => {
  let lost;
  await apiPut("/player/me/password", { currentPassword, newPassword }, true, COLD_START_TIMEOUT_MS).catch((err) => {
    if (err.status < 500) throw err;
    lost = err;
  });
  if (!getToken()) return false; // signed out while the change was in flight: stay signed out
  try {
    const { accessToken } = await apiPost("/auth/login", { usernameOrEmail: userName, password: newPassword }, COLD_START_TIMEOUT_MS, true);
    if (getToken()) setToken(accessToken); // signed out during the login: store nothing (#212)
    return false;
  } catch {
    if (!getToken()) return false;
    if (lost) throw lost;
    clearToken();
    return true;
  }
});

// The caller drops the token, and only if the same session is still signed in (#212).
export const deleteMe = (currentPassword) => apiDelete("/player/me", { currentPassword }, COLD_START_TIMEOUT_MS);

// A deliberate sign-out (log out, account delete) also forgets the kept strategy drafts; an expired session does not (savedDraft.js).
export const logoutPlayer = () => {
  clearToken();
  dropDraft();
};

// Ledger (ADR-0003): the server owns the balance and answers with it. //
// Game settings saved on the server (#36): one flat object, or {} when none are saved.
export const getSettings = (timeout) => apiGet("/player/me/settings", timeout);
export const saveSettings = (settings) => apiPut("/player/me/settings", settings, false, COLD_START_TIMEOUT_MS);
// Only the changed keys (#256), so what another tab or device saved meanwhile stays.
export const patchSettings = (changes) => apiPatch("/player/me/settings", changes, COLD_START_TIMEOUT_MS);

// A list that may be the first thing asked of a cold API.
async function getArray(url) {
  const list = await apiGet(url, COLD_START_TIMEOUT_MS);
  if (!Array.isArray(list)) throw new Error("Unexpected answer from the server");
  return list;
}

// The player's own strategies (#3): PUT creates or replaces (the client makes the id).
export const getStrategies = () => getArray("/player/me/strategies");
// A write may be the first call after the API has gone cold, so it waits that out.
export const saveStrategy = ({ id, ...strategy }) => apiPut(`/player/me/strategies/${id}`, strategy, false, COLD_START_TIMEOUT_MS);
export const deleteStrategy = (id) => apiDelete(`/player/me/strategies/${id}`, undefined, COLD_START_TIMEOUT_MS);

// The player's own betting strategies (#252), like the strategies above. A row the app could not bet by is left out.
// `updatedAt` is kept as the exact string sent (never through Date): a save names the version it changes by it (#256).
export const toPlan = (plan) => ({ id: plan.id, ...cleanPlan(plan), ...(typeof plan.updatedAt === "string" && { updatedAt: plan.updatedAt }) });
export const getBettingStrategies = async () => (await getArray("/player/me/betting-strategies"))
  .filter((plan) => typeof plan?.id === "string" && validPlan(plan))
  .map(toPlan);
export const saveBettingStrategy = ({ id, ...plan }) => apiPut(`/player/me/betting-strategies/${id}`, plan, false, COLD_START_TIMEOUT_MS);
export const deleteBettingStrategy = (id) => apiDelete(`/player/me/betting-strategies/${id}`, undefined, COLD_START_TIMEOUT_MS);

// Saved simulator runs (#3), newest first. PUT creates (the client makes the id) and PATCH renames or pins (#256); at 50 the server
// drops the oldest unpinned one. A write may be the first call after the API has gone cold, so it waits that out too.
// The page prints a row's id, name and date as they are (`params` and `summary` go through their cleaners), so anything but a string stops here.
const text = (v) => (typeof v === "string" ? v : "");
export const getSimRuns = async () => (await getArray("/player/me/simruns"))
  .filter((run) => typeof run?.id === "string")
  .map((run) => ({ ...run, name: text(run.name), createdAt: text(run.createdAt) }));
export const saveSimRun = (id, { name, pinned, params, summary }) => apiPut(`/player/me/simruns/${id}`, { name, pinned, params, summary }, false, COLD_START_TIMEOUT_MS);
export const patchSimRun = (id, changes) => apiPatch(`/player/me/simruns/${id}`, changes, COLD_START_TIMEOUT_MS);
export const deleteSimRun = (id) => apiDelete(`/player/me/simruns/${id}`, undefined, COLD_START_TIMEOUT_MS);

// requestId makes a call safe to repeat: the server applies a given id once and replays its answer.
// roundId is the same on every bet of a round and on its settle: the server keeps that round's stake apart from another tab's (#238).
export const placeBet = (amount, newRound, requestId, roundId) => apiPost("/ledger/bet", { amount, newRound, requestId, roundId });
// `round` is the round's optional summary for the history (#15): the server settles the same without it, and an undefined one is not sent.
export const settleRound = (payout, requestId, round, roundId) => apiPost("/ledger/settle", { payout, requestId, round, roundId });
export const topUp = (code, requestId) => apiPost("/ledger/topup", { code, requestId });

// Round history (#15). The player may open the Analytics page on a cold API, so these wait it out. An answer without its list is a failure.
const query = (params) => {
  const search = new URLSearchParams(Object.entries(params).filter(([, value]) => value)).toString();
  return search ? `?${search}` : "";
};
async function getListed(url, key) {
  const body = await apiGet(url, COLD_START_TIMEOUT_MS);
  if (!Array.isArray(body?.[key])) throw new Error("Unexpected answer from the server");
  return body;
}
export const getRounds = (params) => getListed(`/player/me/rounds${query(params)}`, "items");
export const getRoundStats = (params) => getListed(`/player/me/rounds/stats${query(params)}`, "daily");

// Where the Session range starts, by the server's clock: the createdAt of this sign-in's oldest round (its shoeIds are `<key>:<n>`), null before one.
// It pages through the whole history (100 a page, newest first), since rounds from another device may sit between this sign-in's; a page with none of
// them is no reason to stop. Past 10 pages it goes on only while the last page still held one, so a long sitting is reached in full (History has no
// limit, #252), and only while the cursor still moves down, so a bad answer cannot loop for ever. shortcut: rounds of this sign-in lying behind
// 1,000 of another device's are not found; a session filter in the API would be exact.
// The oldest round of a sign-in never changes, so a start found by a whole search is kept: every section opened and every filter changed asks (#238).
let found = {};
export async function getSessionStart(key, stale) {
  if (found.key === key) return found.start;
  let start = null;
  let before;
  let mine;
  let older = true;
  for (let page = 0; page === 0 || (before && !stale() && (page < 10 || (mine && older))); page += 1) {
    const { items, nextBefore } = await getRounds({ limit: 100, before });
    mine = items.findLast((round) => round.shoeId?.startsWith(`${key}:`));
    start = mine?.createdAt ?? start;
    older = !(nextBefore >= before);
    before = nextBefore;
  }
  if (start && !stale()) found = { key, start };
  return start;
}

// The latest rounds, newest first: at most 10 pages of 100. `more` = older ones exist. `stale()` stops the paging once nobody wants the answer.
export async function getRecentRounds(filters, stale) {
  const items = [];
  let before;
  for (let page = 0; page === 0 || (page < 10 && before && !stale()); page += 1) {
    const answer = await getRounds({ ...filters, limit: 100, before });
    items.push(...answer.items);
    before = answer.nextBefore;
  }
  return { items, more: !!before };
}
