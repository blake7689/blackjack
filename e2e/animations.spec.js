import { test, expect, stubApi, seedRandom, login, submitLogin, placeBet, VEGAS, settleBody } from './fixtures';

// What only a browser shows of the animations (#83): the peek's mirror check on the path with no offer, the shuffle's skip, reduced motion, and a settled round's
// chips and badge. The deliberate delays are the app's own (Rate of Play 500 makes the check 0.65 s and the shuffle 2.2 s); nothing here sleeps.
// Seeds are the ones of smoke.spec.js: 207 is a 16 against an ace of diamonds with the king of spades in the hole (a dealer blackjack), 65 is a 13 against an
// ace of clubs with the 7 of clubs in the hole (soft 18), 183 is a 14 against a 6 whose hit makes 19 and a dealer who draws to 19 (a push).
// With insurance off and surrender none the ace up offers nothing, so the peek happens inside the deal (a display hold after the cards land, no extra step).
const NO_OFFER = { ...VEGAS, insurance: false, surrender: 'none', playTimeout: 500 };

// Samples on every frame, every 4 ms and on every DOM change, so a slow runner that paints few frames (WebKit on CI, #180) still sees the 0.2 s hold and the 0.5 s
// "No blackjack": while the line says the dealer checks, how much of the hole card is in view (against the felt's top edge), how far it tucked under,
// whether any face reached the dealer's hand (the hole card is the king of spades in the seed-207 round), and whether "No blackjack" was ever shown.
async function watchPeek(page) {
  await page.evaluate(() => {
    const w = (window.__peek = { checking: 0, minShown: 1, tucked: 0, leaks: 0, sawClear: false });
    let rest = null; // the hole card's top against the felt's top while nothing animates it
    const sample = () => {
      const h = document.querySelector('.dealer-hand [data-fk="hole"] .card'), f = document.querySelector('.felt');
      if (h && f && !h.getAnimations().length) rest = h.getBoundingClientRect().top - f.getBoundingClientRect().top;
      const line = document.querySelector('.msg')?.textContent ?? '';
      if (line.includes('No blackjack')) w.sawClear = true;
      if (line.includes('Dealer checks for blackjack')) {
        w.checking++;
        const hole = document.querySelector('.dealer-hand [data-fk="hole"] .card');
        const felt = document.querySelector('.felt');
        if (hole && felt) {
          const r = hole.getBoundingClientRect();
          const above = Math.max(0, felt.getBoundingClientRect().top - r.top);
          w.minShown = Math.min(w.minShown, 1 - above / r.height);
          w.tucked = Math.max(w.tucked, above);
          // A runner that paints no frame during the 0.2 s hold never shows the hole card tucked, so the slide's own target counts too: where the running
          // translate animation takes the card, against the felt edge (the card's rest position is where it sat before any animation ran).
          const slide = hole.getAnimations().map((a) => a.effect.getKeyframes()[1]?.translate).find((t) => /[1-9]/.test(t ?? ''));
          if (slide && rest !== null) {
            const target = Number(slide.match(/-?\d+(\.\d+)?/g).at(-1));
            w.tucked = Math.max(w.tucked, -(rest + target));
            w.minShown = Math.min(w.minShown, 1 - Math.max(0, -(rest + target)) / r.height);
          }
        }
        if (document.querySelector('.dealer-hand img[alt*="king"]')) w.leaks++;
      }
    };
    const frame = () => { sample(); requestAnimationFrame(frame); };
    requestAnimationFrame(frame);
    setInterval(sample, 4);
    new MutationObserver(sample).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
  });
}
const readPeek = (page) => page.evaluate(() => window.__peek);

async function dealNoOffer(page, seed) {
  const api = await stubApi(page, { settings: NO_OFFER });
  await seedRandom(page, seed);
  await login(page);
  await placeBet(page);
  await watchPeek(page);
  await page.getByRole('button', { name: 'Deal', exact: true }).click();
  return api;
}

test('the peek with no offer: the hole card tucks under the felt and back with 85 % in view, its face never in the page, then the dealer\'s blackjack flips it (#83)', async ({ page }) => {
  const api = await dealNoOffer(page, 207);
  await expect(page.getByRole('img', { name: 'ace of diamonds' })).toBeVisible();
  await expect(page.getByRole('group', { name: 'Offers' })).toHaveCount(0); // nothing is offered
  await expect(page.getByRole('img', { name: 'king of spades' })).toBeVisible({ timeout: 20_000 }); // the check is over and the hole card turned
  await expect(page.getByRole('button', { name: 'Next hand' })).toBeVisible({ timeout: 30_000 });
  const peek = await readPeek(page);
  expect(peek.checking, 'the check was on show').toBeGreaterThan(0);
  expect(peek.tucked, 'the hole card went up under the felt edge').toBeGreaterThan(0);
  expect(peek.minShown, 'at least 85 % of the hole card in view in every frame').toBeGreaterThanOrEqual(0.85);
  expect(peek.leaks, 'frames in which the hole card\'s face was in the page during the check').toBe(0);
  expect(peek.sawClear, 'a dealer blackjack never says "No blackjack"').toBe(false);
  await expect.poll(() => api.settles.length).toBe(1);
  expect(api.settles).toEqual([settleBody(0)]);
});

test('the peek with no offer and no blackjack: the same check, then "No blackjack", then your move (#83)', async ({ page }) => {
  await dealNoOffer(page, 65);
  await expect(page.getByRole('img', { name: 'ace of clubs' })).toBeVisible();
  await expect(page.getByText('Your move', { exact: true })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole('button', { name: 'Hit', exact: true })).toBeEnabled({ timeout: 15_000 });
  const peek = await readPeek(page);
  expect(peek.checking).toBeGreaterThan(0);
  expect(peek.tucked).toBeGreaterThan(0);
  expect(peek.minShown).toBeGreaterThanOrEqual(0.85);
  expect(peek.sawClear, '"No blackjack" shows before play starts').toBe(true);
  await expect(page.getByRole('img', { name: '7 of clubs' })).toHaveCount(0); // the hole card is still a back
});

test('a tap on the table skips the shuffle: the board is ready within a second instead of 4.5 s (#83)', async ({ page }) => {
  await stubApi(page, { settings: { ...VEGAS, playTimeout: 1000 } });
  const settingsLoaded = page.waitForResponse('**/player/me/settings');
  await submitLogin(page);
  await (await settingsLoaded).finished();
  const shuffling = page.locator('.rack-wrap.off'); // the dock waits (its rack is dimmed) while the shuffle plays; the Deal key still says Deal (L2-4)
  await expect(shuffling).toBeVisible();
  await page.getByRole('region', { name: 'Your seats' }).click({ position: { x: 4, y: 4 } });
  await expect(page.getByText('Place your bets', { exact: true })).toBeVisible({ timeout: 1500 }); // 4.5 s if it were played out
  await expect(shuffling).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Deal', exact: true })).toBeVisible();
});

test('reduced motion: no shuffle at all, and the board is ready at once (#83)', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await stubApi(page, { settings: { ...VEGAS, playTimeout: 1000 } });
  await page.addInitScript(() => {
    window.__shuffle = { riffle: false, line: false };
    new MutationObserver(() => {
      if (document.querySelector('.riffle')) window.__shuffle.riffle = true;
      if (document.querySelector('.msg')?.textContent === 'Shuffling') window.__shuffle.line = true;
    }).observe(document, { subtree: true, childList: true, characterData: true });
  });
  const settingsLoaded = page.waitForResponse('**/player/me/settings');
  await submitLogin(page);
  await (await settingsLoaded).finished();
  await expect(page.getByText('Place your bets', { exact: true })).toBeVisible({ timeout: 3000 }); // a shuffle would take 4.5 s
  expect(await page.evaluate(() => window.__shuffle)).toEqual({ riffle: false, line: false });
});

test('a push: one verdict and no tag, the balance badge shows what moved, and no chip blinks out when its stack is replaced by the moving copy (#83)', async ({ page }) => {
  await stubApi(page);
  await seedRandom(page, 183);
  await login(page);
  await placeBet(page);
  await expect(page.getByRole('banner').getByText('-$10', { exact: true })).toBeVisible(); // the bet moved the balance: shown at once, the figure then counts down
  await expect(page.locator('#bal')).toHaveText('$990');
  await page.evaluate(() => {
    const w = (window.__chips = { blinks: 0, lifted: 0 });
    let was = false;
    new MutationObserver(() => {
      const hidden = [...document.querySelectorAll('.spot .stack, .side-spot .stack')].some((s) => s.style.visibility === 'hidden');
      const copies = document.querySelectorAll('.flight-layer .ghost.lifted').length;
      if (copies) w.lifted++;
      if (hidden && !was && !copies) w.blinks++; // the real stack hides in the frame its copy appears, never before
      was = hidden;
    }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['style'] });
  });
  await page.getByRole('button', { name: 'Deal', exact: true }).click();
  await page.getByRole('button', { name: 'Hit' }).click({ timeout: 15_000 });
  await page.getByRole('button', { name: 'Stand' }).click({ timeout: 15_000 });
  await expect(page.getByRole('button', { name: 'Next hand' })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText('PUSH', { exact: true })).toHaveCount(1); // the verdict; one hand has no tag
  await expect(page.getByRole('banner').getByText('+$10', { exact: true })).toBeVisible(); // the stake came back
  await expect(page.locator('#bal')).toHaveText('$1,000');
  const chips = await page.evaluate(() => window.__chips);
  expect(chips.lifted, 'the stake was replaced by a moving copy').toBeGreaterThan(0);
  expect(chips.blinks, 'times a stack hid without its copy already on show').toBe(0);
});

// Card pictures (#260). Seed 183's first card is the king of diamonds; the dealer's second card is face down.
const KING = '**/cards/king_of_diamonds.webp';
async function dealKing(page) {
  await stubApi(page);
  await seedRandom(page, 183);
  await login(page);
  await placeBet(page);
  await page.getByRole('button', { name: 'Deal', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Hit', exact: true })).toBeEnabled({ timeout: 20_000 }); // every card has landed
}
const kingCard = (page) => page.locator('.seats .card', { has: page.getByRole('img', { name: 'king of diamonds' }) });
const pictureWidth = (img) => img.evaluate((el) => (el.complete ? el.naturalWidth : 0));
// The corner as text is on screen when taking it away changes the pixels where it is written, and covered by the picture when it does not.
// Only strong changes count: under load two shots of one card can differ faintly, which a byte comparison read as the corner showing.
async function cornerShows(card) {
  const page = card.page();
  const corner = card.locator('.cf-idx');
  const boxes = await corner.locator('text').evaluateAll((els) => els.map((el) => el.getBoundingClientRect().toJSON()));
  const x = Math.min(...boxes.map((b) => b.left)), y = Math.min(...boxes.map((b) => b.top));
  const clip = { x, y, width: Math.max(...boxes.map((b) => b.right)) - x, height: Math.max(...boxes.map((b) => b.bottom)) - y };
  const shot = async () => (await page.screenshot({ clip, animations: 'disabled' })).toString('base64');
  const before = await shot();
  await corner.evaluate((el) => { el.style.visibility = 'hidden'; });
  const without = await shot();
  await corner.evaluate((el) => { el.style.visibility = ''; });
  // The share of the area's pixels with a channel more than 64 of 255 apart. Decoded from bytes, so no data: URL or fetch for a CSP to block.
  const changed = await page.evaluate(async (pngs) => {
    const [a, b] = await Promise.all(pngs.map(async (png) => {
      const image = await createImageBitmap(new Blob([Uint8Array.from(atob(png), (c) => c.charCodeAt(0))], { type: 'image/png' }));
      const canvas = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height });
      const context = canvas.getContext('2d');
      context.drawImage(image, 0, 0);
      return context.getImageData(0, 0, image.width, image.height).data;
    }));
    let strong = 0;
    for (let i = 0; i < a.length; i += 4) if ([0, 1, 2].some((c) => Math.abs(a[i + c] - b[i + c]) > 64)) strong++;
    return strong / (a.length / 4);
  }, [before, without]);
  return changed > 0.05;
}

test('a picture still on its way: the card shows its rank and suit until it arrives, and a face-down card has neither (#260)', async ({ page }) => {
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  await page.route(KING, async (route) => { await held; await route.continue(); });
  await dealKing(page);
  const card = kingCard(page);
  await expect(card.locator('.cf-idx')).toHaveText('K\u2666');
  await expect(card.locator('.cf-idx')).toHaveClass(/red/);
  const img = card.locator('img');
  expect(await pictureWidth(img), 'the picture is not there yet').toBe(0);
  expect(await cornerShows(card), 'the corner is what the player sees').toBe(true);
  const down = page.locator('.dealer-hand .card.down');
  await expect(down).toHaveCount(1);
  await expect(down.locator('.cf-idx, img')).toHaveCount(0);
  release();
  await expect.poll(() => pictureWidth(img)).toBeGreaterThan(0);
  await expect.poll(() => cornerShows(card), { message: 'the picture covers the corner' }).toBe(false); // painted a frame or so after it loads
});

test('a picture that fails: the card shows its corner, and gets the picture when a later try succeeds (#260)', async ({ page }) => {
  test.setTimeout(90_000); // the app's own waits between tries (1, 2, 4, 8, 16, 30 s)
  let down = true;
  let refused = 0;
  await page.route(KING, (route) => {
    if (!down) return route.continue();
    refused++;
    return route.abort();
  });
  await dealKing(page);
  const card = kingCard(page);
  const img = card.locator('img');
  await expect(img).toHaveAttribute('data-lost', '');
  await expect(card.locator('.cf-idx')).toHaveText('K\u2666');
  expect(await cornerShows(card)).toBe(true);
  expect(refused).toBeGreaterThan(0);
  down = false;
  await expect.poll(() => pictureWidth(img), { timeout: 40_000 }).toBeGreaterThan(0);
  await expect(img).not.toHaveAttribute('data-lost');
  await expect.poll(() => cornerShows(card), { message: 'the picture covers the corner' }).toBe(false); // painted a frame or so after it loads
});

test('with the deck loaded, a round is dealt, played and swept with no further request for a card (#260)', async ({ page, browserName }) => {
  // Measured with the cache on: no request in Chromium 161 either (#267).
  test.skip(browserName === 'chromium', 'page.route turns the browser cache off, and Chromium 161 then fetches a loaded picture again for each new <img>');
  const asked = [];
  let loaded = 0;
  page.on('request', (r) => { if (r.url().includes('/cards/')) asked.push(r.url()); });
  page.on('requestfinished', (r) => { if (r.url().includes('/cards/')) loaded++; });
  await stubApi(page);
  await seedRandom(page, 183);
  await login(page);
  await expect.poll(() => loaded, { timeout: 20_000 }).toBe(52);
  await placeBet(page);
  await page.getByRole('button', { name: 'Deal', exact: true }).click();
  await page.getByRole('button', { name: 'Hit' }).click({ timeout: 15_000 });
  await page.getByRole('button', { name: 'Stand' }).click({ timeout: 15_000 });
  await page.getByRole('button', { name: 'Next hand' }).click({ timeout: 30_000 });
  await expect(page.getByText('Place your bets', { exact: true })).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('.fly-card, .fly-copy')).toHaveCount(0); // the sweep is over
  expect(asked).toHaveLength(52);
});

// The amount won or lost (#260): the dock shows it, the middle of the table does not (a screen reader still hears it there).
const amountsSeenInTheMiddle = (page) => page.locator('.msg').evaluate((msg) => {
  const seen = [];
  const walk = document.createTreeWalker(msg, NodeFilter.SHOW_TEXT);
  for (let node = walk.nextNode(); node; node = walk.nextNode()) {
    if (!/[$\u00a3\u20ac]/.test(node.textContent)) continue;
    let hidden = false;
    for (let el = node.parentElement; el !== msg; el = el.parentElement) hidden ||= getComputedStyle(el).clipPath === 'inset(50%)'; // .sr-only
    if (!hidden) seen.push(node.textContent);
  }
  return seen;
});
const onTop = (locator) => locator.evaluate((el) => {
  const r = el.getBoundingClientRect();
  return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
});

const AUTO = { autoDeal: true, resetInitialBet: true, autoDealDelay: 10_000 };
const ROUNDS = [
  { name: 'a blackjack', seed: 19, keys: [], word: 'BLACKJACK!', amount: '+$15', middle: [] },
  { name: 'a win, auto deal on', seed: 46, keys: ['Stand'], word: 'WIN', amount: '+$10', middle: [], settings: AUTO },
  { name: 'a loss', seed: 28, keys: ['Stand'], word: 'LOSE', amount: '-$10', middle: [] },
  { name: 'an insured dealer blackjack', seed: 207, keys: [/^Insurance \$5/], word: 'LOSE', amount: '$0', middle: ['Insurance pays $15'] },
  { name: 'a split, auto deal on', seed: 262, keys: ['Split', 'Stand', 'Stand'], word: 'LOSE', amount: '-$20', middle: [], settings: AUTO },
];
for (const round of ROUNDS) {
  test(`${round.name}: the amount is in the dock and not in the middle, also on a small landscape phone (#260)`, async ({ page }) => {
    await stubApi(page, { settings: { ...VEGAS, playTimeout: 250, ...round.settings } });
    await seedRandom(page, round.seed);
    await login(page);
    await placeBet(page);
    await page.getByRole('button', { name: 'Deal', exact: true }).click();
    for (const name of round.keys) await page.getByRole('button', { name }).click({ timeout: 15_000 });
    await expect(page.getByRole('button', { name: 'Next hand' })).toBeVisible({ timeout: 30_000 });
    const amount = page.locator('.dock .summary .s-l b');
    const check = async (size) => {
      await expect(page.locator('.msg .verdict b'), size).toHaveText(round.word);
      expect(await amountsSeenInTheMiddle(page), size).toEqual(round.middle);
      await expect(amount, size).toHaveText(round.amount);
      await expect(amount, size).toBeInViewport({ ratio: 1 });
      expect(await onTop(amount), `${size}: nothing lies over the amount`).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), `${size}: no sideways scroll`).toBe(true);
    };
    await check('own size');
    await page.setViewportSize({ width: 568, height: 320 });
    await check('568x320');
  });
}
