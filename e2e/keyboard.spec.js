import { test, expect, stubApi, seedRandom, login, VEGAS } from './fixtures';

// Keyboard-only play (#85, DESIGN section 8). Seeds as in smoke.spec.js.
// Seed 183: king of diamonds + 4 of clubs (14) against a 6 of clubs; Hit draws the 5 of hearts (19), Stand, the dealer draws to 19 (a push).
// Seed 65: 3 of diamonds + jack of spades (13) against an ace of clubs (insurance is offered; the dealer has no blackjack).

test('a whole round with the keyboard alone: chip, deal, hit, stay, next hand, and focus lands where it should (#85)', async ({ page }) => {
  const api = await stubApi(page);
  await seedRandom(page, 183);
  await login(page);
  const key = (name) => page.getByRole('button', { name, exact: true });

  await page.keyboard.press('3'); // the third chip of the rack, $10: selected...
  await expect(key('$10 chip')).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('3'); // ...and, pressed again straight after, bet on the first circle
  await expect(page.getByRole('button', { name: /^Bet spot 1, \$10/ })).toBeVisible();
  await page.keyboard.press('Space'); // deal
  await expect(key('Deal')).toHaveCount(0);

  const hit = key('Hit');
  await expect(hit).toBeFocused({ timeout: 15_000 }); // your move: focus is on Hit...
  await expect(hit).toBeEnabled(); // ...and it wakes once the cards have landed
  await page.keyboard.press('h');
  await expect(page.getByRole('img', { name: '5 of hearts' })).toBeVisible();
  await expect(hit).toBeEnabled({ timeout: 15_000 });
  await page.keyboard.press('s');

  const next = key('Next hand');
  await expect(next).toBeFocused({ timeout: 30_000 }); // the results: focus is on Next hand
  await expect(page.getByText('Hand 1: push, 19. Dealer: 19.')).toBeAttached();
  await page.keyboard.press('Space'); // a focused button keeps its own action: one click, one next hand
  await expect(page.getByText('Place your bets', { exact: true })).toBeVisible();

  await expect.poll(() => api.settles.length).toBe(1);
  expect(api.bets).toHaveLength(1);
  expect(api.bets[0]).toMatchObject({ amount: 10, newRound: true });
});

test('Enter deals too, and R surrenders once the cards have landed (#85)', async ({ page }) => {
  const api = await stubApi(page);
  await seedRandom(page, 183);
  await login(page);
  await page.keyboard.press('3');
  await page.keyboard.press('3');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('img', { name: '6 of clubs' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Surrender', exact: true })).toBeEnabled({ timeout: 15_000 });
  await page.keyboard.press('r');
  await expect(page.getByText('SURRENDER', { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => api.settles.length).toBe(1);
  expect(api.settles[0]).toMatchObject({ payout: 5 });
});

test('the offers by keyboard: focus on the first offer, N says no thanks, then Hit has focus (#85)', async ({ page }) => {
  const api = await stubApi(page);
  await seedRandom(page, 65);
  await login(page);
  await page.keyboard.press('3');
  await page.keyboard.press('3');
  await page.keyboard.press('Space');
  const offers = page.getByRole('group', { name: 'Offers' });
  const insurance = offers.getByRole('button', { name: 'Insurance $5' });
  await expect(insurance).toBeFocused({ timeout: 15_000 });
  await expect(insurance).toBeEnabled();
  await page.keyboard.press('n');
  await expect(offers).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Hit', exact: true })).toBeFocused({ timeout: 15_000 });
  expect(api.bets.map((b) => b.amount)).toEqual([10]); // no insurance was bought
});

test('I takes the insurance from the keyboard (#85)', async ({ page }) => {
  const api = await stubApi(page);
  await seedRandom(page, 65);
  await login(page);
  await page.keyboard.press('3');
  await page.keyboard.press('3');
  await page.keyboard.press('Space');
  const insurance = page.getByRole('group', { name: 'Offers' }).getByRole('button', { name: 'Insurance $5' });
  await expect(insurance).toBeEnabled({ timeout: 15_000 });
  await page.keyboard.press('i');
  await expect(page.getByRole('button', { name: 'Hit', exact: true })).toBeFocused({ timeout: 15_000 });
  await expect.poll(() => api.bets.map((b) => b.amount)).toEqual([10, 5]); // the insurance is a second stake
});

// Q4 (#238). Next hand and Clear were one button to React, so the focus stayed on it and the next Enter cleared the bet.
async function toNextHand(page, settings) {
  const api = await stubApi(page, { settings: { ...VEGAS, playTimeout: 250, ...settings } });
  await seedRandom(page, 183);
  await login(page);
  for (const k of ['3', '3', 'Enter']) await page.keyboard.press(k);
  await expect(page.getByRole('button', { name: 'Hit', exact: true })).toBeEnabled({ timeout: 15_000 });
  await page.keyboard.press('s');
  await expect(page.getByRole('button', { name: 'Next hand', exact: true })).toBeFocused({ timeout: 30_000 });
  return api;
}

test('Enter on Next hand, then Enter: the kept bet is dealt, not cleared (#238)', async ({ page }) => {
  const api = await toNextHand(page, { resetInitialBet: true });
  const deal = page.getByRole('button', { name: 'Deal', exact: true });
  await page.keyboard.press('Enter');
  await expect(deal).toBeFocused();
  await expect(deal).toBeEnabled();
  await expect(page.getByRole('button', { name: /^Bet spot 1, \$10/ })).toBeVisible();
  await page.keyboard.press('Enter');
  await expect.poll(() => api.bets.map((b) => b.amount)).toEqual([10, 10]);
});

test('with no kept bet Enter does nothing after Next hand, and "3 3 Enter" bets and deals (#238)', async ({ page }) => {
  const api = await toNextHand(page, {});
  const deal = page.getByRole('button', { name: 'Deal', exact: true });
  await page.keyboard.press('Enter');
  await expect(page.getByText('Place your bets', { exact: true })).toBeVisible();
  await expect(deal).toBeFocused();
  await expect(deal).toBeDisabled();
  await page.keyboard.press('Enter');
  await expect(page.getByText('Place your bets', { exact: true })).toBeVisible();
  for (const k of ['3', '3', 'Enter']) await page.keyboard.press(k);
  await expect.poll(() => api.bets.map((b) => b.amount)).toEqual([10, 10]);
});

test('a held Enter on Next hand is one press: it does not deal the kept bet (#238)', async ({ page }) => {
  const api = await toNextHand(page, { resetInitialBet: true });
  const deal = page.getByRole('button', { name: 'Deal', exact: true });
  await page.keyboard.down('Enter');
  await expect(deal).toBeEnabled();
  for (let i = 0; i < 3; i++) await page.keyboard.down('Enter'); // a repeat, as a held key sends
  await expect(deal).toBeFocused();
  await expect(page.getByText('Tap Deal', { exact: true })).toBeVisible();
  expect(api.bets).toHaveLength(1);
  await page.keyboard.up('Enter');
  await page.keyboard.press('Enter');
  await expect.poll(() => api.bets.length).toBe(2);
});

test('two rounds of three spots with Enter: the second round starts from Deal, and its results are held from an early Enter too (#238)', async ({ page }) => {
  const api = await stubApi(page, { settings: { ...VEGAS, playTimeout: 250, resetInitialBet: true, handSpots: 3, insurance: false, surrender: 'none' } });
  await seedRandom(page, 183);
  await login(page);
  const key = (name) => page.getByRole('button', { name, exact: true });
  await page.keyboard.press('3');
  for (const n of [1, 2, 3]) await page.getByRole('button', { name: new RegExp(`^Bet spot ${n},`) }).click();
  await key('Deal').focus();
  for (const round of [1, 2]) {
    await expect(key('Deal')).toBeFocused();
    await expect(key('Deal')).toBeEnabled();
    await page.keyboard.press('Enter');
    const live = key('Stand').and(page.locator(':not([aria-disabled])'));
    for (let i = 0; i < 4; i++) {
      await expect(live.or(key('Next hand'))).toBeVisible({ timeout: 25_000 });
      if (await key('Next hand').count()) break;
      await page.keyboard.press('s');
    }
    await expect(key('Next hand')).toBeFocused();
    await page.keyboard.press('Enter'); // too early: the results are held for 2 s
    await expect(key('Next hand')).toBeDisabled();
    await expect.poll(() => api.settles.length).toBe(round);
    await expect(key('Next hand')).toBeEnabled();
    await page.keyboard.press('Enter');
  }
  await expect(key('Deal')).toBeFocused();
  await expect(page.getByRole('button', { name: /^Bet spot 3, \$10/ })).toBeVisible();
  expect(api.bets.map((b) => b.amount)).toEqual(Array(6).fill(10));
});

test('Space held with the focus on nothing is one press: letting go neither deals the kept bet nor hits (L2, #238)', async ({ page }) => {
  const api = await toNextHand(page, { resetInitialBet: true });
  const key = (name) => page.getByRole('button', { name, exact: true });
  const blur = () => page.evaluate(() => document.activeElement.blur());
  const repeat = async () => { for (let i = 0; i < 3; i++) await page.keyboard.down('Space'); }; // as a held key sends
  await blur();
  await page.keyboard.down('Space'); // Next hand, by the table's own key listener
  await expect(key('Deal')).toBeFocused();
  await expect(key('Deal')).toBeEnabled();
  await repeat();
  await page.keyboard.up('Space');
  await expect(page.getByText('Tap Deal', { exact: true })).toBeVisible();
  await expect(key('Deal')).toBeFocused();
  expect(api.bets).toHaveLength(1);

  await blur();
  await page.keyboard.down('Space'); // Deal
  const live = key('Hit').and(page.locator(':not([aria-disabled])')).or(page.getByRole('group', { name: 'Offers' })).or(key('Next hand'));
  await expect(live).toBeVisible({ timeout: 30_000 });
  await expect(key('Hit')).toBeFocused();
  const cards = () => page.locator('.seat .fan-slot').count();
  const dealt = await cards();
  await repeat();
  await page.keyboard.up('Space');
  await expect(key('Hit')).toBeEnabled(); // a card on its way would dim it
  expect(await cards()).toBe(dealt);

  await page.keyboard.press('s');
  await expect(key('Next hand')).toBeFocused({ timeout: 30_000 });
  await page.keyboard.down('Space'); // on the focused key: its own click, on the way up
  await repeat();
  await page.keyboard.up('Space');
  await expect(key('Deal')).toBeFocused();
  await expect.poll(() => api.bets.length).toBe(2);
});
