import { test, expect, stubApi, seedRandom, login, placeBet, VEGAS } from './fixtures';
import { expectNoSeriousA11y } from './a11y';

// Show odds (#15) in a real browser, with the real analysis worker. Seeds as in smoke.spec.js and layout-sizes.spec.js (Vegas, 6 decks):
//   183: 14 against a 6 (Stay is best; Hit draws the 5 of hearts); 1522024: 8,8 against a 6; 207: 16 against an ace (insurance).
const btn = (page, name) => page.getByRole('button', { name, exact: true });
// With figures on, a key's name ends in its figure ("Stay −12¢") where the figure shows, and is the bare word where it doesn't.
const move = (page, name) => page.getByRole('button', { name: new RegExp(`^${name}( ?${name === 'Split' ? 'about ' : ''}[+−]?\\d+¢| ·)?$`) });
const FIGURE = /^[+−]?\d+¢$/;
const SPLIT_FIGURE = /^≈about [+−]?\d+¢$/; // approximate (#250): "≈" on show, "about" read out
const figure = (page, name) => page.locator('.dock .key', { has: page.locator('span', { hasText: new RegExp(`^${name}$`) }) }).locator('small');
const tip = (page) => page.locator('.tip-line');
// The keys have a sub line except on short (landscape phone) and very narrow screens, where the tip line carries the figures.
const compact = (page) => { const { width, height } = page.viewportSize(); return height <= 520 || width <= 359; };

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
    if (start !== null && now && /¢/.test(hit.querySelector('small')?.textContent ?? '')) { window.turns.push(performance.now() - start); start = null; }
  }).observe(document, { subtree: true, childList: true, characterData: true, attributes: true });
});

test('switched on in Settings, the figures come to the table; off, the tip line is 0 px (#15)', async ({ page }) => {
  const api = await sit(page, { showOdds: false });
  await expect(tip(page)).toBeEmpty();
  expect((await tip(page).boundingBox())?.height ?? 0).toBe(0);
  await btn(page, 'Settings').click();
  await page.getByRole('button', { name: /^Gameplay/ }).click();
  const toggle = page.getByRole('switch', { name: /^Show odds/ });
  await expect(toggle).not.toBeChecked();
  await toggle.press('Space');
  await expect(toggle).toBeChecked();
  await expectNoSeriousA11y(page, 'settings, Gameplay with Show odds');
  await btn(page, 'Save changes').click();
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
  for (const name of ['Double', 'Surrender', 'Stay', 'Hit']) await expect(figure(page, name)).toHaveText(FIGURE);
  await expect(figure(page, 'Split')).toHaveText('·'); // no pair: the place is kept
  await expect(tip(page).locator('.tip-bust')).toHaveText(/^Dealer busts \d+%$/);
  await expect(page.locator('.dock .key small.best')).toHaveCount(1);
  await expect(figure(page, 'Stay')).toHaveClass(/\bbest\b/);
  if (compact(page)) {
    await expect(figure(page, 'Stay')).toBeHidden();
    await expect(tip(page).locator('.tip-figs')).toBeVisible();
    await expect(tip(page).locator('.tip-figs')).toHaveText(/^Double [+−]?\d+¢ · Surrender −50¢ · Stay [+−]?\d+¢ · Hit [+−]?\d+¢$/);
    await expect(tip(page).locator('.tip-figs .best')).toHaveText(/^Stay /);
  } else {
    await expect(figure(page, 'Stay')).toBeVisible();
    await expect(tip(page).locator('.tip-figs')).toBeHidden();
    await expect(btn(page, `Stay ${await figure(page, 'Stay').textContent()}`)).toBeVisible(); // part of the key's name
  }
  await expect(page.locator('[aria-live]')).toHaveCount(1); // the figures are not read out as they change
  const boxes = () => page.locator('.dock .key').evaluateAll((keys) => keys.map((k) => JSON.stringify(k.getBoundingClientRect())));
  const at = await boxes();
  await expectNoSeriousA11y(page, 'your turn with odds');

  await move(page, 'Hit').click(); // 19: a second turn, with new figures
  await expect(page.getByRole('img', { name: '5 of hearts' })).toBeVisible();
  await expect(move(page, 'Hit')).toBeEnabled({ timeout: 15_000 });
  await expect(figure(page, 'Hit')).toHaveText(FIGURE);
  await expect(figure(page, 'Double')).toHaveText('·'); // three cards
  expect(await boxes()).toEqual(at);
  const turns = await page.evaluate(() => window.turns);
  test.info().annotations.push({ type: 'figures after the turn started (ms)', description: turns.map((t) => t.toFixed(1)).join(', ') });
  expect(turns).toHaveLength(2);
  for (const ms of turns) expect(ms).toBeLessThan(150);

  await move(page, 'Stay').click();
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
  await move(page, 'Stay').click(); // the second hand gets its card, then its own figures
  await expect(move(page, 'Hit')).toBeEnabled({ timeout: 15_000 });
  await expect(figure(page, 'Hit')).toHaveText(FIGURE);
  const turns = await page.evaluate(() => window.turns);
  test.info().annotations.push({ type: 'figures after the turn started (ms)', description: turns.map((t) => t.toFixed(1)).join(', ') });
  for (const ms of turns) expect(ms).toBeLessThan(150);
});

test('at the offers, insurance says what it is worth (#15)', async ({ page }) => {
  await sit(page, { seed: 207 });
  await deal(page);
  const insurance = page.getByRole('group', { name: 'Offers' }).getByRole('button', { name: /^Insurance/ });
  await expect(insurance).toBeEnabled({ timeout: 15_000 });
  await expect(insurance.locator('small')).toHaveText(/^−\d+¢$/);
  await expect(tip(page).locator('.tip-bust')).toHaveText(/^Dealer busts \d+%$/);
  if (compact(page)) await expect(tip(page).locator('.tip-figs')).toHaveText(/^Insurance −\d+¢ · No thanks 0¢$/);
  await expect(page.getByRole('group', { name: 'Offers' }).getByRole('button', { name: /^No thanks/ }).locator('small')).toHaveText('0¢');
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
  for (const part of line.querySelectorAll('.tip-bust, .tip-figs > span, .tip-text:not(:empty)')) {
    if (getComputedStyle(part).position !== 'absolute') outside(part, line.getBoundingClientRect(), 'tip words');
  }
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
      await expect(noThanks(page).locator('small')).toHaveText(/^Play on −\d+¢$/); // in the key's name even where it is not on show
      await expect(surrender.locator('small span')).toHaveText('−50¢');
      await expect(surrender.locator('small span')).toHaveClass(/\bbest\b/); // 16 against an ace: the blackjack risk makes playing on worse
      await expect(noThanks(page).locator('small')).not.toHaveClass(/\bbest\b/);
      if (compact(page)) {
        await expect(noThanks(page).locator('small')).toBeHidden();
        await expect(tip(page).locator('.tip-figs')).toHaveText(/^Insurance −\d+¢ · Surrender −50¢ · Play on −\d+¢$/);
        await expect(tip(page).locator('.tip-figs .best')).toHaveText('Surrender −50¢');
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
      await expect(noThanks(page).locator('small')).toHaveText(/^−\d+¢$/);
      await expect(surrender.locator('small span')).toHaveClass(/\bbest\b/);
      expect(await misfits(page)).toEqual([]);
    });
  }
}

test('early surrender on a hand worth playing: No thanks carries the bold figure (#238)', async ({ page }) => {
  await sit(page, { seed: 25, surrender: 'early' }); // 20 against a king
  await deal(page);
  await expect(noThanks(page).locator('small')).toHaveText(/^\+\d+¢$/, { timeout: 15_000 });
  await expect(noThanks(page).locator('small')).toHaveClass(/\bbest\b/);
  await expect(offers(page).getByRole('button', { name: /^Surrender/ }).locator('.best')).toHaveCount(0);
  if (compact(page)) await expect(tip(page).locator('.tip-figs .best')).toHaveText(/^No thanks \+\d+¢$/);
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
      await expect(noThanks(page).locator('small')).toHaveText(new RegExp(`^(${label} )?≈about [+−]?\\d+¢$`), { timeout: 15_000 });
      if (compact(page)) await expect(tip(page).locator('.tip-figs > span').last()).toHaveText(new RegExp(`^${label} ≈about [+−]?\\d+¢$`));
      else await expect(noThanks(page).locator('small')).toBeVisible();
      expect(await misfits(page)).toEqual([]);
      await expectNoSeriousA11y(page, `early surrender on a pair, ${label}`);
    });
  }
}

// The compact places (max-height 520 or max-width 359): the keys have no sub line, the tip line carries the figures, whatever help is on.
for (const [w, h] of [[568, 320], [320, 568]]) {
  for (const help of ['off', 'coach', 'check']) {
    test(`at ${w}x${h}, help ${help}, the tip line carries the figures whole (#15)`, async ({ page }) => {
      await page.setViewportSize({ width: w, height: h });
      await sit(page, { strategyHelp: help });
      await deal(page);
      await expect(move(page, 'Hit')).toBeEnabled({ timeout: 15_000 });
      const figs = tip(page).locator('.tip-figs');
      await expect(figs).toBeVisible();
      await expect(figs).toContainText(/Hit [+−]?\d+¢/);
      await expect(figure(page, 'Hit')).toBeHidden();
      // every figure and the bust chance lie inside the line
      const spill = () => tip(page).evaluate((line) => {
        const out = line.getBoundingClientRect();
        return [...line.querySelectorAll('.tip-bust, .tip-figs > span, .tip-text:not(:empty)')]
          .filter((e) => getComputedStyle(e).position !== 'absolute')
          .flatMap((e) => [...e.getClientRects()].filter((r) => r.left < out.left - 1 || r.right > out.right + 1 || r.top < out.top - 1 || r.bottom > out.bottom + 1)
            .map((r) => `${e.textContent}: ${Math.round(r.top - out.top)}..${Math.round(r.bottom - out.top)} of ${out.height}`));
      });
      expect(await spill()).toEqual([]);
      if (help === 'coach' && w === 320) await expect(tip(page).locator('.tip-text')).toHaveText('Stand · hard 14 vs 6'); // hidden from sight only
      await expectNoSeriousA11y(page, `compact ${w}x${h}, help ${help}`);
    });
  }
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
  await expect(figure(page, 'Hit')).toHaveText('·');
  await move(page, 'Stay').click();
  await expect(btn(page, 'Next hand')).toBeEnabled({ timeout: 30_000 });
});

// At 320 px Coach's words are hidden beside the figures, so a bare "why" would read as explaining the bust chance (#250). The button says what
// it is about there ("why this move", or "why?" when six figures leave no room), is named what it shows and still opens the move's reason.
for (const { figures, shown, settings } of [
  { figures: 5, shown: 'why this move', settings: {} },
  { figures: 6, shown: 'why?', settings: { tripleDown: true } },
]) {
  test(`at 320x568 with ${figures} figures the button reads "${shown}" and opens the reason; Split reads "about" (#250)`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 568 });
    await sit(page, { seed: 1522024, strategyHelp: 'coach', ...settings }); // 8,8 against a 6
    await deal(page);
    await expect(move(page, 'Split')).toBeEnabled({ timeout: 15_000 });
    const figs = tip(page).locator('.tip-figs > span');
    await expect(figs).toHaveCount(figures);
    await expect(figs.filter({ hasText: /^Split ≈about [+−]?\d+¢$/ })).toHaveCount(1);
    const why = btn(page, shown); // the name holds every word on show (WCAG 2.5.3)
    await expect(why).toHaveText(shown, { useInnerText: true });
    // the dot sets the button apart from the bust chance that follows it
    expect(await tip(page).locator('.tip-bust').evaluate((e) => getComputedStyle(e, '::before').content)).toBe('" · "');
    expect(await misfits(page)).toEqual([]);
    const boxes = await tip(page).evaluate((line) => [line.getBoundingClientRect(), ...[...line.querySelectorAll('.why, .tip-bust, .tip-figs > span')].flatMap((e) => [...e.getClientRects()])].map((r) => [r.top, r.bottom]));
    expect(boxes.slice(1).filter(([top, bottom]) => top < boxes[0][0] - 3 || bottom > boxes[0][1] + 3), 'no third line').toEqual([]); // the button is 20 px in a 12 px line
    await why.click();
    await expect(page.getByRole('note')).toContainText(/\w{3,}/);
    await expect(why).toHaveAttribute('aria-expanded', 'true');

    await page.setViewportSize({ width: 375, height: 667 }); // room for Coach's words: just "why" again
    await expect(btn(page, 'why')).toHaveText('why', { useInnerText: true });
  });
}

// The Show odds and Strategy help hints got longer (#250), so the bubble wraps instead of cutting them off. Every "i" in Settings, at 320 px.
test('every Settings hint shows whole on a 320 px screen, the two new wordings included (#250)', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await sit(page, { currency: 'GBP' });
  await btn(page, 'Settings').click();
  const seen = [], bad = [];
  for (const head of [/^Table rules/, /^Gameplay/, /^Chips/, /^Appearance/, /^Sound/, /^Account/]) {
    const section = page.getByRole('button', { name: head });
    await section.click();
    await expect(section).toHaveAttribute('aria-expanded', 'true');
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
  expect(seen).toContain('Expected return of each move, in ¢ per £1 bet');
  expect(seen).toContain('Coach shows the move first; Check flags misses');
});
