import { test, expect, stubApi, seedRandom, login, VEGAS } from './fixtures';

// Three spots (#59). Seed 8956 (mulberry32; 4 router keys, the settings-load shoe, then the game-start shoe, Vegas 6 decks; found by replaying dealRound):
// spot 1: 8,8; spot 2: 2,9; spot 3: 3,6; dealer ace up with a 5 in the hole, so insurance is offered spot by spot and the peek finds nothing.
const btn = (page, name) => page.getByRole('button', { name, exact: true });
const circle = (page, n) => page.getByRole('button', { name: new RegExp(`^Bet spot ${n},`) });

async function sit(page, settings = {}) {
  const api = await stubApi(page, { startCredits: 5000, settings: { ...VEGAS, handSpots: 3, playTimeout: 250, ...settings } });
  await seedRandom(page, 8956);
  await login(page);
  await btn(page, '$10 chip').click();
  return api;
}

// No spot label is ever on screen (#252): the text a sighted player can read, so screen-reader-only and hidden boxes are left out.
const spotOnScreen = (page) => page.evaluate(() => {
  const found = [];
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walk.nextNode(); node; node = walk.nextNode()) {
    const box = node.parentElement;
    if (/\bspot\b/i.test(node.textContent) && !box.closest('.sr-only') && box.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) found.push(box.textContent);
  }
  return found;
});
// Which seats are highlighted: the accent ring on the circle and the hand not dimmed.
const highlighted = (page) => page.locator('.seat').evaluateAll((seats) => seats.map((s) => getComputedStyle(s.querySelector('.spot'), '::before').boxShadow !== 'none' && getComputedStyle(s.querySelector('.hand')).filter === 'none'));

async function stayToTheResults(page) {
  for (let i = 0; i < 16; i++) {
    // Next hand shows dimmed while the results are held (#252), so only Stand has to be enabled
    await expect(btn(page, 'Stand').and(page.locator(':not([aria-disabled])')).or(btn(page, 'Next hand'))).toBeVisible({ timeout: 25_000 });
    if (await btn(page, 'Next hand').count()) return;
    await btn(page, 'Stand').click();
  }
}

test('three spots: insurance spot by spot, a split on spot 1, one ledger bet per spot, and the rebet', async ({ page }) => {
  const api = await sit(page);
  for (const n of [1, 2, 3]) await circle(page, n).click();
  await expect(circle(page, 3)).toHaveAttribute('aria-pressed', 'true');
  expect(await spotOnScreen(page)).toEqual([]);
  await btn(page, 'Deal').click();
  const offers = page.getByRole('group', { name: 'Offers' });
  for (const [n, answer] of [[1, /^No thanks/], [2, /^Insurance/], [3, /^No thanks/]]) {
    // a screen reader hears the spot; a sighted player reads the question alone and sees the asked seat highlighted
    await expect(page.locator('.msg')).toHaveText(`Spot ${n}: Insurance?`, { timeout: 20_000 });
    await expect(page.locator('.msg .sr-only', { hasText: `Spot ${n}:` })).toHaveCount(1);
    await expect.poll(() => highlighted(page)).toEqual([1, 2, 3].map((spot) => spot === n));
    expect(await spotOnScreen(page)).toEqual([]);
    await offers.getByRole('button', { name: answer }).click();
  }
  await expect(btn(page, 'Split')).toBeEnabled({ timeout: 20_000 });
  await btn(page, 'Split').click();
  await expect(page.getByRole('group', { name: /^Spot \d, hand \d/ })).toHaveCount(4);
  await expect(page.locator('.spot-name')).toHaveCount(0);
  await expect.poll(() => highlighted(page)).toEqual([true, false, false, false]);
  expect(await spotOnScreen(page)).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await stayToTheResults(page);
  expect(api.bets.map((b) => [b.amount, b.newRound])).toEqual([[10, true], [10, false], [10, false], [5, false], [10, false]]);
  await expect.poll(() => api.settles.length).toBe(1); // the settle request may still be on its way when Next hand shows: wait for it (one settle for the round)
  expect(await spotOnScreen(page)).toEqual([]);
  await btn(page, 'Next hand').click();
  await expect(btn(page, 'Rebet')).toBeVisible();
  await btn(page, 'Rebet').click();
  for (const n of [1, 2, 3]) await expect(circle(page, n)).toHaveAccessibleName(new RegExp(`^Bet spot ${n}, .10`));
  // History: the hands of a three-spot round are numbered across the table, with no spot label
  await btn(page, 'Menu').click();
  await page.getByRole('navigation', { name: 'Menu' }).getByRole('button', { name: 'Analytics' }).click();
  await page.getByRole('button', { name: /^History/ }).click();
  await page.locator('.rnd-h').click();
  await expect(page.locator('.rnd-hand b')).toHaveText([/^Hand 1: /, /^Hand 2: /, /^Hand 3: /, /^Hand 4: /]);
  expect(await spotOnScreen(page)).toEqual([]);
});

test('an empty middle spot is not dealt', async ({ page }) => {
  const api = await sit(page);
  await circle(page, 1).click();
  await circle(page, 3).click();
  await btn(page, 'Deal').click();
  await expect(page.getByRole('group', { name: /^Spot [13], hand [12]/ })).toHaveCount(2, { timeout: 20_000 });
  await expect(page.locator('.spot-name')).toHaveCount(0);
  expect(await spotOnScreen(page)).toEqual([]);
  expect(api.bets.map((b) => b.newRound)).toEqual([true, false]);
});

// The results of several hands are held 2 s (#252). The 2 s timer is kept back here, so the test acts inside the hold with real input at its own pace.
const keepTheHold = (page) => page.addInitScript(() => {
  const real = window.setTimeout.bind(window);
  window.__held = [];
  window.setTimeout = (fn, ms, ...args) => (ms === 2000 ? (window.__held.push(fn), 0) : real(fn, ms, ...args));
});
const frame = (page) => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
// A touch screen taps, a desktop clicks.
const press = (locator, isMobile, options) => (isMobile ? locator.tap(options) : locator.click(options));
const tapFelt = (page, isMobile) => press(page.locator('.main-area'), isMobile, { position: { x: 6, y: 120 } });
// Which hand of the row sits nearest its middle.
const centred = (row) => row.evaluate((el) => {
  const mid = el.getBoundingClientRect().left + el.clientWidth / 2;
  const off = [...el.children].map((c) => Math.abs(c.getBoundingClientRect().left + c.offsetWidth / 2 - mid));
  return off.indexOf(Math.min(...off));
});

// The row has come to rest: a tap while it still glides only stops it.
const atRest = (row) => row.evaluate((el) => new Promise((done) => {
  let was = el.scrollLeft, same = 0;
  const look = () => {
    same = el.scrollLeft === was ? same + 1 : 0;
    was = el.scrollLeft;
    if (same < 10) requestAnimationFrame(look); else done();
  };
  requestAnimationFrame(look);
}));

test('three hands: during the hold Next hand, Space, Enter and a tap on the felt do nothing; after it the felt moves on (#252)', async ({ page, isMobile }) => {
  await keepTheHold(page);
  await sit(page);
  for (const n of [1, 2, 3]) await circle(page, n).click();
  await btn(page, 'Deal').click();
  const none = page.getByRole('group', { name: 'Offers' }).getByRole('button', { name: /^No thanks/ });
  for (const n of [1, 2, 3]) {
    await expect(page.locator('.msg')).toHaveText(`Spot ${n}: Insurance?`, { timeout: 20_000 });
    await none.click();
  }
  await stayToTheResults(page);
  const next = btn(page, 'Next hand');
  const stillResults = async () => {
    await frame(page);
    await expect(next).toHaveAttribute('aria-disabled', 'true');
    await expect(page.locator('.seat .fan-slot').first()).toBeVisible(); // the cards are still on the table
  };
  await expect.poll(() => page.evaluate(() => window.__held.length), 'the hold is a 2 s timer').toBe(1);
  await stillResults();
  await expect(next).toBeFocused();
  await page.keyboard.press('Space'); // on the focused key
  await stillResults();
  await page.evaluate(() => document.activeElement.blur());
  for (const key of ['Space', 'Enter']) await page.keyboard.press(key); // on the table's own key listener
  await stillResults();
  await press(next, isMobile, { force: true }); // a late tap meant for Stand lands here
  await stillResults();
  await tapFelt(page, isMobile);
  await stillResults();

  await page.evaluate(() => window.__held.forEach((end) => end()));
  await expect(next).toBeEnabled();
  await tapFelt(page, isMobile);
  await expect(btn(page, 'Rebet')).toBeVisible();
});

// Seed 1807, one deck: six hands from splitting whenever allowed (see split.spec.js), so the row scrolls at every size.
test('six hands: a tap in the scrolling row never moves on, the row can be looked through, and the felt still continues (#252)', async ({ page, context, isMobile, browserName }) => {
  await stubApi(page, { settings: { ...VEGAS, playTimeout: 250, deckCount: 1, maxSplitHands: 0 } });
  await seedRandom(page, 1807);
  await login(page);
  await btn(page, '$10 chip').click();
  await circle(page, 1).click();
  await btn(page, 'Deal').click();
  for (const [i, action] of [...'PPSPPSPSSSS'].entries()) {
    const key = btn(page, action === 'P' ? 'Split' : 'Stand');
    await expect(key).toBeEnabled({ timeout: 25_000 });
    await key.click();
    if (i < 10) await expect(page.locator('.seats .fan-slot')).toHaveCount(3 + i);
  }
  const next = btn(page, 'Next hand');
  await expect(next).toBeEnabled({ timeout: 30_000 }); // the hold is over: nothing but the row rule keeps a tap from moving on
  await expect(page.locator('.player-hand')).toHaveCount(6);
  const row = page.locator('.seats');
  await expect(row).toHaveClass(/\bscroll\b/);
  await expect.poll(() => centred(row)).toBe(0); // at the results the row goes back to the first hand

  await press(row, isMobile); // on a hand
  await press(row, isMobile, { position: { x: 3, y: 3 } }); // on the row's own space
  await frame(page);
  await expect(next).toBeVisible();

  if (!isMobile) {
    await row.hover();
    await page.mouse.wheel(0, 100);
    await expect.poll(() => centred(row)).toBe(1);
    await page.mouse.wheel(0, 100);
    await expect.poll(() => centred(row)).toBe(2);
    await page.mouse.wheel(0, -100);
    await expect.poll(() => centred(row)).toBe(1);
  } else {
    await expect(row).toHaveCSS('overflow-x', 'auto');
    const step = await row.evaluate((el) => el.firstElementChild.offsetWidth);
    if (browserName === 'chromium') { // a real swipe; Playwright can make none in mobile WebKit
      const box = await row.boundingBox();
      const cdp = await context.newCDPSession(page);
      const [from, y] = [box.x + box.width * 0.85, box.y + box.height / 2];
      let timestamp = Date.now() / 1000; // the events carry their own times: a drag that rests before the lift, so no fling is left to swallow the next tap
      const touch = (type, x, after = 0.02) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: x === undefined ? [] : [{ x, y }], timestamp: (timestamp += after) });
      await touch('touchStart', from);
      for (let i = 1; i <= 10; i++) await touch('touchMove', from - (step * i) / 10);
      await touch('touchMove', from - step, 0.3);
      await touch('touchEnd');
    } else await row.evaluate((el, left) => el.scrollBy({ left }), step);
    await expect.poll(() => centred(row)).toBeGreaterThan(0);
    await atRest(row);
  }
  await frame(page);
  await expect(next).toBeVisible(); // looking through the hands took nothing

  await tapFelt(page, isMobile);
  await expect(btn(page, 'Rebet')).toBeVisible();
});

test('auto deal leaves the cards of three hands a second each before taking them (#252)', async ({ page }) => {
  const api = await sit(page, { autoDeal: true, resetInitialBet: true, autoDealDelay: 1000 });
  for (const n of [1, 2, 3]) await circle(page, n).click();
  await btn(page, 'Deal').click();
  const none = page.getByRole('group', { name: 'Offers' }).getByRole('button', { name: /^No thanks/ });
  for (const n of [1, 2, 3]) {
    await expect(page.locator('.msg')).toHaveText(`Spot ${n}: Insurance?`, { timeout: 20_000 });
    await none.click();
  }
  await stayToTheResults(page);
  const bar = btn(page, 'Next hand').locator('.bar i'); // the countdown bar is as long as the wait
  await expect(bar).toHaveCount(1);
  expect(await bar.evaluate((el) => el.getAnimations()[0].effect.getTiming().duration)).toBe(3000);
  await expect.poll(() => api.bets.length, { timeout: 30_000 }).toBeGreaterThan(3); // then the next round deals itself
});
