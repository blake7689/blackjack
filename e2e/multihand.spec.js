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

// #260 L28, L29, L34: 568x320, a phone held sideways at its narrowest. The viewport is set here, so the phone and webkit projects check it too.
// Seeds (as above): 397 deals K,K,6 under an ace with A,A,6 behind (naturals on spots 1 and 2); 24 one spot: A,J under a 6.
test.describe('the results at 568x320 (#260)', () => {
  test.use({ viewport: { width: 568, height: 320 }, reducedMotion: 'reduce' });

  async function bet(page, seed, spots, help) {
    await stubApi(page, { startCredits: 5000, settings: { ...VEGAS, handSpots: spots, playTimeout: 250, strategyHelp: help } });
    await seedRandom(page, seed);
    await login(page);
    await btn(page, '$10 chip').click();
    for (let n = 1; n <= spots; n++) await circle(page, n).click();
    await btn(page, 'Deal').click();
  }
  // Three spots: each is asked in turn (even money for a natural, else insurance).
  async function decline(page) {
    const none = page.getByRole('group', { name: 'Offers' }).getByRole('button', { name: /^No thanks/ });
    for (const n of [1, 2, 3]) {
      await expect(page.locator('.msg')).toHaveText(new RegExp(`^Spot ${n}: `), { timeout: 20_000 });
      await none.click();
    }
  }
  // Every animation over, then the boxes: the first hand's total pill and result tag, its cards, every bet circle and the felt.
  async function measure(page) {
    await expect(page.locator('.flight-layer > *')).toHaveCount(0, { timeout: 10_000 });
    await page.evaluate(() => document.fonts.ready);
    await page.evaluate(() => Promise.allSettled(document.getAnimations().filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished)));
    return page.evaluate(() => {
      const box = (el) => { const { left, right, top, bottom } = el.getBoundingClientRect(); return { left, right, top, bottom }; };
      // how far two boxes lie on each other: the smaller side of what they share
      const on = (a, b) => Math.max(0, Math.min(Math.min(a.right, b.right) - Math.max(a.left, b.left), Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)));
      const first = document.querySelector('.seat:first-child');
      const felt = box(document.querySelector('.felt'));
      const outside = (r) => Math.max(0, felt.left - r.left, r.right - felt.right, felt.top - r.top, r.bottom - felt.bottom);
      // how far the first letter's bottom-left (on the baseline, 1 px in for its side bearing) reaches past the felt's round corner
      const pastCorner = (el) => {
        const mark = document.createElement('span');
        mark.style.cssText = 'display:inline-block;width:0;height:0'; // its bottom is the baseline
        el.prepend(mark);
        const letter = document.createRange();
        letter.setStart(mark.nextSibling, 0);
        letter.setEnd(mark.nextSibling, 1);
        const x = letter.getBoundingClientRect().left + 1, y = mark.getBoundingClientRect().bottom;
        mark.remove();
        const r = parseFloat(getComputedStyle(document.querySelector('.felt')).borderBottomLeftRadius);
        const dx = felt.left + r - x, dy = y - (felt.bottom - r);
        return dx > 0 && dy > 0 ? Math.hypot(dx, dy) - r : 0;
      };
      const read = (el) => el && {
        text: el.textContent, font: parseFloat(getComputedStyle(el).fontSize), outside: outside(box(el)), cut: el.scrollWidth - el.clientWidth,
        onCircles: Math.max(0, ...[...document.querySelectorAll('.seat .spot')].map((c) => on(box(el), box(c)))),
        onCards: Math.max(0, ...[...first.querySelectorAll('.card')].map((c) => on(box(el), box(c)))),
      };
      const tag = first.querySelector('.amt > .tag');
      return {
        seats: document.querySelectorAll('.seat').length, cards: first.querySelectorAll('.card').length, pill: read(first.querySelector('.pill')),
        tag: tag && { ...read(tag), pastCorner: pastCorner(tag), under: tag.getBoundingClientRect().top - first.querySelector('.spot').getBoundingClientRect().bottom },
      };
    });
  }

  for (const help of ['off', 'coach']) {
    for (const [hands, seed] of [[1, 24], [2, 397], [3, 397]]) {
      test(`the first hand's "Blackjack!" pill stops short of every bet circle, ${hands} hand(s), help ${help} (L28)`, async ({ page }) => {
        await bet(page, seed, hands, help);
        if (hands === 3) await decline(page);
        await stayToTheResults(page);
        const { seats, pill } = await measure(page);
        expect(seats).toBe(hands);
        expect(pill.text).toBe('Blackjack!');
        expect(pill.onCircles, 'px over a bet circle').toBeLessThanOrEqual(1.5); // 1.7 px clear on Windows; Linux draws the word wider
        expect(pill.font).toBeGreaterThanOrEqual(12);
        expect(pill.outside, 'px off the felt').toBeLessThanOrEqual(0.5);
      });
    }

    for (const [word, seed] of [['BLACKJACK', 397], ['SURRENDER', 8956]]) {
      test(`three uninsured hands: the first hand's ${word} tag leaves its cards uncovered, help ${help} (L29)`, async ({ page }) => {
        await bet(page, seed, 3, help);
        await decline(page);
        if (word === 'SURRENDER') await page.getByRole('button', { name: /^Surrender/ }).click({ timeout: 20_000 }); // spot 1: 8,8 against the ace
        await stayToTheResults(page);
        const { cards, tag } = await measure(page);
        expect(cards).toBeGreaterThanOrEqual(2);
        expect(tag.text).toBe(word);
        expect(tag.onCards, 'px over a card').toBeLessThanOrEqual(2.5); // Linux draws each word over 1 px wider (#256)
        expect(tag.pastCorner, 'px of the first letter past the round corner').toBeLessThanOrEqual(1); // room for Linux's baseline
        expect(tag.under, 'px under the bet circle').toBeGreaterThanOrEqual(1);
        expect(tag.outside, 'px off the felt').toBeLessThanOrEqual(0.5);
        expect(tag.cut, 'px of the word cut off').toBeLessThanOrEqual(1);
        expect(tag.font).toBeGreaterThanOrEqual(12);
      });
    }
  }

  // No deal reaches this today (#260 L34): one spot, split, with the results put under the cards by hand, as useSeatsScroll's class does.
  test('one spot split, Coach on: results under the cards start at their circle, not centred on it (L34)', async ({ page }) => {
    await bet(page, 11892, 1, 'coach'); // 8,8 against a 4
    await btn(page, 'Split').click({ timeout: 20_000 });
    await expect(page.locator('.player-hand')).toHaveCount(2);
    await stayToTheResults(page);
    await measure(page);
    await expect(page.locator('.board')).toHaveClass(/\btips\b/);
    const read = (under) => page.locator('.seats').evaluate((row, forced) => {
      row.classList.toggle('under', forced);
      const seat = row.querySelector('.seat');
      const [amt, circle] = [seat.querySelector(':scope > .amt'), seat.querySelector('.spot-row')];
      const tag = amt.querySelector('.tag');
      tag.className = 'tag surrender';
      tag.textContent = 'SURRENDER'; // wider than the circle
      const [a, c, t] = [amt, circle, tag].map((el) => el.getBoundingClientRect());
      return { scroll: row.classList.contains('scroll'), justify: getComputedStyle(amt).justifySelf, width: a.width - c.width, amt: a.left - c.left, tag: t.left - c.left, wider: t.width - c.width };
    }, under);
    const centred = await read(false);
    expect(centred.scroll).toBe(false);
    expect(centred.justify).toBe('center'); // the Coach rule, as long as the results are beside the circle
    const under = await read(true);
    expect(under.wider).toBeGreaterThan(0);
    expect(under.justify).toBe('end');
    expect(Math.abs(under.width), 'as wide as the circle').toBeLessThanOrEqual(0.5);
    expect(under.tag, 'the word starts at the circle, px from its left edge').toBeGreaterThanOrEqual(-0.5);
  });
});
