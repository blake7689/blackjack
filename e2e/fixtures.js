import { test as base, expect } from '@playwright/test';
import { VEGAS } from './vegas.js';

const API = 'http://api.e2e.test/**';
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, content-type',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
  'Access-Control-Expose-Headers': 'Retry-After', // without it a cross-origin page cannot read the lockout time
};
const PLAYER = { userName: 'tester', email: 'tester@e2e.test', firstName: 'Test', lastName: 'Er' };
const hold = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// The one password the stubbed PUT and DELETE /player/me accept (BlackJackAPI#71); any other is "Incorrect password.".
export const ACCOUNT_PASSWORD = 'e2e-account-password';

export { VEGAS }; // the Vegas rules live in ./vegas.js (no Playwright import, so vitest can load them)

const V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const SHOE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}:\d+$/;
// A settle body as the app sends it: exactly the payout, the request id, the round's id (#238) and its summary for the history (#15).
export const settleBody = (payout) => ({ payout, requestId: expect.stringMatching(V4), roundId: expect.stringMatching(V4), round: expect.objectContaining({ v: 1, shoeId: expect.stringMatching(SHOE_ID), detail: expect.any(Object) }) });

// Stored rounds for the history (#15), newest first, a few per shoe: a split with a refused hand, three spots and twelve hands, a surrender, seven
// figure amounts (only in the newest four, so the net of any sample stays at the 1,234,567.50 the app must fit), both presets, one miss each. Dates count back from now, one round an hour.
export function sampleRounds(n, now = Date.now()) {
  const card = (i) => ['A♠', '10♥', '8♦', '6♣', 'K♠', '5♥'][i % 6];
  const hand = (spot, cards, result, d = [{ a: 'stand', want: 'hit', cell: 'h16v10' }]) => ({ spot, cards, stake: 10, insurance: 0, result, payout: 0, d });
  const shapes = [
    { spots: 1, stake: 10, payout: 20, dealerUp: 6, mistakeCost: 1.25, hands: [hand(0, ['10♠', '6♥'], 'Win')] },
    { spots: 3, stake: 120, payout: 45, dealerUp: 10, hands: Array.from({ length: 12 }, (_, i) => hand(Math.floor(i / 4), [0, 1, 2, 3, 4].map((c) => card(i + c)), ['Win', 'Lose', 'Push', 'Surrendered'][i % 4])) },
    { spots: 1, stake: 1234567.5, payout: 0, dealerUp: 11, hands: [hand(0, ['8♠', '8♥', '10♦'], 'Lose', [{ a: 'split', want: 'split', cell: 'p8v10' }, { a: 'stand', want: 'stand', cell: 'h18v10' }]), hand(0, ['8♦'], 'refused', [])] },
    { spots: 1, stake: 10, payout: 2469145, dealerUp: 2, hands: [hand(0, ['10♣', '5♦'], 'Surrendered', [{ a: 'surrender', want: 'surrender', cell: 'h15v10' }])] },
  ];
  return Array.from({ length: n }, (_, i) => {
    const { spots, hands, ...shape } = shapes[i % shapes.length];
    const [stake, payout] = i >= 4 && shape.stake + shape.payout > 1000 ? [10, 0] : [shape.stake, shape.payout];
    const count = (...results) => hands.filter((h) => results.includes(h.result)).length;
    const graded = hands.flatMap((h) => h.d);
    return {
      id: n - i, createdAt: new Date(now - i * 3_600_000).toISOString(), shoeId: `00000000-0000-4000-8000-000000000000:${Math.ceil((n - i) / 7)}`, preset: i % 5 === 4 ? 'Europe' : 'Vegas',
      spots, hands: hands.length, wins: count('Win'), losses: count('Lose', 'Surrendered'), pushes: count('Push'), blackjacks: 0, decisions: graded.length, misses: graded.filter((d) => d.a !== d.want).length,
      stake, payout, dealerUp: shape.dealerUp, mistakeCost: shape.mistakeCost ?? null, detail: { decks: 6, dealer: { cards: ['10♦', '9♣'], total: 19 }, hands, tc: 0 },
    };
  });
}

// GET /player/me/rounds and /rounds/stats over the stored rounds, as the API answers them (from, preset, keyset paging by id).
function history(rounds, url) {
  const q = url.searchParams;
  const found = rounds.filter((r) => (!q.get('from') || r.createdAt >= q.get('from')) && (!q.get('preset') || r.preset === q.get('preset')));
  if (!url.pathname.endsWith('/stats')) {
    const limit = Number(q.get('limit') ?? 50);
    const left = found.filter((r) => !q.get('before') || r.id < Number(q.get('before')));
    const items = left.slice(0, limit);
    return { items, nextBefore: left.length > limit ? items.at(-1).id : null };
  }
  const sum = (rows, key) => rows.reduce((total, r) => total + r[key], 0);
  const net = (rows) => Math.round((sum(rows, 'payout') - sum(rows, 'stake')) * 100) / 100;
  const days = [...new Set(found.map((r) => r.createdAt.slice(0, 10)))].sort();
  // #252: the further figures, as RoundService works them out. Pushes are skipped by the streak; a round without a dealerUp counts for no card.
  const nets = found.map((r) => net([r]));
  let streak = 0;
  const bestStreak = [...found].sort((a, b) => a.id - b.id).filter((r) => r.payout !== r.stake)
    .reduce((best, r) => Math.max(best, (streak = r.payout > r.stake ? streak + 1 : 0)), 0);
  const missed = found.filter((r) => r.misses > 0);
  const priced = missed.filter((r) => r.mistakeCost != null);
  const ups = [...new Set(found.map((r) => r.dealerUp).filter(Boolean))].sort((a, b) => a - b);
  return {
    rounds: found.length, ...Object.fromEntries(['hands', 'wins', 'losses', 'pushes', 'blackjacks', 'decisions', 'misses', 'stake'].map((k) => [k, sum(found, k)])), net: net(found),
    daily: days.map((date) => {
      const rows = found.filter((r) => r.createdAt.startsWith(date));
      return { date, rounds: rows.length, net: net(rows), decisions: sum(rows, 'decisions'), misses: sum(rows, 'misses') };
    }),
    biggestWin: Math.max(0, ...nets), biggestLoss: Math.max(0, ...nets.map((n) => -n)), bestStreak,
    mistakeCost: Math.round(sum(priced, 'mistakeCost') * 100) / 100, mistakeCostRounds: priced.length, missRounds: missed.length,
    dealer: ups.map((up) => {
      const rows = found.filter((r) => r.dealerUp === up);
      return { up, rounds: rows.length, stake: sum(rows, 'stake'), net: net(rows) };
    }),
  };
}

// #252: what PUT /player/me/betting-strategies/{id} and countRules refuse, as BettingStrategyDtos.cs and StrategyDtos.cs do.
const MOVE = /^(first|next|back|stay)$/;
const COUNT_RULE = '(?:(?:h(?:[5-9]|1[0-9]|20)|s(?:1[3-9]|20)|p(?:[2-9]|10|A))v(?:[2-9]|10|A)[gb](?:0|-?(?:[1-9]|1[0-9]|20))[HSDPR][hs]?|insg(?:0|-?(?:[1-9]|1[0-9]|20))I)';
export const COUNT_RULES = new RegExp(`^${COUNT_RULE}(,${COUNT_RULE}){0,39}$`);
const whole = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;
const bettingErrors = (b) => [
  !(typeof b.name === 'string' && b.name.trim() && b.name.length <= 40) && 'Name',
  !whole(b.unit, 1, 99999) && 'Unit',
  !(whole(b.maxBet, 1, 1000000) && b.maxBet >= b.unit) && 'MaxBet',
  !/^[1-9]\d{0,2}(,[1-9]\d{0,2}){0,9}$/.test(b.steps ?? '') && 'Steps',
  !MOVE.test(b.onWin ?? '') && 'OnWin',
  !MOVE.test(b.onLoss ?? '') && 'OnLoss',
  !/^(first|stay)$/.test(b.atEnd ?? '') && 'AtEnd',
  b.count != null && !/^\d{1,3}(,\d{1,3}){4}$/.test(b.count) && 'Count',
].filter(Boolean);
const invalid = (fields) => ({ status: 400, message: 'Validation failed.', errors: fields.map((field) => ({ field, errors: [`${field} is not valid.`] })) });

// As the API's UpdatedAt: a new one on every write, with 7 fraction digits, so a page that ran it through Date would no longer match (#256).
let ticks = 0;
const stamp = () => new Date().toISOString().replace('Z', `${String(++ticks).padStart(4, '0')}Z`);

// What one player's account stores. Two pages given the same one are two tabs (or devices) on one account (#256).
export function fakeAccount({ settings = { ...VEGAS, playTimeout: 250 }, strategies = [], bettingStrategies = [], simRuns = [] } = {}) {
  return {
    settings: { tableMessages: 'all', currency: 'USD', ...settings },
    strategies: new Map(strategies.map((s) => [s.id, { countRules: null, updatedAt: stamp(), ...s }])),
    plans: new Map(bettingStrategies.map((p) => [p.id, { count: null, updatedAt: stamp(), ...p }])),
    runs: new Map(simRuns.map((r) => [r.id, r])),
  };
}

// PUT of a strategy or betting strategy, as PlayerItems.UpsertAsync: [status, body]. With expectedUpdatedAt a row that has moved on or gone is
// left alone (409 with `reason` and `current`), unless it already holds what was sent (a retry whose first answer was lost).
function upsert(rows, id, fields, expected, full) {
  const stale = (reason, current) => [409, { status: 409, message: `This strategy was ${reason} in another tab or device.`, reason, current }];
  const row = rows.get(id);
  if (!row && expected != null) return stale('deleted', null);
  if (!row && rows.size >= 20) return [409, { status: 409, message: full }];
  if (row && expected != null && expected !== row.updatedAt) {
    return Object.entries(fields).every(([key, value]) => row[key] === value) ? [200, row] : stale('changed', row);
  }
  rows.set(id, { id, ...fields, updatedAt: stamp() });
  return [200, rows.get(id)];
}

const stubs = new WeakMap(); // page -> stub, so the auto fixture below can check it after the test

// Answers every API call the app makes. The deliberate holds live here, in the handler, not in the tests.
// Returns what the tests assert on: the ledger calls, the saved settings, requests that failed, endpoints nobody stubbed.
// PUT and DELETE /player/me follow the real API (BlackJackAPI#71): a changed username or email, and every delete, need ACCOUNT_PASSWORD, else 400
// { status, message, errors }. `profiles` records the PUT bodies, `deletes` the DELETE bodies and Content-Type. A good PUT is what GET /player/me answers next.
// deleteGate: a promise the DELETE answer waits for, so a spec can look at the dialog while the request is in flight.
// startCredits: the balance /player/me answers with. topUps: the replies to POST /ledger/topup, one per call, in order:
// { status: 200, credits } sets the balance; any other status sends { message } (and headers, e.g. Retry-After).
// loginError: { status, message } makes POST /auth/login fail with it (a sign-in refusal).
// reloginError: { status, message } makes only the 2nd and later logins fail (the sign-in after a password change, #171).
// Each login after the first answers with a new token ('e2e-token-2', ...); `requests` lists every call with its Authorization header.
// meFailures: how many GET /player/me calls answer 503 before it answers normally (a restore that gets no answer: the Error screen, #87).
// #196: settingsFailures: how many GET /player/me/settings calls answer 503 first; settingsGate: a promise every later answer to it waits for.
// settleRefusal: { status, message } makes POST /ledger/settle refuse (the balance does not move); once: only the first settle; gate: a promise the refusal waits for.
// A settle's requestId is applied once and its answer replayed, as the API does. settleLost: while it returns true, a settle is applied and its answer
// then lost on the way (#260).
// passwordGate: a promise the first PUT /player/me/password
// answer waits for; any further PUT answers 401, as the API does once the first change has revoked the token.
// account: fakeAccount() to share between pages; without one the page gets its own, made from settings / strategies / bettingStrategies / simRuns.
// `saves` records the body of every settings write (PUT: the whole object; PATCH: the changed keys, #256); `account.settings` is what is then stored.
// settings: what GET /player/me/settings answers with at first (the fastest Rate of Play by default, so a round runs quickly but the flights are real). Whatever is passed,
// the account's saved settings carry tableMessages "all" (every prompt shows at once, so the specs can wait on "Place your bets" and "Your move", L2-1) and currency "USD"
// (the "$10 chip" names do not depend on the runner's locale, L2-2) unless a spec sets its own.
// Round history (#15): a settle carrying a `round` stores one row (stake from the ledger), as the API does. `rounds`: rows already stored, newest first
// (sampleRounds). roundsFailures: how many history reads answer 503 first. `history` records each read's query.
// strategies: the saved strategies (#3) GET answers with, in name order; PUT and DELETE change them. `strategyPuts` ({ id, body }) and `strategyDeletes` (ids) record them.
// bettingStrategies: the saved betting strategies (#252); PUT and DELETE change them, with the API's validation and its cap of 20.
// `bettingPuts` ({ id, body }) and `bettingDeletes` (ids) record them. Both PUTs honour expectedUpdatedAt (#256, `upsert`).
// simRuns: the saved simulator runs (#3), newest first; PUT creates, PATCH renames or pins (404 when gone), DELETE removes.
// `runPuts` and `runPatches` ({ id, body }) and `runDeletes` (ids) record them.
export async function stubApi(page, { loginDelayMs = 0, loginError = null, reloginError = null, meDelayMs = 0, meFailures = 0, startCredits = 1000, topUps = [], deleteGate = null, settingsFailures = 0, settingsGate = null, settleRefusal = null, settleLost = null, passwordGate = null, settings = { ...VEGAS, playTimeout: 250 }, rounds = [], roundsFailures = 0, strategies = [], bettingStrategies = [], simRuns = [], account = fakeAccount({ settings, strategies, bettingStrategies, simRuns }) } = {}) {
  let credits = startCredits;
  const stored = [...rounds];
  const { strategies: saved, plans, runs } = account;
  let openStake = 0;
  const settled = new Map(); // requestId -> its answer
  let roundsFailuresLeft = roundsFailures;
  let meFailuresLeft = meFailures;
  let settingsFailuresLeft = settingsFailures;
  const replies = [...topUps];
  const stub = { bets: [], settles: [], topups: [], saves: [], logins: [], passwords: [], profiles: [], deletes: [], requests: [], failed: [], unknown: [], history: [], strategyPuts: [], strategyDeletes: [], bettingPuts: [], bettingDeletes: [], runPuts: [], runPatches: [], runDeletes: [], account };
  let profile = { ...PLAYER };
  stubs.set(page, stub);
  page.on('requestfailed', (r) => { if (r.url().startsWith('http://api.e2e.test')) stub.failed.push(`${r.method()} ${r.url()} ${r.failure()?.errorText}`); });

  await page.route(API, async (route) => {
    const req = route.request();
    const json = (body, status = 200) => route.fulfill({ status, headers: CORS, contentType: 'application/json', body: JSON.stringify(body) });
    // The API's re-auth answer: null when the password is right.
    const refusal = (message, password, missing) => (password === ACCOUNT_PASSWORD ? null : json({ status: 400, message, errors: [password ? 'Incorrect password.' : missing] }, 400));
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS }); // CORS preflight (Authorization / Content-Type)
    const endpoint = `${req.method()} ${new URL(req.url()).pathname.replace(/^\/api/, '')}`;
    stub.requests.push({ endpoint, auth: req.headers().authorization });
    const [, verb, id] = /^(PUT|DELETE) \/player\/me\/strategies\/([^/]+)$/.exec(endpoint) ?? [];
    if (verb === 'PUT') {
      const body = req.postDataJSON();
      stub.strategyPuts.push({ id, body });
      if (body.countRules != null && body.countRules !== '' && !(body.countRules.length <= 500 && COUNT_RULES.test(body.countRules))) return json(invalid(['CountRules']), 400);
      const { expectedUpdatedAt, ...fields } = body; // a PUT without countRules clears them
      const [status, answer] = upsert(saved, id, { ...fields, betRamp: fields.betRamp ?? null, countRules: fields.countRules ?? null }, expectedUpdatedAt, 'You can save at most 20 strategies.');
      return json(answer, status);
    }
    if (verb === 'DELETE') {
      stub.strategyDeletes.push(id);
      return saved.delete(id) ? route.fulfill({ status: 204, headers: CORS }) : json({ message: 'Not found' }, 404);
    }
    const [, planVerb, planId] = /^(PUT|DELETE) \/player\/me\/betting-strategies\/([^/]+)$/.exec(endpoint) ?? [];
    if (planVerb === 'PUT') {
      const body = req.postDataJSON();
      stub.bettingPuts.push({ id: planId, body });
      if (planId === '00000000-0000-0000-0000-000000000000') return json({ status: 400, message: "Id can't be empty." }, 400);
      const errors = bettingErrors(body);
      if (errors.length) return json(invalid(errors), 400);
      const { expectedUpdatedAt, ...fields } = body;
      const [status, answer] = upsert(plans, planId, { ...fields, count: fields.count ?? null }, expectedUpdatedAt, 'You can save at most 20 betting strategies.');
      return json(answer, status);
    }
    if (planVerb === 'DELETE') {
      stub.bettingDeletes.push(planId);
      return plans.delete(planId) ? route.fulfill({ status: 204, headers: CORS }) : json({ status: 404, message: 'Not found.' }, 404);
    }
    const [, runVerb, runId] = /^(PUT|PATCH|DELETE) \/player\/me\/simruns\/([^/]+)$/.exec(endpoint) ?? [];
    if (runVerb === 'PATCH') {
      const { name, pinned } = req.postDataJSON();
      stub.runPatches.push({ id: runId, body: req.postDataJSON() });
      if ((name == null && pinned == null) || (name != null && !name.trim())) return json(invalid(['Name']), 400);
      if (!runs.has(runId)) return json({ status: 404, message: 'Not found.' }, 404);
      runs.set(runId, { ...runs.get(runId), ...(name != null && { name }), ...(pinned != null && { pinned }) });
      return json(runs.get(runId));
    }
    if (runVerb === 'PUT') {
      const body = req.postDataJSON();
      stub.runPuts.push({ id: runId, body });
      runs.set(runId, { id: runId, ...body, createdAt: runs.get(runId)?.createdAt ?? new Date().toISOString() });
      return json(runs.get(runId));
    }
    if (runVerb === 'DELETE') {
      stub.runDeletes.push(runId);
      return runs.delete(runId) ? route.fulfill({ status: 204, headers: CORS }) : json({ message: 'Not found' }, 404);
    }
    switch (endpoint) {
      case 'GET /player/me/simruns':
        return json([...runs.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
      case 'GET /player/me/betting-strategies':
        return json([...plans.values()].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)));
      case 'GET /player/me/strategies':
        return json([...saved.values()].sort((a, b) => a.name.localeCompare(b.name)));
      case 'POST /auth/login': {
        await hold(loginDelayMs);
        stub.logins.push(req.postDataJSON());
        const n = stub.logins.length;
        const error = n > 1 && reloginError ? reloginError : loginError;
        if (error) return json({ message: error.message }, error.status);
        return json({ accessToken: n > 1 ? `e2e-token-${n}` : 'e2e-token' });
      }
      case 'PUT /player/me/password':
        stub.passwords.push(req.postDataJSON());
        if (passwordGate) {
          if (stub.passwords.length > 1) return json({ message: 'Unauthorized' }, 401);
          await passwordGate;
        }
        return route.fulfill({ status: 204, headers: CORS });
      case 'GET /player/me':
        await hold(meDelayMs);
        if (meFailuresLeft-- > 0) return json({ message: 'e2e stub: the API is unavailable' }, 503);
        return json({ ...profile, credits });
      case 'PUT /player/me': {
        const body = req.postDataJSON();
        stub.profiles.push(body);
        const [userName, email] = [body.userName.trim(), body.email.trim()];
        if (userName !== profile.userName || email !== profile.email) {
          const refused = refusal('Profile update failed.', body.currentPassword, 'Enter your current password to change your username or email.');
          if (refused) return refused;
        }
        profile = { userName, email, firstName: body.firstName, lastName: body.lastName };
        return json({ ...profile, credits });
      }
      case 'DELETE /player/me': {
        const body = req.postDataJSON();
        stub.deletes.push({ body, contentType: req.headers()['content-type'] });
        await deleteGate;
        return refusal('Account deletion failed.', body?.currentPassword, 'Enter your current password to delete your account.') ?? route.fulfill({ status: 204, headers: CORS });
      }
      case 'GET /player/me/settings':
        if (settingsFailuresLeft-- > 0) return json({ message: 'e2e stub: the settings are unavailable' }, 503);
        await settingsGate;
        return json(account.settings);
      case 'PUT /player/me/settings':
      case 'PATCH /player/me/settings': {
        const body = req.postDataJSON();
        stub.saves.push(body);
        account.settings = req.method() === 'PATCH' ? { ...account.settings, ...body } : body;
        return route.fulfill({ status: 204, headers: CORS });
      }
      case 'POST /ledger/bet': {
        const body = req.postDataJSON();
        stub.bets.push(body);
        credits -= body.amount;
        openStake = (body.newRound ? 0 : openStake) + body.amount;
        return json({ credits });
      }
      case 'POST /ledger/settle': {
        const body = req.postDataJSON();
        stub.settles.push(body);
        if (settleRefusal && !(settleRefusal.once && stub.settles.length > 1)) {
          await settleRefusal.gate;
          return json({ message: settleRefusal.message }, settleRefusal.status);
        }
        if (!settled.has(body.requestId)) {
          credits += body.payout;
          if (body.round) {
            const { v: _v, ...round } = body.round;
            stored.unshift({ ...round, id: (stored[0]?.id ?? 0) + 1, createdAt: new Date().toISOString(), stake: openStake, payout: body.payout });
          }
          openStake = 0;
          settled.set(body.requestId, { credits });
        }
        if (settleLost?.()) return route.abort();
        return json(settled.get(body.requestId));
      }
      case 'GET /player/me/rounds':
      case 'GET /player/me/rounds/stats': {
        const url = new URL(req.url());
        stub.history.push({ endpoint, ...Object.fromEntries(url.searchParams) });
        if (roundsFailuresLeft-- > 0) return json({ message: 'e2e stub: the history is unavailable' }, 503);
        return json(history(stored, url));
      }
      case 'POST /ledger/topup': {
        const reply = replies.shift();
        if (!reply) { stub.unknown.push(endpoint); return json({ message: 'e2e stub has no more top-up replies' }, 501); }
        stub.topups.push(req.postDataJSON());
        if (reply.status === 200) {
          credits = reply.credits;
          return json({ credits });
        }
        return route.fulfill({ status: reply.status, headers: { ...CORS, ...reply.headers }, contentType: 'application/json', body: JSON.stringify({ message: reply.message }) });
      }
      default:
        stub.unknown.push(endpoint);
        return json({ message: `e2e stub has no ${endpoint}` }, 501);
    }
  });
  return stub;
}

// mulberry32: the same Math.random sequence for a given seed. Installed before the app loads.
export async function seedRandom(page, seed) {
  await page.addInitScript((s) => {
    let a = s;
    Math.random = () => {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }, seed);
}

// Fills in the login form and submits it. No waits: the cold-start tests use it alone.
export async function submitLogin(page) {
  await page.goto('/');
  await page.getByRole('link', { name: 'Log in' }).click();
  await page.getByPlaceholder('Username or Email').fill('tester');
  await page.getByPlaceholder('Password').fill('not-a-real-password');
  await page.getByRole('button', { name: 'Log in', exact: true }).click();
}

// Signs in and sits at the table: a signed-in player lands on it (DESIGN section 8), once the settings have loaded (each settings load builds a shoe: seed 183, see smoke.spec.js).
export async function login(page) {
  const settingsLoaded = page.waitForResponse('**/player/me/settings');
  await submitLogin(page);
  await (await settingsLoaded).finished();
  // idle, before the deal. The table opens with its shuffle (#83: 4.5 s at Normal speed, 1.5 s on the fixture's fastest), the line says Shuffling until it is over.
  await page.locator('.felt').dispatchEvent('click'); // a tap on the felt skips the opening shuffle (#83), so no test pays its 1.5 s on a slow CI runner
  await expect(page.getByText(/^(Place your bets|Out of credits)$/)).toBeVisible({ timeout: 15_000 }); // a table with no credits says Out of credits (L1-18)
}

export const openTable = login;

// Bets a chip the way a player does (#82): pick it in the rack, then tap the bet circle (the circle bets the selected chip).
export async function placeBet(page, chip = 10) {
  await page.getByRole('button', { name: `$${chip} chip`, exact: true }).click();
  await page.getByRole('button', { name: /^Bet spot 1,/ }).click();
}

// Any endpoint the stub does not know fails the test (the 501 alone could be swallowed by the app).
export const test = base.extend({
  noUnknownEndpoints: [async ({ page }, use) => {
    await use();
    expect(stubs.get(page)?.unknown ?? []).toEqual([]);
  }, { auto: true }],
});
export { expect };
