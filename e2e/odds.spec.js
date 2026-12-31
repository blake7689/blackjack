import { test, expect, stubApi, seedRandom, login, placeBet, VEGAS } from './fixtures';
import { expectNoSeriousA11y } from './a11y';

// Show odds (#15) in a real browser, with the real analysis worker. Seeds as in smoke.spec.js and layout-sizes.spec.js (Vegas, 6 decks):
//   183: 14 against a 6 (Stand is best; Hit draws the 5 of hearts); 1522024: 8,8 against a 6; 207: 16 against an ace (insurance).
const btn = (page, name) => page.getByRole('button', { name, exact: true });
// With figures on, a key's name ends in its figure ("Stand 44% to win", "Surrender $5 back") where the figure shows, and is the bare word where
// it doesn't (#252: the chance of winning, no cents anywhere at the table).
const move = (page, name) => page.getByRole('button', { name: new RegExp(`^${name}( ?${name === 'Split' ? 'about ' : ''}\\d+% ?to win| ?\\$[\\d,.]+ ?back)?$`) });
const FIGURE = /^\d+% to win$/;
const SPLIT_FIGURE = /^≈about \d+% to win$/; // approximate (#250): "≈" on show, "about" read out
const figure = (page, name) => page.locator('.dock .key', { has: page.locator('span', { hasText: new RegExp(`^${name}$`) }) }).locator('small');
const tip = (page) => page.locator('.tip-line');
// The keys have a sub line except on short (landscape phone) screens, where the tip line carries the figures (#252: down to 320 px wide they stay on the keys).
const compact = (page) => page.viewportSize().height <= 520;
const noCents = (page) => expect(page.locator('body')).not.toContainText('¢');

async function sit(page, { seed = 183, ...settings } = {}) {
  const api = await stubApi(page, { settings: { ...VEGAS, playTimeout: 250, showOdds: true, ...settings } });
  await seedRandom(page, seed);
  await login(page);
  return api;
}
async function deal(page) {
  await placeBet(page);
  await btn(page, 'Deal').click();
}

// Times every turn inside the page: from the commit that makes Hit live to the commit that puts a figure under it. A figure already
// there counts 0. A MutationObserver sees each React commit as it happens, so nothing is polled and nothing is waited for.
const timeTurns = (page) => page.addInitScript(() => {
  window.turns = [];
  let live = false, start = null;
  new MutationObserver(() => {
    const hit = [...document.querySelectorAll('.dock .key')].find((k) => k.querySelector('span')?.textContent === 'Hit');
    const now = !!hit && !hit.getAttribute('aria-disabled');
    if (now && !live) start = performance.now();
    live = now;
    if (start !== null && now && /%/.test(hit.querySelector('small')?.textContent ?? '')) { window.turns.push(performance.now() - start); start = null; }
  }).observe(document, { subtree: true, childList: true, characterData: true, attributes: true });
});

test('switched on under /stats > Strategy, the figures come to the table; off, the tip line is 0 px (#15, #252)', async ({ page }) => {
  const api = await sit(page, { showOdds: false });
  await expect(tip(page)).toBeEmpty();
  expect((await tip(page).boundingBox())?.height ?? 0).toBe(0);
  await btn(page, 'Menu').click();
  await page.getByRole('navigation', { name: 'Menu' }).getByRole('button', { name: 'Strategy' }).click();
  const toggle = page.getByRole('switch', { name: /^Show odds/ });
  await expect(toggle).not.toBeChecked();
  await toggle.press('Space');
  await expect(toggle).toBeChecked();
  await expectNoSeriousA11y(page, '/stats, Strategy with Show odds');
  await btn(page, 'Save changes').click(); // a draft until the bar saves it (#256)
  await expect.poll(() => api.saves.at(-1)).toMatchObject({ showOdds: true });
  await btn(page, 'Table').click();
  await expect(tip(page)).toHaveClass(/\bon\b/); // the height is kept before any decision
  expect((await tip(page).boundingBox()).height).toBe(page.viewportSize().height <= 520 ? 24 : 28);
  await deal(page);
  await expect(tip(page).locator('.tip-bust')).toHaveText(/^Dealer busts \d+%$/, { timeout: 15_000 });
});

test('on your turn each legal move shows its figure within 150 ms, the best bold, the bust chance on the line, and nothing moves (#15)', async ({ page }) => {
  await timeTurns(page);
  await sit(page);
  await deal(page);
  await expect(move(page, 'Hit')).toBeEnabled({ timeout: 15_000 });
  for (const name of ['Double', 'Stand', 'Hit']) await expect(figure(page, name)).toHaveText(FIGURE);
  await expect(figure(page, 'Surrender')).toHaveText('$5 back'); // the money kept, not a chance
  await noCents(page);
  await expect(figure(page, 'Split')).toHaveText(/^\s*$/); // no pair: the place is kept
  await expect(tip(page).locator('.tip-bust')).toHaveText(/^Dealer busts \d+%$/);
  await expect(page.locator('.dock .key small.best')).toHaveCount(1);
  await expect(figure(page, 'Stand')).toHaveClass(/\bbest\b/);
  if (compact(page)) {
    await expect(figure(page, 'Stand')).toBeHidden();
    await expect(tip(page).locator('.tip-figs')).toBeVisible();
    await expect(tip(page).locator('.tip-figs')).toHaveText(/^Double \d+% to win · Surrender \$5 back · Stand \d+% to win · Hit \d+% to win$/);
    await expect(tip(page).locator('.tip-figs .best')).toHaveText(/^Stand /);
  } else {
    await expect(figure(page, 'Stand')).toBeVisible();
    await expect(tip(page).locator('.tip-figs')).toBeHidden();
    await expect(page.getByRole('button', { name: new RegExp(`^Stand ?${(await figure(page, 'Stand').textContent()).replace(' to', ' ?to')}$`) })).toBeVisible(); // part of the key's name
  }
  await expect(page.locator('[aria-live]')).toHaveCount(1); // the figures are not read out as they change
  const boxes = () => page.locator('.dock .key').evaluateAll((keys) => keys.map((k) => JSON.stringify(k.getBoundingClientRect())));
  const at = await boxes();
  await expectNoSeriousA11y(page, 'your turn with odds');

  await move(page, 'Hit').click(); // 19: a second turn, with new figures
  await expect(page.getByRole('img', { name: '5 of hearts' })).toBeVisible();
  await expect(move(page, 'Hit')).toBeEnabled({ timeout: 15_000 });
  await expect(figure(page, 'Hit')).toHaveText(FIGURE);
  await expect(figure(page, 'Double')).toHaveText(/^\s*$/); // three cards
  expect(await boxes()).toEqual(at);
  const turns = await page.evaluate(() => window.turns);
  test.info().annotations.push({ type: 'figures after the turn started (ms)', description: turns.map((t) => t.toFixed(1)).join(', ') });
  expect(turns).toHaveLength(2);
  for (const ms of turns) expect(ms).toBeLessThan(150);

  await move(page, 'Stand').click();
  await expect(btn(page, 'Next hand')).toBeEnabled({ timeout: 30_000 });
  await expect(tip(page)).toHaveText(''); // nothing to work out at the results
});

test('a pair: Split is worked out too and takes the bold, and each split hand gets its own figures (#15)', async ({ page }) => {
  await timeTurns(page);
  await sit(page, { seed: 1522024 });
  await deal(page);
  await expect(move(page, 'Split')).toBeEnabled({ timeout: 15_000 });
  await expect(figure(page, 'Split')).toHaveText(SPLIT_FIGURE);
  await expect(figure(page, 'Split')).toHaveClass(/\bbest\b/);
  await move(page, 'Split').click();
  await expect(page.locator('.player-hand')).toHaveCount(2);
  await expect(move(page, 'Hit')).toBeEnabled({ timeout: 15_000 });
  await expect(figure(page, 'Hit')).toHaveText(FIGURE);
  await move(page, 'Stand').click(); // the second hand gets its card, then its own figures
  await expect(move(page, 'Hit')).toBeEnabled({ timeout: 15_000 });
  await expect(figure(page, 'Hit')).toHaveText(FIGURE);
  const turns = await page.evaluate(() => window.turns);
  test.info().annotations.push({ type: 'figures after the turn started (ms)', description: turns.map((t) => t.toFixed(1)).join(', ') });
  for (const ms of turns) expect(ms).toBeLessThan(150);
});

test('at the offers, insurance says the chance the dealer has blackjack; refusing it has no figure (#15, #252)', async ({ page }) => {
  await sit(page, { seed: 207 });
  await deal(page);
  const insurance = page.getByRole('group', { name: 'Offers' }).getByRole('button', { name: /^Insurance/ });
  await expect(insurance).toBeEnabled({ timeout: 15_000 });
  await expect(insurance.locator('small')).toHaveText(/^\d+% chance of dealer blackjack$/);
  await expect(tip(page).locator('.tip-bust')).toHaveText(/^Dealer busts \d+%$/);
  if (compact(page)) await expect(tip(page).locator('.tip-figs')).toHaveText(/^Dealer blackjack \d+%$/);
  await expect(page.getByRole('group', { name: 'Offers' }).getByRole('button', { name: 'No thanks', exact: true }).locator('small')).toHaveCount(0);
  await noCents(page);
  await btn(page, 'About these figures').click();
  await expect(page.getByRole('note')).toHaveText('Insurance % is the chance of dealer blackjack.');
  await expectNoSeriousA11y(page, 'the offers with odds');
});

// Early surrender with insurance (#238): three keys, each with a figure, and "Play on" so it cannot read as what refusing insurance is worth.
// What must hold at any size: every key's words inside it and 44 px high, the line's words inside the line, nothing scrolling sideways.
const offers = (page) => page.getByRole('group', { name: 'Offers' });
const noThanks = (page) => offers(page).getByRole('button', { name: /^No thanks/ });
const misfits = (page) => page.evaluate(() => {
  const out = [];
  const outside = (el, box, what) => [...el.getClientRects()].forEach((r) => {
    if (r.width && (r.left < box.left - 1 || r.right > box.right + 1 || r.top < box.top - 1 || r.bottom > box.bottom + 1)) out.push(`${what} "${el.textContent}" leaves its box`);
  });
  for (const key of document.querySelectorAll('.dock .key')) {
    const box = key.getBoundingClientRect();
    if (box.height < 43.5) out.push(`key "${key.textContent}" is ${box.height} px high`);
    for (const part of key.querySelectorAll('span, small')) if (getComputedStyle(part).display !== 'none') outside(part, box, 'key part');
  }
  const line = document.querySelector('.tip-line');
  for (const part of line.querySelectorAll('.tip-bust, .tip-figs > span, .tip-text:not(:empty), .tip-label')) outside(part, line.getBoundingClientRect(), 'tip words');
  if (document.documentElement.scrollWidth > innerWidth) out.push(`the page is ${document.documentElement.scrollWidth} px wide in ${innerWidth}`);
  return out;
});

for (const size of [null, [320, 568], [360, 640], [375, 667], [568, 320]]) {
  for (const help of ['off', 'coach']) {
    test(`early surrender with insurance, ${size ? size.join('x') : 'the project size'}, help ${help}: three figures fit, playing on says so (#238)`, async ({ page }) => {
      if (size) await page.setViewportSize({ width: size[0], height: size[1] });
      await sit(page, { seed: 207, surrender: 'early', strategyHelp: help }); // 16 against an ace
      await deal(page);
      const surrender = offers(page).getByRole('button', { name: /^Surrender/ });
      await expect(surrender).toBeEnabled({ timeout: 15_000 });
      await expect(noThanks(page).locator('small')).toHaveText(/^Play on \d+% to win$/); // in the key's name even where it is not on show
      await expect(surrender.locator('small')).toHaveText('$5 back');
      // 16 against an ace: the blackjack risk makes playing on worse. Bold marks it with Coach off; Coach marks it with its line instead (#252).
      await expect(surrender.locator('small.best')).toHaveCount(help === 'off' ? 1 : 0);
      await expect(noThanks(page).locator('small')).not.toHaveClass(/\bbest\b/);
      if (compact(page)) {
        await expect(noThanks(page).locator('small')).toBeHidden();
        await expect(tip(page).locator('.tip-figs')).toHaveText(/^Dealer blackjack \d+% · Surrender \$5 back · Play on \d+% to win$/);
        if (help === 'off') await expect(tip(page).locator('.tip-figs .best')).toHaveText('Surrender $5 back');
        else await expect(tip(page).locator('.tip-figs .best')).toHaveCount(0);
      } else {
        await expect(noThanks(page).locator('small')).toBeVisible();
        await expect(tip(page).locator('.tip-figs')).toBeHidden();
      }
      if (help === 'coach') await expect(surrender).toHaveClass(/\brec\b/);
      expect(await misfits(page)).toEqual([]);
      await expectNoSeriousA11y(page, `early surrender and insurance, help ${help}`);

      // insurance taken: the offer to surrender stays, and No thanks can only mean playing on
      await offers(page).getByRole('button', { name: /^Insurance/ }).click();
      await expect(offers(page).getByRole('button', { name: /^Insurance/ })).toHaveCount(0);
      await expect(noThanks(page).locator('small')).toHaveText(/^\d+% to win$/);
      await expect(surrender.locator('small.best')).toHaveCount(help === 'off' ? 1 : 0);
      await noCents(page);
      expect(await misfits(page)).toEqual([]);
    });
  }
}

test('early surrender on a hand worth playing: No thanks carries the bold figure (#238)', async ({ page }) => {
  await sit(page, { seed: 25, surrender: 'early' }); // 20 against a king
  await deal(page);
  await expect(noThanks(page).locator('small')).toHaveText(/^\d+% to win$/, { timeout: 15_000 });
  await expect(noThanks(page).locator('small')).toHaveClass(/\bbest\b/);
  await expect(offers(page).getByRole('button', { name: /^Surrender/ }).locator('.best')).toHaveCount(0);
  if (compact(page)) await expect(tip(page).locator('.tip-figs .best')).toHaveText(/^No thanks \d+% to win$/);
  expect(await misfits(page)).toEqual([]);
  await expectNoSeriousA11y(page, 'early surrender, playing on is best');
});

// Playing on is priced from the approximate Split figure when Split is the best move, so it says so too (#250). The longest words these keys and
// the line can carry. 8,8 against a jack (583), and against an ace with insurance beside it (2531).
for (const size of [null, [320, 568], [360, 640], [568, 320]]) {
  for (const { seed, label } of [{ seed: 583, label: 'No thanks' }, { seed: 2531, label: 'Play on' }]) {
    test(`early surrender on a pair, ${size ? size.join('x') : 'the project size'}: "${label}" reads about and fits (#250)`, async ({ page }) => {
      if (size) await page.setViewportSize({ width: size[0], height: size[1] });
      await sit(page, { seed, surrender: 'early', strategyHelp: 'coach' });
      await deal(page);
      await expect(noThanks(page).locator('small')).toHaveText(new RegExp(`^(${label} )?≈about \\d+% to win$`), { timeout: 15_000 });
      if (compact(page)) await expect(tip(page).locator('.tip-figs > span').last()).toHaveText(new RegExp(`^${label} ≈about \\d+% to win$`));
      else await expect(noThanks(page).locator('small')).toBeVisible();
      expect(await misfits(page)).toEqual([]);
      await expectNoSeriousA11y(page, `early surrender on a pair, ${label}`);
    });
  }
}

// The compact places (max-height 520): the keys have no sub line, the tip line carries the figures, whatever help is on.
for (const [w, h] of [[568, 320]]) {
  for (const help of ['off', 'coach', 'check']) {
    test(`at ${w}x${h}, help ${help}, the tip line carries the figures whole (#15)`, async ({ page }) => {
      await page.setViewportSize({ width: w, height: h });
      await sit(page, { strategyHelp: help });
      await deal(page);
      await expect(move(page, 'Hit')).toBeEnabled({ timeout: 15_000 });
      const figs = tip(page).locator('.tip-figs');
      await expect(figs).toBeVisible();
      await expect(figs).toContainText(/Hit \d+% to win/);
      await expect(figure(page, 'Hit')).toBeHidden();
      // every figure and the bust chance lie inside the line
      const spill = () => tip(page).evaluate((line) => {
        const out = line.getBoundingClientRect();
        return [...line.querySelectorAll('.tip-bust, .tip-figs > span, .tip-text:not(:empty)')]
          .flatMap((e) => [...e.getClientRects()].filter((r) => r.left < out.left - 1 || r.right > out.right + 1 || r.top < out.top - 1 || r.bottom > out.bottom + 1)
            .map((r) => `${e.textContent}: ${Math.round(r.top - out.top)}..${Math.round(r.bottom - out.top)} of ${out.height}`));
      });
      expect(await spill()).toEqual([]);
      if (help === 'coach') await expect(tip(page).locator('.tip-text')).toBeVisible(); // the move's word shows beside the figures (#252)
      await expectNoSeriousA11y(page, `compact ${w}x${h}, help ${help}`);
    });
  }
}

// #252: down to 320 px the figures stay on the keys (before, the narrowest phones had them on the tip line only).
for (const help of ['off', 'coach', 'check']) {
  test(`at 320x568, help ${help}, the keys carry their figures whole; "back" is only read out (#252)`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 568 });
    await sit(page, { strategyHelp: help });
    await deal(page);
    await expect(move(page, 'Hit')).toBeEnabled({ timeout: 15_000 });
    for (const name of ['Double', 'Stand', 'Hit']) {
      await expect(figure(page, name)).toBeVisible();
      await expect(figure(page, name)).toHaveText(FIGURE);
    }
    await expect(figure(page, 'Surrender')).toBeVisible();
    await expect(figure(page, 'Surrender')).toHaveText('$5 back');
    expect((await figure(page, 'Surrender').locator('.unit').boundingBox()).width, '"back" takes no room').toBeLessThanOrEqual(1);
    await expect(move(page, 'Surrender')).toHaveAccessibleName(/^Surrender ?\$5 ?back$/); // still read
    await expect(tip(page).locator('.tip-figs')).toBeHidden();
    await expect(tip(page).locator('.tip-bust')).toBeVisible();
    expect(await misfits(page)).toEqual([]);
    await noCents(page);
    await expectNoSeriousA11y(page, `320 px figures, help ${help}`);
  });
}

// The most money the Surrender key can be asked to show: the key takes more of the row, and nothing spills (#252).
for (const [w, h] of [[320, 568], [375, 667]]) {
  test(`a big bet's surrender money fits its key at ${w}x${h} with six keys (#252)`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: h });
    await stubApi(page, { startCredits: 9_000_000, settings: { ...VEGAS, playTimeout: 250, showOdds: true, tripleDown: true } });
    await seedRandom(page, 183);
    await login(page);
    await placeBet(page, 100);
    const spot = page.getByRole('button', { name: /^Bet spot 1,/ });
    for (let i = 0; i < 8; i++) await btn(page, 'Double every bet').click(); // $25,600
    await expect(spot).toBeVisible();
    await btn(page, 'Deal').click();
    await expect(move(page, 'Hit')).toBeEnabled({ timeout: 15_000 });
    await expect(figure(page, 'Surrender')).toHaveText('$12,800 back');
    await expect(page.locator('.key.sur')).toHaveClass(/\blong\b/);
    expect(await misfits(page)).toEqual([]);
    const cut = await page.locator('.dock .key').evaluateAll((keys) => keys.flatMap((k) => [...k.querySelectorAll('span:not(.sr-only, .unit), small')]
      .filter((e) => e.getClientRects().length && e.scrollWidth > e.clientWidth + 1 && e.clientWidth > 0).map((e) => e.textContent)));
    expect(cut).toEqual([]);
  });
}

for (const mode of ['dark', 'light']) {
  test(`the figures pass contrast in every felt, ${mode} (#15)`, async ({ page }) => {
    await sit(page, { mode, strategyHelp: 'coach', seed: 1522024 }); // a pair: every key has a figure, Coach rings one
    await expect(page.locator('html')).toHaveAttribute('data-mode', mode);
    await deal(page);
    await expect(figure(page, 'Split')).toHaveText(SPLIT_FIGURE, { timeout: 15_000 });
    for (const felt of ['green', 'blue', 'red']) {
      await page.locator('html').evaluate((el, to) => { el.dataset.felt = to; }, felt);
      await expectNoSeriousA11y(page, `odds figures, ${mode} ${felt}`);
    }
  });
}

test('with no Worker the game plays on, with places and no figures (#15)', async ({ page }) => {
  await page.addInitScript(() => { delete window.Worker; });
  await sit(page);
  await deal(page);
  await expect(move(page, 'Hit')).toBeEnabled({ timeout: 15_000 });
  await expect(figure(page, 'Hit')).toHaveText(/^\s*$/);
  await move(page, 'Stand').click();
  await expect(btn(page, 'Next hand')).toBeEnabled({ timeout: 30_000 });
});

// The most figures there are (six, with Triple and a pair): on the keys at 320 px, in the tip line at 568x320. One "i" at both (#252; the #250
// "why this move" / "why?" button text is gone), a 14 or 12 px circle that opens the move's reason; Split reads "about".
for (const [w, h] of [[320, 568], [568, 320]]) {
  test(`at ${w}x${h} with six figures the "i" opens the reason, Split reads "about" and nothing takes a third line (#250, #252)`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: h });
    await sit(page, { seed: 1522024, strategyHelp: 'coach', tripleDown: true }); // 8,8 against a 6
    await deal(page);
    await expect(move(page, 'Split')).toBeEnabled({ timeout: 15_000 });
    await expect(figure(page, 'Split')).toHaveText(SPLIT_FIGURE);
    const figs = tip(page).locator('.tip-figs > span');
    await expect(figs).toHaveCount(6);
    await expect(figs.filter({ hasText: /^Split ≈about \d+% to win$/ })).toHaveCount(1);
    const why = btn(page, 'Why this move');
    await expect(why).toHaveText('i');
    expect(await misfits(page)).toEqual([]);
    const boxes = await tip(page).evaluate((line) => [line.getBoundingClientRect(), ...[...line.querySelectorAll('.tip-text, .tip-bust, .tip-figs > span')].flatMap((e) => [...e.getClientRects()])].filter((r) => r.width).map((r) => [r.top, r.bottom]));
    expect(boxes.slice(1).filter(([top, bottom]) => top < boxes[0][0] - 1 || bottom > boxes[0][1] + 1), 'no third line').toEqual([]);
    await why.click();
    await expect(page.getByRole('note')).toHaveText('Two hands beat playing a 12 or a 16.');
    await expect(why).toHaveAttribute('aria-expanded', 'true');
    await expectNoSeriousA11y(page, `six figures, why open, ${w}x${h}`);
  });
}

test('Coach off: no "i" where there is nothing to say about the figures; the best average is bold (#252)', async ({ page }) => {
  await sit(page);
  await deal(page);
  await expect(move(page, 'Hit')).toBeEnabled({ timeout: 15_000 });
  await expect(page.locator('.key.rec')).toHaveCount(0);
  await expect(page.locator('.dock .key small.best')).toHaveCount(1);
  await expect(figure(page, 'Hit')).toHaveText(FIGURE);
  await expect(btn(page, 'About these figures')).toHaveCount(0);
});

// Long hints wrap in the bubble instead of being cut off (#250, reworded by #252). Every "i" in Settings, at 320 px.
test('every Settings and Strategy hint shows whole on a 320 px screen (#250, #252)', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await sit(page, { currency: 'GBP' });
  await btn(page, 'Settings').click();
  const seen = [], bad = [];
  // null last: /stats > Strategy, where the strategy settings are (#252)
  for (const head of [/^Table rules/, /^Gameplay/, /^Chips/, /^Appearance/, /^Sound/, /^Account/, null]) {
    if (head) {
      const section = page.getByRole('button', { name: head });
      await section.click();
      await expect(section).toHaveAttribute('aria-expanded', 'true');
    } else {
      await btn(page, 'Menu').click();
      await page.getByRole('navigation', { name: 'Menu' }).getByRole('button', { name: 'Strategy' }).click();
      await expect(page.getByRole('switch', { name: /^Bet suggestions/ })).toBeAttached();
    }
    for (const i of await page.locator('.hint-i:visible').all()) {
      // In one go in the page: the bubble leaves on any scroll and after 2.6 s. A scripted click, as a switch that is off limits counts as disabled.
      // Tried again while a scroll that was still running (an opening section, in WebKit) takes the bubble away.
      let fit;
      await expect(async () => {
        fit = await i.evaluate(async (el) => {
          const frames = () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
          el.scrollIntoView({ block: 'center' });
          await frames();
          el.click();
          await frames();
          const tip = document.querySelector('.hint-tip');
          if (!tip) return null;
          const r = tip.getBoundingClientRect();
          return { text: tip.textContent, hint: el.dataset.hint, left: r.left, right: r.right, top: r.top, bottom: r.bottom, cut: tip.scrollWidth > tip.clientWidth + 1 || tip.scrollHeight > tip.clientHeight + 1 };
        });
        expect(fit).not.toBeNull();
      }).toPass({ timeout: 10_000 });
      expect(fit.text).toBe(fit.hint);
      if (fit.cut || fit.left < 0 || fit.right > 320 || fit.top < 0 || fit.bottom > 568) bad.push(JSON.stringify(fit));
      seen.push(fit.text);
    }
  }
  expect(bad).toEqual([]);
  expect(seen).toContain("Each move's chance of winning");
  expect(seen).toContain('Help choosing your moves');
  expect(seen).toContain('How Coach marks the suggested move');
  expect(seen.length).toBeGreaterThan(20);
});

// #252: the figures come from a worker, after the keys and the tip are already on screen. Its script is held back here, then let go.
// Compared: the tip bar, its words (line by line), the "b" and the "i", every key, its label and the cards.
const places = (page) => page.evaluate(() => [...document.querySelectorAll('.tip-line, .tip-text:not(:empty), .tip-b, .why, .dock .key, .dock .key > span:not(.sr-only), .seats .fan-slot')]
  .map((e) => `${e.matches('.tip-line, .tip-text, .tip-b, .why') ? e.classList[0] : (e.matches('.key') ? e.querySelector('span') : e).textContent.trim().slice(0, 16)} ${[...e.getClientRects()].map((r) => [r.x, r.y, r.width, r.height].map(Math.round).join()).join(' ')}`));
// What moved by more than a pixel (the best figure is bold, so a big key's label can round 1 px over), as "before -> after".
const moved = (before, after) => after.flatMap((now, i) => {
  const [a, b] = [before[i] ?? '', now].map((line) => line.match(/\d+/g)?.map(Number) ?? []);
  const same = a.length === b.length && b.every((n, j) => Math.abs(n - a[j]) <= 1);
  return same ? [] : [`${before[i]} -> ${now}`];
});
const SIZES = [[320, 568], [360, 640], [390, 844], [568, 320], [1280, 800]];
// `close`: the "Nearly even odds" label is made from the figures, so it arrives with them.
const ROUNDS = [
  { name: 'a turn, help off', settings: {} },
  { name: 'a turn, Coach', settings: { strategyHelp: 'coach' } },
  { name: 'a turn that turns out close', seed: 1, settings: { strategyHelp: 'coach' }, close: true },
  { name: 'two offers that turn out close', seed: 407, settings: { strategyHelp: 'coach', surrender: 'early' }, close: true, offers: true },
  { name: 'two refusals that turn out close', seed: 333, settings: { strategyHelp: 'coach', surrender: 'early' }, close: true, offers: true },
  { name: 'three spots\' offers that turn out close', seed: 60, settings: { strategyHelp: 'coach', surrender: 'early', handSpots: 3 }, close: true, offers: true },
];
for (const [w, h] of SIZES) for (const { name, seed, settings, close, offers } of ROUNDS) {
  test(`at ${w}x${h}, ${name}: nothing moves when the figures arrive (#252)`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: h });
    let letGo;
    const held = new Promise((resolve) => { letGo = resolve; });
    await page.context().route('**/analysis.worker*', async (route) => { await held; await route.continue(); });
    await sit(page, { seed, ...settings });
    if (settings.handSpots) {
      await btn(page, '$25 chip').click();
      for (const n of [1, 2, 3]) await page.getByRole('button', { name: new RegExp(`^Bet spot ${n},`) }).click();
      await btn(page, 'Deal').click();
    } else await deal(page);
    await expect(move(page, offers ? 'No thanks' : 'Hit')).toBeEnabled({ timeout: 15_000 });
    await page.evaluate(() => document.fonts.ready);
    const figures = page.locator('.dock .key small', { hasText: '%' });
    await expect(figures, 'the worker is still held').toHaveCount(0);
    await expect(page.locator('.tip-label')).toHaveCount(0);
    const before = await places(page);
    letGo();
    await expect(figures.first()).toBeAttached({ timeout: 15_000 });
    if (close) await expect(page.locator('.tip-label')).toHaveText('Nearly even odds');
    const after = await places(page);
    expect(after).toHaveLength(before.length);
    expect(moved(before, after)).toEqual([]);
  });
}

// The label has its place at the far right, so even with a much larger font the words keep theirs when it arrives (#252).
test('at 320x568 with large text, short words do not move when the label arrives (#252)', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  let letGo;
  const held = new Promise((resolve) => { letGo = resolve; });
  await page.context().route('**/analysis.worker*', async (route) => { await held; await route.continue(); });
  await sit(page, { seed: 1, strategyHelp: 'coach' });
  await page.addStyleTag({ content: '.tip-line.on { font-size: 22px !important; line-height: 22px !important; }' });
  await deal(page);
  await expect(move(page, 'Hit')).toBeEnabled({ timeout: 15_000 });
  await page.evaluate(() => document.fonts.ready);
  await expect(tip(page).locator('.tip-tip[data-short]')).toHaveCount(1);
  await expect(tip(page).locator('.tip-label')).toHaveCount(0);
  const wordsY = async () => (await tip(page).locator('.tip-text').boundingBox()).y;
  const before = await wordsY();
  letGo();
  await expect(tip(page).locator('.tip-label')).toHaveText('Nearly even odds', { timeout: 15_000 });
  expect(Math.abs((await wordsY()) - before)).toBeLessThanOrEqual(1);
});

// At phone widths the words on the left sit level with the bust chance at the far right (#252 round 2).
for (const [w, h] of [[320, 568], [390, 844], [430, 932]]) {
  test(`at ${w}x${h} the tip's words and "i" are centred on the bust chance (#252)`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: h });
    await sit(page, { strategyHelp: 'coach', strategyId: 'basic-dev' });
    await deal(page);
    await expect(tip(page).locator('.tip-bust')).toHaveText(/^Dealer busts \d+%$/, { timeout: 15_000 });
    await expect(tip(page).locator('.tip-text')).toHaveText('Stand');
    const off = await tip(page).evaluate((line) => {
      const mid = (el) => { const r = el.getBoundingClientRect(); return r.top + r.height / 2; };
      const bust = mid(line.querySelector('.tip-bust'));
      return [...line.querySelectorAll('.tip-b, .why, .tip-text')].filter((el) => el.getClientRects().length).map((el) => [el.className, Math.round((mid(el) - bust) * 10) / 10]);
    });
    expect(off.length, 'the "b", the words and the "i"').toBeGreaterThanOrEqual(3);
    expect(off.filter(([, d]) => Math.abs(d) > 1.5)).toEqual([]);
  });
}

// The tip bar during a hand (#252): the "b" and the "i" at the left, the words in the middle, the label under the bust chance (beside it on a
// short screen), and the words exactly where they were once the figures arrive. `long` words sit between the icons and the far column.
for (const [w, h] of [[320, 568], [375, 667], [430, 932], [1280, 800], [568, 320]]) {
  for (const { name, seed, spots, long } of [{ name: 'short words', seed: 1 }, { name: 'long words', seed: 333, long: true }]) {
    test(`at ${w}x${h}, ${name}: icons left, words centred, and not a pixel moves when the figures arrive (#252)`, async ({ page }) => {
      await page.setViewportSize({ width: w, height: h });
      let letGo;
      const held = new Promise((resolve) => { letGo = resolve; });
      await page.context().route('**/analysis.worker*', async (route) => { await held; await route.continue(); });
      await sit(page, { seed, strategyHelp: 'coach', strategyId: 'basic-dev', ...(long && { surrender: 'early' }), ...(spots && { handSpots: spots }) });
      await deal(page);
      await expect(move(page, long ? 'No thanks' : 'Hit')).toBeEnabled({ timeout: 15_000 });
      await page.evaluate(() => document.fonts.ready);
      await expect(tip(page).locator('.tip-label'), 'the worker is still held').toHaveCount(0);
      await expect(tip(page).locator('.tip-tip[data-short]')).toHaveCount(long ? 0 : 1);
      const where = () => tip(page).evaluate((line) => {
        const box = (el) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, right: r.right, bottom: r.bottom }; };
        const words = document.createRange();
        words.selectNodeContents(line.querySelector('.tip-text'));
        const parts = Object.fromEntries(['.tip-b', '.why', '.tip-text', '.tip-icons', '.tip-label', '.tip-bust'].map((s) => [s, line.querySelector(s) && box(line.querySelector(s))]));
        const said = words.getBoundingClientRect();
        return { ...parts, line: box(line), pad: parseFloat(getComputedStyle(line).paddingRight), said: { x: said.x, y: said.y, w: said.width, h: said.height, right: said.right } };
      });
      const before = await where();
      letGo();
      await expect(tip(page).locator('.tip-bust')).toHaveText(/\d+%$/, { timeout: 15_000 });
      await expect(tip(page).locator('.tip-label')).toBeVisible();
      const after = await where();
      for (const piece of ['.tip-b', '.why', '.tip-text', 'said', 'line']) expect(after[piece], `${piece} moved`).toEqual(before[piece]);

      const { line, said } = after;
      const [b, why, label, bust] = [after['.tip-b'], after['.why'], after['.tip-label'], after['.tip-bust']];
      expect(b.x - line.x, 'the "b" at the left edge').toBeLessThanOrEqual(16);
      expect(why.x - b.right, 'the "i" right beside it').toBeLessThanOrEqual(8);
      expect(why.right, 'both left of the words').toBeLessThanOrEqual(said.x);
      // short words (any words from 700 px) are centred in the whole bar, longer ones between the icons and the far column
      const short = h > 520 && (!long || w >= 700);
      if (short) expect(Math.abs((said.x + said.right) / 2 - (line.x + line.right) / 2), 'centred in the bar').toBeLessThanOrEqual(1.5);
      else if (h > 520) expect(Math.abs((said.x + said.right) / 2 - (after['.tip-icons'].right + 4 + line.right - after.pad) / 2), 'centred between the icons and the far column').toBeLessThanOrEqual(1.5);
      expect(said.right, 'clear of the label and the bust chance').toBeLessThanOrEqual(Math.min(label.x, bust.x));
      for (const [what, r] of Object.entries({ label, bust, said })) {
        expect(r.x, what).toBeGreaterThanOrEqual(line.x);
        expect(r.x + r.w, what).toBeLessThanOrEqual(line.right + 0.5);
      }
      if (h > 520) {
        expect(label.y, 'the label under the bust chance').toBeGreaterThanOrEqual(bust.bottom - 1);
        expect(Math.abs(label.right - bust.right), 'both at the far right').toBeLessThanOrEqual(1);
      } else expect(label.right, 'beside it on a short screen').toBeLessThanOrEqual(bust.x + 1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(w);
    });
  }
}
