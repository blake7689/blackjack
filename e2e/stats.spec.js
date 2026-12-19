import { test, expect, stubApi, seedRandom, login, placeBet, sampleRounds, settleBody, VEGAS } from './fixtures';

// Analytics (#15) at /stats, over the stubbed history API (e2e/fixtures.js).

const section = (page, name) => page.getByRole('button', { name: new RegExp(`^${name}`) });
const tile = (page, label) => page.locator('.tile', { has: page.locator('dt', { hasText: label }) }).locator('dd');

async function openAnalytics(page) {
  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  await page.getByRole('navigation', { name: 'Menu' }).getByRole('button', { name: 'Analytics' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Analytics' })).toBeVisible();
}

async function start(page, stub = {}) {
  const api = await stubApi(page, stub);
  await login(page);
  await openAnalytics(page);
  return api;
}

test('a played round is sent with its summary and shows in Overview, History and Strategy; Table goes back (#15)', async ({ page }) => {
  const api = await stubApi(page);
  await seedRandom(page, 183); // the smoke test's deal: 14 against a 6. Hit is a miss (basic stands), Stay on 19 is right
  await login(page);
  await placeBet(page);
  await page.getByRole('button', { name: 'Deal', exact: true }).click();
  await page.getByRole('button', { name: 'Hit', exact: true }).click({ timeout: 15_000 });
  await expect(page.getByRole('img', { name: '5 of hearts' })).toBeVisible();
  await page.getByRole('button', { name: 'Stay', exact: true }).click({ timeout: 15_000 });
  await expect(page.getByRole('button', { name: 'Next hand' })).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => api.settles.length).toBe(1);
  expect(api.settles).toEqual([settleBody(10)]);
  expect(api.settles[0].round).toMatchObject({ preset: 'Vegas', spots: 1, hands: 1, pushes: 1, decisions: 2, misses: 1 });
  expect(api.settles[0].round).not.toHaveProperty('shoeSeq');

  await openAnalytics(page);
  expect(api.history).toEqual([]); // closed sections fetch nothing
  await section(page, 'Overview').click();
  await expect(tile(page, 'Rounds')).toHaveText('1');
  await expect(tile(page, 'Net')).toHaveText('$0');
  await expect(tile(page, 'Accuracy')).toHaveText('50%');
  expect(api.history.map((r) => r.endpoint)).toEqual(['GET /player/me/rounds/stats']);

  await section(page, 'History').click();
  await expect(page.locator('.rnd-cards')).toHaveText(/^K♦ 4♣ 5♥ vs 6♣ J♥/);
  await expect(page.locator('.shoe-sum')).toContainText('6 decks');
  await page.locator('.rnd-h').click();
  await expect(page.locator('.rnd-hand li')).toHaveText(['Hit — wanted Stand', '✓ Stand']);

  await section(page, 'Strategy').click();
  await expect(page.locator('.misses li')).toHaveText(['Hard 14 vs 6 · hit 1× · wanted Stand · ≈ −19¢ each']);

  await page.getByLabel('Range').selectOption('session'); // found by this sign-in's shoeId, not by the device's clock
  await expect(page.locator('.misses li')).toHaveCount(1);
  expect(api.history.at(-1).from).toBeTruthy();

  await page.getByRole('button', { name: 'Table', exact: true }).click();
  await expect(page).toHaveURL(/\/game$/);
  await expect(page.getByRole('button', { name: 'Next hand' })).toBeVisible(); // the round is still there
});

test('History pages 50 rounds at a time, grouped by shoe, and Load more adds the rest (#15)', async ({ page }) => {
  const api = await start(page, { rounds: sampleRounds(60) });
  await section(page, 'History').click();
  await expect(page.locator('.rnd')).toHaveCount(50);
  await expect(page.locator('.shoe-grp').first().locator('h3')).not.toBeEmpty();
  await expect(page.getByText('so far (more of this shoe may follow)')).toHaveCount(1);
  await page.getByRole('button', { name: 'Load more' }).click();
  await expect(page.locator('.rnd')).toHaveCount(60);
  await expect(page.getByRole('button', { name: 'Load more' })).toHaveCount(0);
  await expect(page.getByText('so far (more of this shoe may follow)')).toHaveCount(0);
  expect(api.history.map(({ limit, before }) => [limit, before])).toEqual([['50', undefined], ['50', '11']]);
});

test('the rules and range filters scope the open section (#15)', async ({ page }) => {
  const rounds = sampleRounds(10);
  rounds.slice(6).forEach((r) => { r.createdAt = new Date(Date.now() - 40 * 86_400_000).toISOString(); });
  const api = await start(page, { rounds });
  await section(page, 'History').click();
  await expect(page.locator('.rnd')).toHaveCount(10);
  await page.getByLabel('Rules').selectOption('Europe');
  await expect(page.locator('.rnd')).toHaveCount(2);
  await page.getByLabel('Rules').selectOption('');
  await page.getByLabel('Range').selectOption('30');
  await expect(page.locator('.rnd')).toHaveCount(6);
  await page.getByLabel('Range').selectOption('session'); // no sample round is this sign-in's
  await expect(page.getByText('Play a few rounds to see your stats')).toBeVisible();
  expect(api.history.at(-1)).toEqual({ endpoint: 'GET /player/me/rounds', limit: '100' }); // only the lookup
});

test('a four-figure net stays inside its tile at 320 px (#15)', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  const [round] = sampleRounds(1);
  await start(page, { rounds: [{ ...round, stake: 10, payout: 1260 }] });
  await section(page, 'Overview').click();
  await expect(tile(page, 'Net')).toHaveText('+$1,250');
  const { needs, has } = await tile(page, 'Net').evaluate((el) => ({ needs: el.scrollWidth, has: el.clientWidth }));
  expect(needs, `the amount needs ${needs} px, the tile has ${has}`).toBeLessThanOrEqual(has);
});

test('a failed load says so, and Try again loads it (#15)', async ({ page }) => {
  await start(page, { rounds: sampleRounds(2), roundsFailures: 1 });
  await section(page, 'History').click();
  await expect(page.getByRole('alert')).toHaveText("Couldn't load your stats.");
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.locator('.rnd')).toHaveCount(2);
});

test('charts read by pointing or tapping and from the keyboard, and have a table view (#15)', async ({ page, hasTouch }) => {
  await start(page, { rounds: sampleRounds(8) });
  await section(page, 'Overview').click();
  const line = page.getByRole('slider', { name: 'Net by day' });
  const tip = page.locator('.ln-plot .viz-tip');
  await expect(tip).toHaveCount(0);
  await line[hasTouch ? 'tap' : 'hover']({ position: { x: 1, y: 40 } });
  await expect(tip).toContainText('Start');
  await line.focus();
  await page.keyboard.press('End');
  await expect(tip).not.toContainText('Start');
  await page.keyboard.press('Home');
  await expect(tip).toHaveText('$0 Start');
  await page.keyboard.press('Escape');
  await expect(tip).toHaveCount(0);

  const bar = page.locator('.bars li').first();
  await expect(bar.locator('.viz-tip')).toBeHidden();
  await bar[hasTouch ? 'tap' : 'hover']();
  await expect(bar.locator('.viz-tip')).toHaveText(/^\d+ of \d+ hands$/);

  const table = page.getByRole('region', { name: 'Net by day, as a table' });
  await expect(table).toBeHidden();
  await page.locator('.viz-table summary').first().click();
  await expect(table).toBeVisible();
  await expect(table.getByRole('row').nth(1)).toContainText('Start');
});

test('the strategy picker on /stats saves the setting (#15)', async ({ page }) => {
  const api = await start(page);
  await section(page, 'Strategy').click();
  const deviations = page.getByRole('radio', { name: 'Basic + deviations' });
  await deviations.click();
  await expect(deviations).toBeChecked();
  await expect.poll(() => api.saves.at(-1)?.strategyId).toBe('basic-dev');
});

test('a deep link opens its section after a reload, and a visitor is asked to log in (#15)', async ({ page }) => {
  await stubApi(page, { rounds: sampleRounds(3), settings: { ...VEGAS, playTimeout: 250 } });
  await login(page);
  await page.goto('/stats#history');
  await expect(section(page, 'History')).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('.rnd')).toHaveCount(3);
  await expect(page).toHaveURL(/\/stats#history$/); // the restored session stays on the page

  await page.evaluate(() => sessionStorage.clear());
  await page.reload();
  await expect(page.getByText('Please log in to see your stats.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Log in' })).toBeVisible();
});
