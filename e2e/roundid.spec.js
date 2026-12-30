import { test, expect, stubApi, seedRandom, login, placeBet } from './fixtures';

// #238: every bet and settle of a round carries one roundId; a retry resends the same body; the API's new refusal invents no money.
// Seed 262 (split.spec.js): a pair of fours against a 7 up, no offers.
async function dealAt262(page, options) {
  const api = await stubApi(page, options);
  await seedRandom(page, 262);
  await login(page);
  await placeBet(page);
  return api;
}

const V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const deal = (page) => page.getByRole('button', { name: 'Deal', exact: true }).click();
const press = (page, name) => page.getByRole('button', { name }).click({ timeout: 15_000 }); // dimmed (aria-disabled) while cards fly
const nextHand = (page) => page.getByRole('button', { name: 'Next hand' }).click({ timeout: 30_000 });

test('a split and a double share the round id with the settle, and the next round has a new one (#238)', async ({ page }) => {
  const api = await dealAt262(page);
  await deal(page);
  await press(page, 'Split');
  await press(page, 'Double'); // the first hand (4 + king)
  await press(page, 'Stand');
  await nextHand(page);
  await expect.poll(() => api.settles.length).toBe(1);
  await expect(page.getByText('Place your bets', { exact: true })).toBeVisible();
  await placeBet(page);
  await deal(page);
  await expect.poll(() => api.bets.length).toBe(4);

  const [opening, split, double, second] = api.bets;
  expect(opening.roundId).toMatch(V4);
  expect([split.roundId, double.roundId, api.settles[0].roundId]).toEqual([opening.roundId, opening.roundId, opening.roundId]);
  expect(second.roundId).toMatch(V4);
  expect(second.roundId).not.toBe(opening.roundId);
  expect(new Set([...api.bets, ...api.settles].map((b) => b.requestId)).size).toBe(5);
});

test('a settle that gets no answer is retried with the very same body (#238)', async ({ page }) => {
  await dealAt262(page);
  const bodies = [];
  await page.route('http://api.e2e.test/**/ledger/settle', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback(); // the preflight
    bodies.push(route.request().postData());
    if (bodies.length > 1) return route.fallback();
    return route.fulfill({ status: 503, headers: { 'Access-Control-Allow-Origin': '*' }, contentType: 'application/json', body: '{}' });
  });
  await deal(page);
  await press(page, 'Stand');
  await expect.poll(() => bodies.length, { timeout: 30_000 }).toBe(2);
  expect(bodies[1]).toBe(bodies[0]);
  expect(JSON.parse(bodies[0]).roundId).toMatch(V4);
  await expect(page.locator('#bal')).toHaveText('$990'); // 14 against 17: lost
});

test('"That round is already settled." on the settle: said once, not retried, and the balance is the server\'s (#238)', async ({ page }) => {
  const api = await dealAt262(page, { settleRefusal: { status: 400, message: 'That round is already settled.' } });
  await deal(page);
  await press(page, 'Split');
  await press(page, 'Double');
  await press(page, 'Stand');
  await nextHand(page);
  await expect.poll(() => api.settles.length).toBe(1);
  // the stub refuses, so its balance stays at 1000 less the three stakes, whatever the hands made
  if (api.settles[0].payout > 0) await expect(page.getByText(/^The server refused your .* payout; it was not paid\.$/)).toBeVisible();
  await expect(page.locator('#bal')).toHaveText('$970'); // no phantom payout on screen
  expect(api.settles).toHaveLength(1);
});
