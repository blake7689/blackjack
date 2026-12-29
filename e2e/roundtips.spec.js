import { test, expect, stubApi, seedRandom, login, placeBet, VEGAS } from './fixtures';
import { expectNoSeriousA11y } from './a11y';

// The tip line after a round and before play (#252). Seeds: 183 (10 + 4 against a 6; Hit draws to 19 and the round pushes) and
// 8956 (three spots against an ace, see multihand.spec.js).
const btn = (page, name) => page.getByRole('button', { name, exact: true });
const line = (page) => page.locator('.tip-line .tip-text');
const place = async (page) => ({ dock: await page.locator('.dock').boundingBox(), tip: await page.locator('.tip-line').boundingBox(), top: await page.locator('.top').boundingBox() });

async function sit(page, help, { seed = 183, startCredits = 1000, ...settings } = {}) {
  await stubApi(page, { startCredits, settings: { ...VEGAS, playTimeout: 250, strategyHelp: help, ...settings } });
  await seedRandom(page, seed);
  await login(page);
}

// Declines every offer and stands every hand.
async function standOut(page) {
  const none = page.getByRole('group', { name: 'Offers' }).getByRole('button', { name: /^No thanks/ });
  const next = btn(page, 'Next hand');
  for (let i = 0; i < 16; i++) {
    await expect(btn(page, 'Stand').or(none).or(next).first()).toBeEnabled({ timeout: 30_000 });
    if (await next.count()) return;
    await (await none.count() ? none : btn(page, 'Stand')).click();
  }
  await expect(next).toBeEnabled();
}

// What of the words does not fit in the tip bar: a row too wide, a money or won/lost figure out of sight, or words past the bar's sides or height.
const cut = (page) => line(page).evaluate((el) => {
  const bar = el.closest('.tip-line').getBoundingClientRect();
  const box = el.getBoundingClientRect();
  const found = [...el.querySelectorAll('.tip-row')].filter((r) => r.scrollWidth > r.clientWidth).map((r) => `"${r.textContent}" needs ${r.scrollWidth} px of ${r.clientWidth}`);
  for (const row of el.querySelectorAll('.tip-row')) {
    for (const part of [...row.children].slice(0, 2)) {
      if (part.getBoundingClientRect().top > row.getBoundingClientRect().bottom - 1) found.push(`"${part.textContent}" is out of sight`);
    }
  }
  // a round's tip wraps (.tip-said): past two lines it would be clipped
  for (const said of el.querySelectorAll('.tip-said')) if (said.offsetHeight > el.clientHeight + 1) found.push(`"${said.textContent}" is cut after two lines`);
  if (box.top < bar.top - 1 || box.bottom > bar.bottom + 1) found.push(`"${el.textContent}" is ${Math.round(box.height)} px high in a ${Math.round(bar.height)} px bar`);
  if (box.left < bar.left - 1 || box.right > bar.right + 1 || el.scrollWidth > el.clientWidth + 1) found.push(`"${el.textContent}" is wider than the bar`);
  if (document.documentElement.scrollWidth > innerWidth) found.push('the page scrolls sideways');
  return found;
});

for (const [help, name] of [['coach', 'Coach'], ['check', 'Post Round Tips']]) {
  test(`${name}: after a move that differs, one line, read once, up over the results until the rebet; nothing moves (#252)`, async ({ page }) => {
    await sit(page, help, { resetInitialBet: true });
    await page.evaluate(() => {
      window.said = [];
      new MutationObserver((list) => { for (const m of list) for (const n of m.addedNodes) if (n.textContent.includes('Round tip:')) window.said.push(n.textContent); })
        .observe(document.body, { subtree: true, childList: true });
    });
    await expect(line(page)).toHaveText(''); // no round yet
    const before = await place(page);
    await placeBet(page);
    await btn(page, 'Deal').click();
    await expect(btn(page, 'Hit')).toBeEnabled({ timeout: 15_000 });
    await btn(page, 'Hit').click(); // 14 against a 6: the chart stands
    await expect(btn(page, 'Stand')).toBeEnabled({ timeout: 15_000 });
    if (help === 'check') await expect(line(page)).toHaveText(''); // not right after the move
    await btn(page, 'Stand').click();

    const tip = 'Worth knowing. Next time: stand on 14 against a 6.';
    await expect(line(page)).toHaveText(tip, { timeout: 30_000 });
    await expect(page.locator('[aria-live]')).toHaveCount(1);
    await expect(page.locator('.msg[aria-live="polite"]')).toContainText(`Round tip: ${tip}`);
    await expect(btn(page, 'Next hand')).toBeEnabled({ timeout: 30_000 });
    expect(await cut(page)).toEqual([]);
    expect(await place(page)).toEqual(before);
    await expectNoSeriousA11y(page, `${name}, the line at the results`);

    await btn(page, 'Next hand').click(); // the bet comes back by itself: that is the next bet, so the session takes the line's place
    await expect(btn(page, 'Undo')).toBeEnabled({ timeout: 15_000 });
    await expect(line(page)).toHaveText('Session $0 · 0 won, 0 lost · 50% correct moves');
    expect(await page.evaluate(() => window.said)).toEqual([`Round tip: ${tip}`]);
    expect(await cut(page)).toEqual([]);
    expect(await place(page)).toEqual(before);
    await expect(page.locator('.msg')).not.toContainText('Round tip');
  });

  test(`${name}: a right move gets a line too, and a chip takes it away (#252)`, async ({ page }) => {
    await sit(page, help);
    await placeBet(page);
    await btn(page, 'Deal').click();
    await standOut(page);
    await expect(line(page)).not.toHaveText('');
    await expect(line(page)).not.toContainText(/next time|session/i);
    await btn(page, 'Next hand').click();
    await expect(page.getByText('Place your bets', { exact: true })).toBeVisible();
    await expect(line(page)).not.toContainText('Session');
    await placeBet(page);
    await expect(line(page)).toContainText(/^Session [+-]?\$\d+ · \d won, \d lost · 100% correct moves$/);
  });
}

// The longest lines the code can write (roundTips.js LINES with the longest hand, count, summary and amounts).
const LONG_LINES = [
  'A win! Even so, from count +10, stand on soft 19 against an ace if no surrender.',
  'Worth knowing. From count +10, stand on soft 19 against an ace if no surrender.',
  'Three won, three lost, three surrendered, three pushed. Every hand played right.',
  "The split was right. The cards weren't: $99,899,999.50 down.",
];
const LONG_ROWS = [
  ['Session +$300,000 · 6 won, 4 lost · 92% correct moves', 'Suggested bet $100,000 per spot'],
  ['Session -$100,000 · 99 won, 99 lost · 100% correct moves', 'Suggested bet $99,899,001 per spot'],
];
const said = (text) => `<span class="tip-row tip-said">${text}</span>`;
const rows = (lines) => lines.map((text) => {
  const parts = text.split(' · ').map((part, i) => `<span class="tip-part">${i ? ' · ' : ''}${part.replace(/ moves$/, '<span class="tip-long"> moves</span>')}</span>`);
  return `<span class="tip-row">${parts.join('')}</span>`;
}).join('');

for (const [width, height] of [[320, 568], [568, 320]]) for (const help of ['coach', 'check']) {
  test(`at ${width}x${height} (${help}), three spots of $100,000: the round's line and the session line fit the tip bar (#252)`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await sit(page, help, { seed: 8956, startCredits: 5_000_000, handSpots: 3, strategyId: 'basic-dev' });
    await page.evaluate(() => document.fonts.ready);
    const before = await place(page);
    await btn(page, '$100,000 chip').click();
    for (const n of [1, 2, 3]) await page.getByRole('button', { name: new RegExp(`^Bet spot ${n},`) }).click();
    await btn(page, 'Deal').click();
    await standOut(page);
    await expect(line(page)).not.toHaveText('');
    expect.soft(await cut(page), 'the round\'s own line').toEqual([]);
    expect(await place(page)).toEqual(before);
    const real = await line(page).innerHTML();
    for (const text of LONG_LINES) {
      await line(page).evaluate((el, to) => { el.innerHTML = to; }, said(text));
      expect.soft(await cut(page), text).toEqual([]);
    }
    await line(page).evaluate((el, to) => { el.innerHTML = to; }, real);

    await btn(page, 'Next hand').click();
    await expect(page.getByText('Place your bets', { exact: true })).toBeVisible();
    await btn(page, '$100,000 chip').click();
    await page.getByRole('button', { name: /^Bet spot 1,/ }).click();
    await expect(line(page).locator('.tip-row')).toHaveCount(help === 'coach' ? 2 : 1);
    await expect(line(page)).toContainText(/Session [+-]?\$[\d,]+ · \d won, \d lost · \d+% correct/);
    expect.soft(await cut(page), 'the session this round made').toEqual([]);
    expect(await place(page)).toEqual(before);
    for (const parts of LONG_ROWS) {
      await line(page).evaluate((el, to) => { el.innerHTML = to; }, rows(help === 'coach' ? parts : parts.slice(0, 1)));
      expect.soft(await cut(page), parts.join(' / ')).toEqual([]);
    }
  });
}

// A figure that does not fit drops out whole: money and won/lost always show, "correct moves" (last) may go.
test('at 320 px an eight-figure session shows its money and rounds whole (#252)', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await sit(page, 'coach');
  await page.evaluate(() => document.fonts.ready);
  await line(page).evaluate((el, to) => { el.innerHTML = to; }, rows(['Session -$99,999,999.50 · 999 won, 999 lost · 100% correct moves', 'Suggested bet $25']));
  expect(await cut(page)).toEqual([]);
});

// Before the deal after a round (#252 round 2): the round's tip with the suggested bet under it, in a bar that never grows. A tip that needs both
// lines takes them: the bet's row is then wholly out of sight, never half of it.
for (const [width, height] of [[320, 568], [390, 844]]) {
  test(`at ${width}x${height} the round's tip keeps the suggested bet under it; a long tip wraps over it and the bar never grows (#252)`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await sit(page, 'coach', { strategyId: 'basic-dev' });
    await page.evaluate(() => document.fonts.ready);
    const before = await place(page);
    await placeBet(page);
    await btn(page, 'Deal').click();
    await standOut(page);
    await btn(page, 'Next hand').click();
    await expect(page.getByText('Place your bets', { exact: true })).toBeVisible();
    const row = line(page).locator('.tip-row');
    await expect(row).toHaveCount(2);
    await expect(row.nth(0)).toHaveClass(/\btip-said\b/);
    await expect(row.nth(1)).toHaveText(/^Suggested bet \$[\d,]+$/);
    // where the bet's row lies against the two lines there is room for
    const betRow = () => line(page).evaluate((el) => {
      const [box, bet] = [el, el.querySelectorAll('.tip-row')[1]].map((e) => e.getBoundingClientRect());
      return bet.bottom <= box.bottom + 0.5 ? 'shown' : bet.top >= box.bottom - 0.5 ? 'hidden' : 'half cut';
    });
    expect(await betRow()).toBe('shown');
    expect(await cut(page)).toEqual([]);
    expect(await place(page)).toEqual(before);
    for (const text of ['Nicely done!', ...LONG_LINES]) {
      await row.nth(0).evaluate((el, to) => { el.textContent = to; }, text);
      expect.soft(await cut(page), text).toEqual([]);
      expect.soft(await betRow(), text).not.toBe('half cut');
      expect.soft(await place(page), text).toEqual(before);
    }
  });
}
