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
  'Spot 1: Take insurance · Surrender',
];
test('the longest tip lines are not cut at 320 px (#3)', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await sit(page, 'coach');
  await page.evaluate(() => document.fonts.ready);
  const cut = [];
  for (const text of LONGEST) {
    const over = await line(page).evaluate((el, words) => { el.textContent = words; return el.scrollWidth - el.clientWidth; }, text);
    if (over > 0) cut.push(`${text} (${over} px)`);
  }
  expect(cut).toEqual([]);
});
