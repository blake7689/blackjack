import { test, expect, stubApi, seedRandom, login, placeBet, VEGAS } from './fixtures';
import { expectNoSeriousA11y } from './a11y';

// Strategy help (#3): the tip line, Coach's ring and Check's miss, in a real browser. Seeds as in smoke.spec.js (Vegas, 6 decks, H17, US peek):
//   183: king of diamonds + 4 of clubs (14) against a 6; Hit draws the 5 of hearts (19); the dealer makes 19 (a push).
//   207: 10 of clubs + 6 of diamonds (16) against an ace, a dealer blackjack: insurance is offered.
const btn = (page, name) => page.getByRole('button', { name, exact: true });
const line = (page) => page.locator('.tip-line .tip-text');
const height = async (locator) => (await locator.boundingBox())?.height ?? 0;

async function sit(page, help, { seed = 183, ...settings } = {}) {
  const api = await stubApi(page, { settings: { ...VEGAS, playTimeout: 250, strategyHelp: help, ...settings } });
  await seedRandom(page, seed);
  await login(page);
  return api;
}

async function deal(page) {
  await placeBet(page);
  await btn(page, 'Deal').click();
}

async function nextHand(page) {
  await expect(btn(page, 'Next hand')).toBeEnabled({ timeout: 30_000 });
  await btn(page, 'Next hand').click();
  await expect(page.getByText('Place your bets', { exact: true })).toBeVisible();
}

test('Strategy help is off until picked in Settings; saved, it brings the line to the table (#3)', async ({ page }) => {
  const api = await sit(page, 'off');
  await expect(page.locator('.tip-line')).toBeEmpty();
  expect(await height(page.locator('.tip-line'))).toBe(0);

  await btn(page, 'Settings').click();
  await page.getByRole('button', { name: /^Gameplay/ }).click();
  await page.getByRole('radiogroup', { name: 'Strategy help' }).getByRole('radio', { name: 'Coach' }).click();
  await page.getByRole('radiogroup', { name: 'Strategy', exact: true }).getByRole('radio', { name: 'Basic + deviations' }).click();
  await expectNoSeriousA11y(page, 'settings, Gameplay with Strategy help');
  await btn(page, 'Save changes').click();
  await expect.poll(() => api.saves.at(-1)).toMatchObject({ strategyHelp: 'coach', strategyId: 'basic-dev' });
  await btn(page, 'Table').click();

  await expect(line(page)).toHaveText('Suggested $25 · TC 0'); // the deviations ramp, before the deal
  expect(await height(page.locator('.tip-line'))).toBe(page.viewportSize().height <= 520 ? 24 : 28);
});

test('Coach: the line, the ring on the key and the why; the line keeps its height between hands (#3)', async ({ page }) => {
  await sit(page, 'coach');
  const dock = page.locator('.dock');
  const tall = await height(page.locator('.tip-line'));
  const dockAt = await dock.boundingBox();
  await expect(line(page)).toHaveText(''); // no decision yet

  await deal(page);
  await expect(line(page)).toHaveText('Stand · hard 14 vs 6', { timeout: 15_000 });
  const stay = btn(page, 'Stay');
  await expect(stay).toHaveClass(/\brec\b/);
  await expect(stay).toHaveAccessibleDescription('Recommended');
  expect(await stay.evaluate((el) => getComputedStyle(el, '::after').borderTopStyle), 'the ring is drawn').toBe('dashed');
  await expect(page.locator('.key.rec')).toHaveCount(1);
  await expect(page.locator('[aria-live]')).toHaveCount(1);
  await expectNoSeriousA11y(page, 'Coach on your turn');

  const why = btn(page, 'why');
  const reason = page.getByRole('note');
  await why.click();
  await expect(reason).toHaveText('The dealer\'s 6 busts often, so don\'t risk busting first.');
  await expect(reason).toBeFocused();
  await expect(why).toHaveAttribute('aria-expanded', 'true');
  await expectNoSeriousA11y(page, 'Coach with the why bubble open');
  const box = await reason.boundingBox();
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize().width);
  await page.keyboard.press('Escape');
  await expect(reason).toHaveCount(0);
  await expect(why).toBeFocused();
  await why.click();
  await page.locator('#bal').click(); // a tap outside
  await expect(reason).toHaveCount(0);
  await expect(why).toHaveAttribute('aria-expanded', 'false');

  await stay.click();
  await expect(btn(page, 'Next hand')).toBeEnabled({ timeout: 30_000 });
  await expect(line(page)).toHaveText(''); // nothing new at the results
  expect(await height(page.locator('.tip-line'))).toBe(tall);
  await nextHand(page);
  await expect(line(page)).toHaveText('Session 100% · 0 misses');
  expect(await height(page.locator('.tip-line'))).toBe(tall);
  expect(await dock.boundingBox()).toEqual(dockAt);
});

test('Coach at the offers says the answer and rings No thanks (#3)', async ({ page }) => {
  await sit(page, 'coach', { seed: 207 });
  await deal(page);
  await expect(line(page)).toHaveText('No insurance', { timeout: 15_000 });
  const none = page.getByRole('group', { name: 'Offers' }).getByRole('button', { name: 'No thanks' });
  await expect(none).toHaveClass(/\brec\b/);
  await expect(none).toHaveAccessibleDescription('Recommended');
  await expect(page.locator('.key.rec')).toHaveCount(1);
  await expectNoSeriousA11y(page, 'Coach at the offers');
});

test('Check: quiet until a move differs, then the line says what the strategy wanted, read in other words (#3)', async ({ page }) => {
  await sit(page, 'check');
  await deal(page);
  await expect(btn(page, 'Hit')).toBeEnabled({ timeout: 15_000 });
  await expect(line(page)).toHaveText('');
  await expect(page.locator('.key.rec')).toHaveCount(0);

  await btn(page, 'Hit').click(); // 14 against a 6: the chart stands
  await expect(line(page)).toHaveText('Basic strategy: Stand · 14 vs 6');
  await expect(page.locator('.msg[aria-live="polite"] .sr-only')).toHaveText('Strategy miss. Basic strategy says stand for 14 against 6.');
  await expect(page.locator('[aria-live]')).toHaveCount(1);
  await expectNoSeriousA11y(page, 'Check after a miss');

  await btn(page, 'Stay').click({ timeout: 15_000 }); // 19: right
  await expect(line(page)).toHaveText('');
  await nextHand(page);
  await expect(line(page)).toHaveText('Session 50% · 1 miss');
});

test('the open table menu lies over the tip line, and the why button keeps a 44 px hit area over the dock (#3)', async ({ page }) => {
  await page.setViewportSize({ width: 568, height: 320 }); // a short screen: the menu reaches past the tip line
  await sit(page, 'coach');
  await deal(page);
  const why = btn(page, 'why');
  await expect(why).toBeVisible({ timeout: 15_000 });
  const b = await why.boundingBox();
  const middle = b.y + b.height / 2;
  const ends = await why.evaluate((el, { x, ys }) => ys.map((y) => document.elementFromPoint(x, y) === el), { x: b.x + b.width / 2, ys: [middle - 27, middle + 15] });
  expect(ends, 'both ends of the 44 px hit area').toEqual([true, true]);

  await btn(page, 'Menu').click();
  const tip = await page.locator('.tip-line').boundingBox();
  const inMenu = await page.locator('.menu').evaluate((menu, y) => {
    const { left, width, bottom } = menu.getBoundingClientRect();
    return bottom > y && menu.contains(document.elementFromPoint(left + width / 2, y));
  }, tip.y + tip.height / 2);
  expect(inMenu, 'the menu, not the tip line, takes a tap at the line\'s height').toBe(true);
});

// The longest wordings (spot, strategy name, move, hand, a big ramp and count) must show whole on the narrowest screen.
const LONGEST = [
  'Spot 3: Basic + deviations: Surrender · pair of 8s vs 10',
  'Spot 3: Basic + deviations: Split · pair of aces vs 10',
  'Spot 3: Basic + deviations: Take even money',
  'Spot 3: Basic strategy: Double · soft 18 vs 6',
  'Session 92% · 13 misses · Suggested $200 · TC +10',
  'Session 100% · 0 misses · Suggested $99,899,001 per spot · TC +10',
  'Spot 1: Take insurance · Surrender',
];
test('the longest tip lines are not cut at 320 px (#3)', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await sit(page, 'coach');
  await page.evaluate(() => document.fonts.ready);
  const cut = [];
  for (const text of LONGEST) {
    // one line or two (#250): nothing past its sides, and no third line past the tip line's height
    const over = await line(page).evaluate((el, words) => { el.textContent = words; return Math.max(el.scrollWidth - el.clientWidth, el.offsetHeight - el.closest('.tip-line').clientHeight); }, text);
    if (over > 0) cut.push(`${text} (${over} px)`);
  }
  expect(cut).toEqual([]);
});

// The strategy editor (#3 phase 7). Seed 183 again: 14 (10+4) against a 6, where basic strategy stands; these strategies say Hit.
const openStrategy = async (page) => {
  await btn(page, 'Menu').click();
  await page.getByRole('navigation', { name: 'Menu' }).getByRole('button', { name: 'Analytics' }).click();
  await page.getByRole('button', { name: /^Strategy/ }).click();
};
const strategyRadio = (page, name) => page.getByRole('radiogroup', { name: 'Strategy', exact: true }).getByRole('radio', { name, exact: true });

test('a new strategy, saved and picked, is what Coach plays; it survives a reload, and deleting it falls back to Basic (#3)', async ({ page }) => {
  const api = await sit(page, 'coach');
  await openStrategy(page);
  await btn(page, 'New strategy').click();
  await page.getByLabel('Name', { exact: true }).fill('My e2e strategy');
  const cell = page.locator('[data-cell="h14v6"]');
  await cell.click();
  await page.getByRole('dialog', { name: 'Hard 14 vs 6' }).getByRole('radio', { name: 'Hit', exact: true }).click();
  await expect(cell).toBeFocused(); // WebKit does not focus a button on click: the editor does it, so focus can come back
  await expect(cell).toHaveAccessibleName('Hard 14 vs 6: Hit. Differs from basic (Stand)');
  await page.locator('label.sw', { hasText: 'Suggest a bet' }).click(); // the checkbox sits under its track: tap the row
  await page.getByLabel('Unit', { exact: true }).fill('10');
  await btn(page, 'Save').click();
  await expect(page.locator('.ed-note')).toHaveText('Saved');
  const [{ id, body }] = api.strategyPuts;
  expect(body).toEqual({ name: 'My e2e strategy', chart: expect.stringMatching(/^[HSDdPpRrq]{340}$/), deviations: false, betRamp: '10:1,1,2,4,8' });
  expect(body.chart[94], 'hard 14 against a 6').toBe('H');

  await strategyRadio(page, 'My e2e strategy').click();
  await expect.poll(() => api.saves.at(-1)).toMatchObject({ strategyId: id });
  await btn(page, 'Table').click();
  await expect(line(page)).toHaveText('Suggested $10 · TC 0'); // its own ramp
  await deal(page);
  await expect(line(page)).toHaveText('Hit · hard 14 vs 6', { timeout: 15_000 });
  await expect(btn(page, 'Hit')).toHaveClass(/\brec\b/);
  await btn(page, 'why').click();
  await expect(page.getByRole('note')).toHaveText('Your own strategy says this; basic strategy would stand.');
  await page.keyboard.press('Escape');
  await btn(page, 'Stay').click();
  await expect(btn(page, 'Next hand')).toBeEnabled({ timeout: 30_000 });

  await page.reload();
  await openStrategy(page);
  await btn(page, 'Edit My e2e strategy').click();
  await expect(cell).toHaveAttribute('data-code', 'H');
  await expect(cell).toHaveAttribute('data-differs', 'true');
  await expect(page.locator('.cc[data-differs]')).toHaveCount(1);
  await expect(page.getByLabel('Name', { exact: true })).toHaveValue('My e2e strategy');
  await expect(page.getByLabel('Unit', { exact: true })).toHaveValue('10');
  await strategyRadio(page, 'My e2e strategy').click(); // the stub's settings are the ones it started with
  await btn(page, 'Delete').click();
  await page.getByRole('dialog', { name: 'Delete strategy?' }).getByRole('button', { name: 'Delete strategy' }).click();
  await expect(page.getByText('None of your own yet')).toBeVisible();
  await expect(strategyRadio(page, 'Basic strategy')).toHaveAttribute('aria-checked', 'true');
  expect(api.strategyDeletes).toEqual([id]);
  await expect.poll(() => api.saves.at(-1)).toMatchObject({ strategyId: 'basic' });
});

test('Check grades against a saved strategy of the player\'s own and names it, cut short on the line (#3)', async ({ page }) => {
  const mine = { id: '0f8fad5b-d9cb-469f-a165-70867728950e', name: 'My e2e strategy', chart: 'H'.repeat(340), deviations: false, betRamp: null };
  await stubApi(page, { settings: { ...VEGAS, playTimeout: 250, strategyHelp: 'check', strategyId: mine.id }, strategies: [mine] });
  await seedRandom(page, 183);
  await login(page);
  await deal(page);
  await btn(page, 'Stay').click({ timeout: 15_000 }); // right by basic strategy, a miss by this one
  await expect(line(page)).toHaveText('My e2e strate…: Hit · 14 vs 6');
  await expect(page.locator('.msg[aria-live="polite"] .sr-only')).toContainText('Strategy miss. My e2e strategy says hit for 14 against 6.');
  await nextHand(page);
  await expect(line(page)).toHaveText('Session 0% · 1 miss');
});

test('a slow save reads Saving... and the editor\'s buttons still fit 320 px (#238)', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  const mine = { id: '0f8fad5b-d9cb-469f-a165-70867728950e', name: 'My e2e strategy', chart: 'H'.repeat(340), deviations: false, betRamp: null };
  const api = await stubApi(page, { strategies: [mine] });
  let answer;
  const held = new Promise((resolve) => { answer = resolve; });
  await page.route('**/player/me/strategies/*', async (route) => {
    if (route.request().method() === 'PUT') await held;
    await route.fallback();
  });
  await login(page);
  await openStrategy(page);
  await btn(page, 'Edit My e2e strategy').click();
  await page.getByLabel('Name', { exact: true }).fill('Renamed');
  await btn(page, 'Save').click();

  await expect(btn(page, 'Saving...')).toHaveAttribute('aria-disabled', 'true');
  await expect(btn(page, 'Delete')).toHaveAttribute('aria-disabled', 'true');
  await expect(btn(page, 'Edit My e2e strategy')).toHaveAttribute('aria-disabled', 'true');
  const keys = await page.locator('.ed-act button').evaluateAll((list) => list.map((el) => {
    const { left, right, height } = el.getBoundingClientRect();
    return { name: el.textContent, height, out: Math.max(el.scrollWidth - el.clientWidth, -left, right - document.documentElement.clientWidth) };
  }));
  expect(keys.map((k) => k.name)).toEqual(['Saving...', 'Duplicate', 'Delete', 'Close']);
  expect(keys.filter((k) => k.out > 0 || k.height < 44)).toEqual([]);
  const over = await page.locator('.ed-act').evaluate((row) => Math.max(...[row, row.closest('.stats'), document.documentElement].map((el) => el.scrollWidth - el.clientWidth)));
  expect(over).toBe(0);

  answer();
  await expect(page.locator('.ed-note')).toHaveText('Saved');
  await expect(btn(page, 'Save')).toBeVisible();
  expect(api.strategyPuts).toHaveLength(1);
});

test('the chart\'s column headings stay just under the page head while the rows scroll (#238)', async ({ page }) => {
  await stubApi(page);
  await login(page);
  await openStrategy(page);
  await btn(page, 'New strategy').click();
  const headings = page.locator('.ed .chart .cr').first();
  const lastRow = page.locator('.ed .chart .cr').last();
  const clearance = async () => { // the headings' top below the page head's bottom edge
    const [row, bar] = await Promise.all([headings.boundingBox(), page.locator('.s-head').boundingBox()]);
    return row.y - (bar.y + bar.height);
  };
  expect(await clearance(), 'before scrolling the headings sit in the flow, below the head').toBeGreaterThan(40);
  await lastRow.scrollIntoViewIfNeeded();
  await expect.poll(async () => Math.abs(await clearance()), 'stuck right under the head, not behind it and not floating below it').toBeLessThan(1);
  expect(await lastRow.evaluate((el) => el.getBoundingClientRect().bottom <= innerHeight)).toBe(true);
  const [top, last] = await Promise.all([headings.boundingBox(), lastRow.boundingBox()]);
  expect(last.y, 'the rows go on beneath the headings').toBeGreaterThan(top.y + top.height);
});

test('an edit survives a session that expires on Save: signing in again as the same player brings the unsaved draft back (#238)', async ({ page }) => {
  const mine = { id: '0f8fad5b-d9cb-469f-a165-70867728950e', name: 'My e2e strategy', chart: 'H'.repeat(340), deviations: false, betRamp: null };
  const api = await stubApi(page, { strategies: [mine] });
  const expired = (route) => (route.request().method() === 'PUT'
    ? route.fulfill({ status: 401, headers: { 'Access-Control-Allow-Origin': '*' }, contentType: 'application/json', body: JSON.stringify({ message: 'Unauthorized' }) })
    : route.fallback());
  await page.route('http://api.e2e.test/api/player/me/strategies/*', expired);
  await login(page);
  await openStrategy(page);
  await btn(page, 'Edit My e2e strategy').click();
  await page.getByLabel('Name', { exact: true }).fill('Renamed while expired');
  await btn(page, 'Save').click();
  await expect(page.getByText('Please log in to see your stats.')).toBeVisible(); // the 401 signed the player out
  expect(await page.evaluate(() => sessionStorage.getItem('bj.token'))).toBeNull();
  expect(api.strategyPuts).toEqual([]);

  await page.getByRole('link', { name: 'Log in', exact: true }).click();
  await page.getByPlaceholder('Username or Email').fill('tester');
  await page.getByPlaceholder('Password').fill('not-a-real-password');
  await page.getByRole('button', { name: 'Log in', exact: true }).click();
  await expect(page).toHaveURL(/\/game$/);
  await openStrategy(page);
  await expect(page.getByLabel('Name', { exact: true })).toHaveValue('Renamed while expired');
  await expect(page.getByRole('button', { name: /^Strategy/ })).toContainText('unsaved changes');
  await expect(btn(page, 'Save')).not.toHaveAttribute('aria-disabled', 'true');

  await page.unroute('http://api.e2e.test/api/player/me/strategies/*', expired); // the new session saves it
  await btn(page, 'Save').click();
  await expect(page.locator('.ed-note')).toHaveText('Saved');
  expect(api.strategyPuts).toHaveLength(1);
  expect(api.strategyPuts[0]).toMatchObject({ id: mine.id, body: { name: 'Renamed while expired' } });
  await expect(page.getByRole('button', { name: /^Strategy/ })).not.toContainText('unsaved changes');
});
