import { test, expect, stubApi, seedRandom, login, placeBet, VEGAS } from './fixtures';
import { expectNoSeriousA11y } from './a11y';

// Strategy help (#3, #252): the tip line, Coach's underline and the line after a round ("check" = Post Round Tips), in a real browser. Seeds as in smoke.spec.js (Vegas, 6 decks, H17, US peek):
//   183: king of diamonds + 4 of clubs (14) against a 6; Hit draws the 5 of hearts (19); the dealer makes 19 (a push).
//   207: 10 of clubs + 6 of diamonds (16) against an ace, a dealer blackjack: insurance is offered.
const btn = (page, name) => page.getByRole('button', { name, exact: true });
const line = (page) => page.locator('.tip-line .tip-text');
const height = async (locator) => (await locator.boundingBox())?.height ?? 0;
// The page's one save bar saves the choices and the editors' drafts (#256); its answer is told in the page head.
const bar = (page) => page.getByRole('region', { name: 'Unsaved changes', exact: true });
const save = (page) => btn(page, 'Save changes').click();
const note = (page) => page.locator('.s-head .s-note');
// Coach's line on a key: a background strip along its bottom, or null where the key has none.
const underline = (key) => key.evaluate((el) => {
  const s = getComputedStyle(el);
  return s.backgroundImage.startsWith('linear-gradient') ? { height: s.backgroundSize.split(' ').at(-1), position: s.backgroundPosition } : null;
});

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

test('Strategy help is off until picked on /stats, which Settings links to; saved from the bar, it brings the line to the table (#3, #252, #256)', async ({ page }) => {
  const api = await sit(page, 'off');
  await expect(page.locator('.tip-line')).toBeEmpty();
  expect(await height(page.locator('.tip-line'))).toBe(0);

  await btn(page, 'Settings').click();
  await page.getByRole('button', { name: /^Gameplay/ }).click();
  await page.getByRole('link', { name: 'Strategy settings' }).click();
  await page.getByRole('radiogroup', { name: 'Strategy help' }).getByRole('radio', { name: 'Coach' }).click();
  await page.getByRole('radiogroup', { name: 'Strategy', exact: true }).getByRole('radio', { name: 'Basic + deviations' }).click();
  await expect(bar(page)).toContainText('2 unsaved changes');
  expect(api.saves).toEqual([]); // drafts until the bar saves them
  await expectNoSeriousA11y(page, '/stats, Strategy settings with the save bar');
  await save(page);
  await expect.poll(() => api.saves.at(-1)).toMatchObject({ strategyHelp: 'coach', strategyId: 'basic-dev' });
  await expect(note(page)).toHaveText('Saved');
  await expect(bar(page)).toHaveCount(0);
  await expectNoSeriousA11y(page, '/stats, Strategy settings saved');
  await btn(page, 'Table').click();

  await expect(line(page)).toHaveText('Suggested bet $10'); // the deviations ramp in units of the $1,000 balance (#260), before the deal
  expect(await height(page.locator('.tip-line'))).toBe(page.viewportSize().height <= 520 ? 24 : 28);
});

test('Coach: the line, the underline on the key and the why; the line keeps its height between hands (#3, #252)', async ({ page }) => {
  await sit(page, 'coach');
  const dock = page.locator('.dock');
  const tall = await height(page.locator('.tip-line'));
  const dockAt = await dock.boundingBox();
  await expect(line(page)).toHaveText(''); // no decision yet

  await deal(page);
  await expect(line(page)).toHaveText('Stand', { timeout: 15_000 });
  const stay = btn(page, 'Stand');
  await expect(stay).toHaveClass(/\brec\b/);
  await expect(stay).toHaveAccessibleDescription('Recommended');
  expect(await underline(stay), 'the line is drawn').toMatchObject({ height: '3px' });
  expect(await underline(btn(page, 'Hit')), 'and on no other key').toBeNull();
  await expect(page.locator('.tip-b, .tip-label')).toHaveCount(0); // basic strategy itself: no "b", no label
  await expect(page.locator('.key.rec')).toHaveCount(1);
  await expect(page.locator('[aria-live]')).toHaveCount(1);
  await expectNoSeriousA11y(page, 'Coach on your turn');

  const why = btn(page, 'Why this move');
  await expect(why).toHaveText('i');
  const reason = page.getByRole('note');
  await why.click();
  await expect(reason).toHaveText('The dealer\'s 6 busts often. Don\'t bust first.');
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
  await expect(line(page)).toHaveText(/^[A-Z].+[.!]$/); // the round's line (roundtips.spec.js has its words)
  await expect(line(page)).not.toContainText(/next time/i);
  expect(await height(page.locator('.tip-line'))).toBe(tall);
  await nextHand(page);
  await placeBet(page); // the next bet takes the line away
  await expect(line(page)).toHaveText(/^Session [+-]?\$\d+ · \d won, \d lost · 100% correct moves$/);
  expect(await height(page.locator('.tip-line'))).toBe(tall);
  expect(await dock.boundingBox()).toEqual(dockAt);
});

test('Coach at the offers says the answer and underlines No thanks (#3, #252)', async ({ page }) => {
  await sit(page, 'coach', { seed: 207 });
  await deal(page);
  await expect(line(page)).toHaveText('No insurance', { timeout: 15_000 });
  const none = page.getByRole('group', { name: 'Offers' }).getByRole('button', { name: 'No thanks' });
  await expect(none).toHaveClass(/\brec\b/);
  await expect(none).toHaveAccessibleDescription('Recommended');
  await expect(page.locator('.key.rec')).toHaveCount(1);
  expect(await underline(none)).toMatchObject({ height: '3px' });
  await expectNoSeriousA11y(page, 'Coach at the offers');
});

test('Post Round Tips: quiet during the hand, then what the strategy wanted, read once in other words (#3, #252)', async ({ page }) => {
  await sit(page, 'check');
  await deal(page);
  await expect(btn(page, 'Hit')).toBeEnabled({ timeout: 15_000 });
  await expect(line(page)).toHaveText('');
  await expect(page.locator('.key.rec')).toHaveCount(0);

  await btn(page, 'Hit').click(); // 14 against a 6: the chart stands
  await expect(btn(page, 'Stand')).toBeEnabled({ timeout: 15_000 });
  await expect(line(page)).toHaveText(''); // not right after the move
  await btn(page, 'Stand').click(); // 19: right
  await expect(line(page)).toHaveText('Worth knowing. Next time: stand on 14 against a 6.', { timeout: 30_000 });
  await expect(page.locator('.msg[aria-live="polite"] .sr-only').last()).toHaveText('Round tip: Worth knowing. Next time: stand on 14 against a 6.');
  await expect(page.locator('[aria-live]')).toHaveCount(1);
  await expectNoSeriousA11y(page, 'Post Round Tips after a move that differs');

  await nextHand(page);
  await placeBet(page);
  await expect(line(page)).toHaveText('Session $0 · 0 won, 0 lost · 50% correct moves');
});

test('the open table menu lies over the tip line, and the "i" keeps a 44 px hit area over the dock (#3, #252)', async ({ page }) => {
  await page.setViewportSize({ width: 568, height: 320 }); // a short screen: the menu reaches past the tip line
  await sit(page, 'coach');
  await deal(page);
  const why = btn(page, 'Why this move');
  await expect(why).toBeVisible({ timeout: 15_000 });
  const b = await why.boundingBox();
  const [cx, cy] = [b.x + b.width / 2, b.y + b.height / 2];
  // 44 x 44 px, mostly above the circle: four points 43 px apart down and across it
  const hit = await why.evaluate((el, points) => points.map(([x, y]) => el.contains(document.elementFromPoint(x, y))), [[cx, cy - 31], [cx, cy + 11], [cx - 21, cy - 9], [cx + 21, cy - 9]]);
  expect(hit, 'the ends of the 44 px hit area').toEqual([true, true, true, true]);

  await btn(page, 'Menu').click();
  const tip = await page.locator('.tip-line').boundingBox();
  const inMenu = await page.locator('.menu').evaluate((menu, y) => {
    const { left, width, bottom } = menu.getBoundingClientRect();
    return bottom > y && menu.contains(document.elementFromPoint(left + width / 2, y));
  }, tip.y + tip.height / 2);
  expect(inMenu, 'the menu, not the tip line, takes a tap at the line\'s height').toBe(true);
});

// The longest wordings each kind of help can write must show whole on the narrowest screen. Coach names only the moves during a turn
// (#252); Post Round Tips writes after a round only, as Coach does too. roundtips.spec.js has the session and next-bet rows.
const AFTER = [
  'A win! Even so, from count +10, stand on soft 19 against an ace if no surrender.',
  'Worth knowing. From count +10, stand on soft 19 against an ace if no surrender.',
  'Three won, three lost, three surrendered, three pushed. Every hand played right.',
  "The split was right. The cards weren't: $99,899,999.50 down.",
];
const LONGEST = { check: AFTER, coach: ['No insurance · No surrender', 'No even money · No surrender', ...AFTER] };
for (const help of ['check', 'coach']) test(`the longest ${help} tip lines are not cut at 320 px (#3)`, async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await sit(page, help);
  await page.evaluate(() => document.fonts.ready);
  const cut = [];
  for (const text of LONGEST[help]) {
    // one line or two (#250): nothing past its sides, and no third line past the tip line's height
    // a round's tip as TipLine draws it (.tip-said): wrapped, and clipped past two lines, so its own height must fit too
    const over = await line(page).evaluate((el, words) => {
      el.innerHTML = words.startsWith('No ') ? '' : '<span class="tip-row tip-said"></span>';
      (el.firstElementChild ?? el).textContent = words;
      const said = el.querySelector('.tip-said');
      return Math.max(el.scrollWidth - el.clientWidth, el.offsetHeight - el.closest('.tip-line').clientHeight, said ? said.offsetHeight - el.clientHeight : 0);
    }, text);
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
  await expect(cell).toHaveAccessibleName('Hard 14 vs 6: Hit. Changed from basic (Stand)');
  await page.locator('label.sw', { hasText: 'Suggest a bet' }).click(); // the checkbox sits under its track: tap the row
  await page.getByLabel('Unit', { exact: true }).fill('10');
  await save(page);
  await expect(note(page)).toHaveText('Saved');
  const [{ id, body }] = api.strategyPuts;
  expect(body).toEqual({ name: 'My e2e strategy', chart: expect.stringMatching(/^[HSDdPpRrq]{340}$/), deviations: false, betRamp: '10:1,1,2,4,8' });
  expect(body.chart[94], 'hard 14 against a 6').toBe('H');

  await strategyRadio(page, 'My e2e strategy').click();
  await save(page);
  await expect.poll(() => api.saves.at(-1)).toMatchObject({ strategyId: id });
  await btn(page, 'Table').click();
  await expect(line(page)).toHaveText('Suggested bet $10'); // its own ramp
  await deal(page);
  await expect(line(page)).toHaveText('Hit', { timeout: 15_000 });
  await expect(btn(page, 'Hit')).toHaveClass(/\brec\b/);
  // its own play: a grey "b", said in words, and the label that says why it is grey
  await expect(page.locator('.tip-b')).toHaveClass(/\bdiffers\b/);
  await expect(page.locator('.tip-b .sr-only')).toHaveText('Not what basic strategy says');
  await expect(page.locator('.tip-label')).toHaveText('Your rule');
  await expectNoSeriousA11y(page, 'Coach, a play of the player\'s own');
  await btn(page, 'Why this move').click();
  await expect(page.getByRole('note')).toHaveText('Your chart says hit. Basic strategy says stand.');
  await page.keyboard.press('Escape');
  await btn(page, 'Stand').click();
  await expect(btn(page, 'Next hand')).toBeEnabled({ timeout: 30_000 });

  await page.reload();
  await openStrategy(page);
  await btn(page, 'Edit My e2e strategy').click();
  await expect(cell).toHaveAttribute('data-code', 'H');
  await expect(cell).toHaveAttribute('data-differs', 'true');
  await expect(page.locator('.cc[data-differs]')).toHaveCount(1);
  await expect(page.getByLabel('Name', { exact: true })).toHaveValue('My e2e strategy');
  await expect(page.getByLabel('Unit', { exact: true })).toHaveValue('10');
  await expect(strategyRadio(page, 'My e2e strategy')).toBeChecked(); // the pick came back with the account's settings
  await btn(page, 'Delete').click();
  await page.getByRole('dialog', { name: 'Delete strategy?' }).getByRole('button', { name: 'Delete strategy' }).click();
  await expect(page.getByText('None of your own yet')).toBeVisible();
  await expect(strategyRadio(page, 'Basic strategy')).toHaveAttribute('aria-checked', 'true');
  expect(api.strategyDeletes).toEqual([id]);
  await expect.poll(() => api.saves.at(-1)).toMatchObject({ strategyId: 'basic' });
});

test('Post Round Tips grades against a saved strategy of the player\'s own (#3, #252)', async ({ page }) => {
  const mine = { id: '0f8fad5b-d9cb-469f-a165-70867728950e', name: 'My e2e strategy', chart: 'H'.repeat(340), deviations: false, betRamp: null };
  await stubApi(page, { settings: { ...VEGAS, playTimeout: 250, strategyHelp: 'check', strategyId: mine.id }, strategies: [mine] });
  await seedRandom(page, 183);
  await login(page);
  await deal(page);
  await btn(page, 'Stand').click({ timeout: 15_000 }); // right by basic strategy, a miss by this one
  await expect(line(page)).toContainText(/next time[:,]? hit 14 against a 6( if no \w+)?\.$/i, { timeout: 30_000 });
  await expect(page.locator('.msg[aria-live="polite"] .sr-only').last()).toContainText('Round tip: ');
  await nextHand(page);
  await placeBet(page);
  await expect(line(page)).toContainText(/ · 0% correct moves$/);
});

test('a slow save holds the bar and the editor\'s buttons, which still fit 320 px (#238, #256)', async ({ page }) => {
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
  await save(page);

  await expect(btn(page, 'Save changes')).toHaveAttribute('aria-disabled', 'true');
  await expect(bar(page)).toContainText('1 unsaved change');
  await expect(btn(page, 'Delete')).toHaveAttribute('aria-disabled', 'true');
  await expect(btn(page, 'Edit My e2e strategy')).toHaveAttribute('aria-disabled', 'true');
  await btn(page, 'Save changes').click({ force: true }); // held: a second press sends nothing
  // Save was just pressed and a .btn grows back from scale(.97): measured mid-way, webkit once read 43.86 px of 44.
  await page.locator('.ed-act').evaluate((row) => Promise.allSettled(row.getAnimations({ subtree: true }).map((a) => a.finished)));
  const keys = await page.locator('.ed-act button, .dirty button').evaluateAll((list) => list.map((el) => {
    const { left, right, height } = el.getBoundingClientRect();
    return { name: el.textContent, height, out: Math.max(el.scrollWidth - el.clientWidth, -left, right - document.documentElement.clientWidth) };
  }));
  expect(keys.map((k) => k.name)).toEqual(['Duplicate', 'Delete', 'Close', 'Discard', 'Save changes']);
  expect(keys.filter((k) => k.out > 0 || k.height < 44)).toEqual([]);
  const over = await page.locator('.ed-act').evaluate((row) => Math.max(...[row, row.closest('.stats'), document.documentElement].map((el) => el.scrollWidth - el.clientWidth)));
  expect(over).toBe(0);

  answer();
  await expect(note(page)).toHaveText('Saved');
  await expect(bar(page)).toHaveCount(0);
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
  await save(page);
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
  await expect(btn(page, 'Save changes')).not.toHaveAttribute('aria-disabled', 'true');

  await page.unroute('http://api.e2e.test/api/player/me/strategies/*', expired); // the new session saves it
  await save(page);
  await expect(note(page)).toHaveText('Saved');
  expect(api.strategyPuts).toHaveLength(1);
  expect(api.strategyPuts[0]).toMatchObject({ id: mine.id, body: { name: 'Renamed while expired' } });
  await expect(page.getByRole('button', { name: /^Strategy/ })).not.toContainText('unsaved changes');
});

// ---- #252: the two ways Coach marks its move, and the tip bar's colours ----
test('Suggested move: dimmed but focusable without Coach; "Tip bar only", saved, leaves the keys unmarked (#252)', async ({ page }) => {
  const api = await sit(page, 'off');
  await openStrategy(page);
  const hint = page.getByRole('radiogroup', { name: 'Suggested move' });
  const tipbar = hint.getByRole('radio', { name: 'Tip bar only' });
  await expect(tipbar).toHaveAttribute('aria-disabled', 'true');
  await tipbar.focus();
  await expect(tipbar).toBeFocused();
  await tipbar.click({ force: true }); // aria-disabled: a tap changes nothing
  await expect(hint.getByRole('radio', { name: 'Underline' })).toHaveAttribute('aria-checked', 'true');
  await expect(page.locator('#nt-moveHint')).toHaveText('Only with Coach, which shows the move before you play.');
  await expectNoSeriousA11y(page, '/stats, Suggested move dimmed');

  await page.getByRole('radiogroup', { name: 'Strategy help' }).getByRole('radio', { name: 'Coach' }).click();
  await expect(tipbar).not.toHaveAttribute('aria-disabled', 'true');
  await tipbar.click();
  await expect(page.locator('#nt-moveHint')).toHaveText('Nothing on the buttons; the tip bar says it.');
  for (const box of await hint.getByRole('radio').evaluateAll((list) => list.map((el) => el.getBoundingClientRect().toJSON()))) {
    expect(box.height).toBeGreaterThanOrEqual(44);
    expect(box.right).toBeLessThanOrEqual(page.viewportSize().width);
  }
  await expectNoSeriousA11y(page, '/stats, Suggested move picked');
  await save(page);
  await expect.poll(() => api.saves.at(-1)).toMatchObject({ strategyHelp: 'coach', moveHint: 'tipbar' });
  await btn(page, 'Table').click();
  await deal(page);
  await expect(line(page)).toHaveText('Stand', { timeout: 15_000 });
  await expect(btn(page, 'Stand')).toBeEnabled();
  await expect(page.locator('.key.rec')).toHaveCount(0);
  await expect(btn(page, 'Stand')).toHaveAccessibleDescription('Recommended'); // a screen reader is still told (#252 round 2)
  expect(await underline(btn(page, 'Stand'))).toBeNull();
});

// The line's colour against the key just beside it, and the "b" and labels against the tip bar, as painted: the ancestors' backgrounds are
// laid over each other on a canvas, so see-through tints count. axe does not judge a line (3:1 for a mark, 4.5:1 for words).
const contrast = (locator, what) => locator.evaluate((el, what) => {
  const c = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true });
  const paint = (colour) => { c.fillStyle = colour; c.fillRect(0, 0, 1, 1); };
  const read = () => [...c.getImageData(0, 0, 1, 1).data].slice(0, 3);
  const chain = [];
  for (let e = el; e; e = e.parentElement) chain.unshift(getComputedStyle(e).backgroundColor);
  paint('#000');
  chain.forEach(paint);
  const under = read();
  const style = getComputedStyle(el);
  const line = style.getPropertyValue('--line-ink').trim();
  paint(what === 'line' ? (line.toLowerCase() === 'currentcolor' ? style.color : line) : style.color);
  const over = read();
  const light = (rgb) => rgb.map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
  const [a, b] = [light(over), light(under)].sort((x, y) => y - x);
  return (a + 0.05) / (b + 0.05);
}, what);
const FELTS = ['green', 'blue', 'red'];
const inEveryFelt = async (page, fn) => {
  for (const felt of FELTS) {
    await page.locator('html').evaluate((el, to) => { el.dataset.felt = to; }, felt);
    await fn(felt);
  }
};

for (const mode of ['dark', 'light']) {
  test(`the underline reads on every kind of key, in every felt, ${mode} (#252)`, async ({ page }) => {
    const marked = page.locator('.key.rec');
    const check = async (label) => {
      await expect(marked).toHaveCount(1);
      await inEveryFelt(page, async (felt) => {
        await page.mouse.move(2, 2); // no hover
        await expect.poll(() => contrast(marked, 'line'), `${mode} ${felt} ${label}`).toBeGreaterThanOrEqual(3);
      });
    };
    await sit(page, 'coach', { mode });
    await expect(page.locator('html')).toHaveAttribute('data-mode', mode);
    await deal(page);
    await expect(btn(page, 'Stand')).toBeEnabled({ timeout: 15_000 });
    await check('Stand');
    await expectNoSeriousA11y(page, `underline, ${mode}`);
  });

  for (const { seed, settings, label } of [
    { seed: 207, settings: {}, label: 'No thanks' },
    { seed: 207, settings: { surrender: 'early' }, label: 'the Surrender offer' },
    { seed: 1522024, settings: {}, label: 'Split' },
  ]) {
    test(`the underline on ${label} reads in every felt, ${mode} (#252)`, async ({ page }) => {
      await sit(page, 'coach', { seed, mode, ...settings });
      await deal(page);
      await expect(page.locator('.key.rec')).toHaveCount(1, { timeout: 15_000 });
      await expect(page.locator('.key.rec')).not.toHaveAttribute('aria-disabled', 'true');
      await inEveryFelt(page, async (felt) => {
        await page.mouse.move(2, 2);
        await expect.poll(() => contrast(page.locator('.key.rec'), 'line'), `${mode} ${felt}`).toBeGreaterThanOrEqual(3);
      });
    });
  }

  test(`the "b", both ways, and every label pass contrast in every felt, ${mode} (#252)`, async ({ page }) => {
    await sit(page, 'coach', { mode, strategyId: 'basic-dev' });
    await deal(page);
    const b = page.locator('.tip-b');
    await expect(b).toHaveClass(/\bsame\b/, { timeout: 15_000 });
    await expect(b.locator('.sr-only')).toHaveText('Same as basic strategy');
    await expect(page.locator('.tip-label')).toHaveCount(0);
    await inEveryFelt(page, async (felt) => {
      await expectNoSeriousA11y(page, `tip bar, blue b, ${mode} ${felt}`);
      expect(await contrast(b, 'words'), `blue b ${felt}`).toBeGreaterThanOrEqual(4.5);
      // the other states wear the same markup: the classes and words are set on the real pieces to measure their colours
      await b.evaluate((el) => { el.className = 'tip-b differs'; });
      expect(await contrast(b, 'words'), `grey b ${felt}`).toBeGreaterThanOrEqual(4.5);
      for (const [kind, words] of [['count', 'Count +4'], ['rule', 'Your rule'], ['blocked', "Can't double"], ['close', 'Nearly even odds']]) {
        await page.locator('.tip-tip').evaluate((el, { kind, words }) => el.insertAdjacentHTML('beforeend', `<span class="tip-label ${kind}">${words}</span>`), { kind, words });
        expect(await contrast(page.locator('.tip-label'), 'words'), `${kind} label ${felt}`).toBeGreaterThanOrEqual(4.5);
        await expectNoSeriousA11y(page, `tip bar, grey b and ${kind}, ${mode} ${felt}`);
        await page.locator('.tip-label').evaluate((el) => el.remove());
      }
      await b.evaluate((el) => { el.className = 'tip-b same'; });
    });
  });
}

// Real offer answers, with their label, on the narrow phones: the words take two 12 px lines at most and stay inside the bar (#250, #252).
// Seeds: 8956 three spots against an ace with a player's own chart ("Your rule"); 407 and 60 basic strategy where the odds make it a "Nearly even odds".
const all = (letter) => ({ id: '0f8fad5b-d9cb-469f-a165-70867728950e', name: 'Mine', chart: letter.repeat(340), deviations: false, betRamp: null });
const ASKED = [
  { name: 'own chart, surrender all', seed: 8956, spots: 3, chart: all('R'), labelled: 2 }, // spot 1 is basic strategy's own answer
  { name: 'own chart, hit all', seed: 8956, spots: 3, chart: all('H') },
  { name: 'basic, one close spot', seed: 407, spots: 1 },
  { name: 'basic, three spots, a close one', seed: 60, spots: 3 },
];
for (const [width, height_] of [[320, 568], [360, 640], [390, 844], [430, 932]]) for (const { name, seed, spots, chart, labelled = 1 } of ASKED) {
  test(`at ${width}x${height_}, ${name}: the offer words and label stay inside the tip bar (#252)`, async ({ page }) => {
    await page.setViewportSize({ width, height: height_ });
    await stubApi(page, { startCredits: 5000, settings: { ...VEGAS, playTimeout: 250, strategyHelp: 'coach', showOdds: true, surrender: 'early', handSpots: spots, ...(chart && { strategyId: chart.id }) }, strategies: chart ? [chart] : [] });
    await seedRandom(page, seed);
    await login(page);
    await btn(page, '$25 chip').click();
    for (let n = 1; n <= spots; n++) await page.getByRole('button', { name: new RegExp(`^Bet spot ${n},`) }).click();
    await btn(page, 'Deal').click();
    const none = page.getByRole('group', { name: 'Offers' }).getByRole('button', { name: /^No thanks/ });
    for (let n = 1; n <= spots; n++) {
      // the tip is the answer alone (#252): which spot is asked is in the screen-reader prefix of the message line
      if (spots > 1) await expect(page.locator('.msg')).toContainText(`Spot ${n}:`, { timeout: 15_000 });
      await expect(line(page)).not.toContainText(/spot \d|hand \d/i);
      await expect(none).toBeEnabled({ timeout: 15_000 });
      await expect(page.locator('.tip-bust')).toBeVisible(); // the figures are in, and with them any label they bring
      await page.evaluate(() => document.fonts.ready);
      // one spot is known to have a label; on a pair the "Nearly even odds" one comes with Split's figure, after the bust chance
      if (n === labelled) await expect(page.locator('.tip-label')).toBeVisible();
      const [bar, words] = [await page.locator('.tip-line').boundingBox(), await page.locator('.tip-tip').boundingBox()];
      const said = `spot ${n}: "${await page.locator('.tip-tip').textContent()}"`;
      expect.soft(words.height, `${said}: two lines at most`).toBeLessThanOrEqual(26);
      expect.soft(words.y, `${said}: inside the top`).toBeGreaterThanOrEqual(bar.y - 1);
      expect.soft(words.y + words.height, `${said}: inside the bottom`).toBeLessThanOrEqual(bar.y + bar.height + 1);
      await none.click();
    }
  });
}

// The builder (#252): colours, the key, painting, resets and count marks, in a real browser.
const builder = async (page) => {
  await stubApi(page, { settings: { ...VEGAS, playTimeout: 250, dealerHitsSoft17: false } });
  await login(page);
  await openStrategy(page);
  await btn(page, 'New strategy').click();
};
const tool = (page, name) => page.getByRole('radiogroup', { name: 'Tapping a cell' }).getByRole('radio', { name, exact: true });
const at = (page, cell) => page.locator(`[data-cell="${cell}"]`);
const sideways = (page) => page.evaluate(() => Math.max(...[document.documentElement, document.querySelector('.stats')].map((el) => el.scrollWidth - el.clientWidth)));

test('the builder at 320 px: pick a move, tap cells, reset one and the chart, with nothing cut or scrolling sideways (#252)', async ({ page, hasTouch }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await builder(page);
  const press = (locator) => locator[hasTouch ? 'tap' : 'click']();
  await page.locator('label.sw', { hasText: 'Deviations' }).click();
  await expect(at(page, 'h16v10')).toHaveAttribute('data-count', '+1');
  // the count mark is drawn under the letter, inside the cell
  expect(await at(page, 'h16v10').evaluate((el) => [getComputedStyle(el, '::after').content, el.scrollHeight <= el.clientHeight, el.scrollWidth <= el.clientWidth]))
    .toEqual([expect.stringMatching(/Rh.*\+1/s), true, true]);

  const part = (name) => page.getByRole('radiogroup', { name: 'Chart' }).getByRole('radio', { name });
  await press(part(/^Pairs/)); // the only part with every tool (#252)
  const palette = page.locator('.ed-pal button');
  await expect(palette).toHaveCount(11);
  expect(await palette.evaluateAll((list) => list.filter((el) => el.getBoundingClientRect().height < 44 || el.scrollWidth > el.clientWidth).map((el) => el.getAttribute('aria-label')))).toEqual([]);
  const status = page.locator('.ed-tools p');
  const cut = [];
  for (const name of await palette.evaluateAll((list) => list.map((el) => el.getAttribute('aria-label')))) {
    await press(tool(page, name));
    await expect(tool(page, name)).toHaveAttribute('aria-checked', 'true');
    const over = await status.evaluate((el) => el.scrollWidth - el.clientWidth);
    if (over > 0) cut.push(`${await status.textContent()} (${over} px)`);
  }
  expect.soft(cut, 'the line over the tools is not cut').toEqual([]);

  await press(part(/^Hard/));
  await press(tool(page, 'Stand'));
  await press(at(page, 'h11v6'));
  await press(at(page, 'h11v7'));
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(at(page, 'h11v6')).toHaveAttribute('data-code', 'S');
  await expect(at(page, 'h11v7')).toHaveAttribute('data-differs', 'true');
  const ring = (cell) => at(page, cell).evaluate((el) => { const s = getComputedStyle(el, '::before'); return s.content === 'none' ? null : `${s.borderTopWidth} ${s.borderTopStyle}`; });
  expect([await ring('h11v6'), await ring('h11v8')]).toEqual(['2px solid', null]);
  await press(tool(page, 'Reset cell'));
  await press(at(page, 'h11v7'));
  await expect(page.locator('.cc[data-differs]')).toHaveCount(1);
  await expect(at(page, 'h11v7')).toHaveAttribute('data-code', 'D');

  await press(btn(page, 'Reset chart'));
  const dialog = page.getByRole('dialog', { name: 'Reset the whole chart?' });
  await expect(dialog).toBeInViewport({ ratio: 1 });
  await expectNoSeriousA11y(page, 'the reset question');
  await press(dialog.getByRole('button', { name: 'Keep my changes' }));
  await expect(page.locator('.cc[data-differs]')).toHaveCount(1);
  await press(btn(page, 'Reset chart'));
  await press(dialog.getByRole('button', { name: 'Reset chart' }));
  await expect(page.locator('.cc[data-differs]')).toHaveCount(0);
  await expect(btn(page, 'Reset chart')).toHaveAttribute('aria-disabled', 'true');
  expect(await sideways(page)).toBe(0);
  await expectNoSeriousA11y(page, 'the builder');

  await press(tool(page, 'Open cell'));
  await press(at(page, 'h16v10'));
  await expect(page.getByRole('dialog', { name: 'Hard 16 vs 10' })).toContainText('Count rule: at count +1 or more, stand when you can\'t surrender');
  await expectNoSeriousA11y(page, 'the cell picker with a count rule');
});

test('the chart is one keyboard grid: no cell the arrows reach lies under the page head, the column headings or the tools (#252)', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await builder(page);
  await at(page, 'h5v2').focus();
  const covered = [];
  const walk = async (key, times) => {
    for (let i = 0; i < times; i++) {
      await page.keyboard.press(key);
      const bad = await page.evaluate(() => {
        const el = document.activeElement;
        const r = el.getBoundingClientRect();
        const hidden = [[r.x + r.width / 2, r.y + 2], [r.x + r.width / 2, r.bottom - 2]].some(([x, y]) => document.elementFromPoint(x, y) !== el);
        return hidden ? el.dataset.cell : null;
      });
      if (bad) covered.push(`${key} to ${bad}`);
    }
  };
  await walk('ArrowDown', 15);
  await expect(at(page, 'h20v2')).toBeFocused();
  await walk('End', 1);
  await walk('ArrowUp', 15);
  await expect(at(page, 'h5vA')).toBeFocused();
  await walk('Home', 1);
  expect(covered).toEqual([]);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog', { name: 'Hard 5 vs 2' })).toBeVisible();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(at(page, 'h5v2')).toBeFocused();
  await expect(at(page, 'h5v2')).toHaveAttribute('data-code', 'S');
  // the tools: Tab leaves the grid in one press and the arrows pick
  await page.keyboard.press('Tab');
  await expect(tool(page, 'Open cell')).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(tool(page, 'Hit')).toBeFocused();
  await expect(tool(page, 'Hit')).toHaveAttribute('aria-checked', 'true');
});

// axe does not read letters drawn by CSS, so the colours are measured here.
test('every move\'s letters, the outline and the picked tool keep their contrast in all felts, dark and light (#252)', async ({ page }) => {
  await builder(page);
  await page.locator('label.sw', { hasText: 'Deviations' }).click();
  await page.getByRole('radiogroup', { name: 'Chart' }).getByRole('radio', { name: /^Pairs/ }).click(); // the only part with every tool (#252)
  for (const [i, name] of ['Hit', 'Stand', 'Double, else hit', 'Double, else stand', 'Split', 'Split if you can double after, else hit', 'Surrender, else hit', 'Surrender, else stand', 'Surrender, else split'].entries()) {
    await tool(page, name).click();
    await at(page, `p${2 + i}v2`).click();
    await at(page, `p${2 + i}v3`).click();
  }
  await expect.poll(() => page.locator('.cc[data-differs]').count()).toBeGreaterThan(9);
  const bad = [];
  for (const mode of ['dark', 'light']) {
    for (const felt of ['green', 'blue', 'red']) {
      await page.locator('html').evaluate((el, look) => Object.assign(el.dataset, look), { mode, felt });
      for (const picked of ['Open cell', 'Hit', 'Stand', 'Split', 'Surrender, else hit', 'Double, else hit', 'Reset cell']) {
        await tool(page, picked).click();
        bad.push(...(await page.evaluate(() => {
          const rgb = (colour) => colour.match(/[\d.]+/g).slice(0, 4).map(Number);
          const light = (colour) => { const [r, g, b] = rgb(colour).map((v) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
          const ratio = (a, b) => { const [hi, lo] = [light(a), light(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };
          const found = [];
          const need = (what, a, b, min) => { if ((rgb(a)[3] ?? 1) < 1 || (rgb(b)[3] ?? 1) < 1 || ratio(a, b) < min) found.push(`${what}: ${a} on ${b} is ${ratio(a, b).toFixed(2)} (needs ${min})`); };
          const coloured = document.querySelectorAll('.cc, .ed-key li[data-code] .mv, .ed-pal button');
          for (const el of coloured) {
            const s = getComputedStyle(el);
            const name = el.dataset.code ?? el.dataset.tool;
            need(`letters of ${name}`, s.color, s.backgroundColor, 4.5);
            if (el.matches('.cc[data-differs]')) need(`outline on ${name}`, getComputedStyle(el, '::before').borderTopColor, s.backgroundColor, 3);
          }
          const around = getComputedStyle(document.querySelector('.ed-tools')).backgroundColor;
          need('the line over the tools', getComputedStyle(document.querySelector('.ed-tools p')).color, around, 4.5);
          need('the frame of the picked tool', getComputedStyle(document.querySelector('.ed-pal [aria-checked="true"]')).borderTopColor, around, 3);
          need('the key\'s words', getComputedStyle(document.querySelector('.ed-key')).color, around, 4.5);
          need('the key\'s outline sample', getComputedStyle(document.querySelector('.ed-key .ring'), '::before').borderTopColor, around, 3);
          return found;
        })).map((line) => `${mode} ${felt}, ${picked} picked: ${line}`));
      }
      await tool(page, 'Open cell').click();
      await expectNoSeriousA11y(page, `the builder, ${mode} ${felt}`);
    }
  }
  expect([...new Set(bad)]).toEqual([]);
});

// At 320 px the chart's own section widens so every cell is 27 px or more (#252 round 2); the other Analytics sections stay where they were.
test('at 320 px every chart cell is at least 27 px wide, nothing scrolls sideways and the other sections do not move (#252)', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await sit(page, 'coach');
  await openStrategy(page);
  const boxes = () => page.locator('.stats .sec').evaluateAll((list) => list.filter((el) => !el.querySelector('.ed .chart'))
    .map((el) => { const r = el.getBoundingClientRect(); return `${el.querySelector('h2').textContent} ${Math.round(r.x)} ${Math.round(r.width)}`; }));
  const before = await boxes();
  await btn(page, 'New strategy').click();
  for (const name of [/^Hard/, /^Soft/, /^Pairs/]) {
    await page.getByRole('radiogroup', { name: 'Chart' }).getByRole('radio', { name }).click();
    await expect(page.locator('.cc').first()).toBeVisible();
    const widths = await page.locator('.cc').evaluateAll((list) => list.filter((el) => el.getClientRects().length).map((el) => el.getBoundingClientRect().width));
    expect(widths.length, String(name)).toBeGreaterThanOrEqual(80);
    expect(Math.min(...widths), String(name)).toBeGreaterThanOrEqual(27);
    expect(await sideways(page), String(name)).toBe(0);
  }
  const after = await boxes();
  expect(after).toHaveLength(before.length - 1);
  expect(before).toEqual(expect.arrayContaining(after));
});

test('Bet suggestions off on /stats: saved, still off after a reload, and Coach suggests no bet (#252)', async ({ page }) => {
  const api = await sit(page, 'coach', { strategyId: 'basic-dev' });
  await expect(line(page)).toHaveText('Suggested bet $10');
  await openStrategy(page);
  const toggle = page.getByRole('switch', { name: /^Bet suggestions/ });
  await expect(toggle).toBeChecked();
  await toggle.press('Space');
  await save(page);
  await expect.poll(() => api.saves.at(-1)).toMatchObject({ suggestBets: false });
  await page.reload(); // still on /stats, its sections closed again
  await page.getByRole('button', { name: /^Strategy/ }).click();
  await expect(toggle).not.toBeChecked();
  await btn(page, 'Table').click();
  await placeBet(page);
  await expect(page.locator('.tip-line')).toHaveClass(/\bon\b/);
  await expect(page.locator('.tip-line')).not.toContainText('Suggested');
});

// The strategy settings moved to /stats > Strategy (#252): on a narrow phone every choice is whole, 44 px high, and nothing scrolls sideways.
for (const width of [320, 375]) {
  test(`the strategy settings on /stats fit ${width} px with 44 px targets (#252)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 667 });
    await sit(page, 'coach');
    await openStrategy(page);
    const picks = page.locator('.stats :is([data-pick-help], [data-pick-hint], [data-pick-strategy], [data-pick-betting], .sw)');
    await expect(picks).toHaveCount(15); // 3 help, 2 hint, 2 strategies, 6 betting, 2 switches
    const bad = await picks.evaluateAll((list) => list.map((el) => [el.textContent.trim().slice(0, 30), el.getBoundingClientRect()])
      .filter(([, r]) => r.height < 44 || r.left < 0 || r.right > innerWidth).map(([name, r]) => `${name} ${Math.round(r.width)}x${Math.round(r.height)} at ${Math.round(r.left)}`));
    expect(bad).toEqual([]);
    expect(await page.evaluate(() => Math.max(...[document.documentElement, document.querySelector('.stats')].map((el) => el.scrollWidth - el.clientWidth)))).toBeLessThanOrEqual(0);
  });
}

// ---- #256 C16: the button that opened an editor closes it. C18: /stats > Strategy saves from one bar and asks before it is left. ----
const ALPHA = { id: '0f8fad5b-d9cb-469f-a165-70867728950e', name: 'Alpha', chart: 'S'.repeat(340), deviations: false, betRamp: null };
const LADDER = { id: '0f8fad5b-d9cb-469f-a165-70867728951e', name: 'Ladder', unit: 10, maxBet: 100, steps: '1,2', onWin: 'next', onLoss: 'first', atEnd: 'first' };
const discardAsk = (page) => page.getByRole('dialog', { name: 'Discard your changes?' });
const sectionHead = (page, name) => page.getByRole('button', { name: new RegExp(`^${name}`) });
const showOdds = (page) => page.getByRole('switch', { name: /^Show odds/ });
const flipOdds = (page) => page.locator('label.sw', { hasText: 'Show odds' }).click(); // the checkbox sits under its track: tap the row
const fromMenu = async (page, name) => {
  await btn(page, 'Menu').click();
  await page.getByRole('navigation', { name: 'Menu' }).getByRole('button', { name, exact: true }).click();
};
async function analytics(page, stub = {}) {
  const api = await stubApi(page, { strategies: [ALPHA], bettingStrategies: [LADDER], ...stub });
  await login(page);
  await openStrategy(page);
  return api;
}

for (const { create, group, item } of [
  { create: 'New strategy', group: 'Strategy editor', item: 'Alpha' },
  { create: 'New betting strategy', group: 'Betting strategy editor', item: 'Ladder' },
]) test(`${create} and Edit close what they opened, asking first once it is changed; leaving closes a clean one (#256)`, async ({ page }) => {
  const api = await analytics(page);
  const editor = page.getByRole('group', { name: group });
  for (const name of [create, `Edit ${item}`]) {
    const opener = btn(page, name);
    await expect(opener).toHaveAttribute('aria-expanded', 'false');
    await opener.click();
    await expect(editor).toBeVisible();
    await expect(opener).toHaveAttribute('aria-expanded', 'true');
    await opener.click();
    await expect(editor).toHaveCount(0);
    await expect(opener).toHaveAttribute('aria-expanded', 'false');
    await expect(opener).toBeFocused();
    await expect(bar(page)).toHaveCount(0);

    await opener.click();
    await editor.getByLabel('Name', { exact: true }).fill('Changed');
    await opener.click();
    await discardAsk(page).getByRole('button', { name: 'Keep editing' }).click();
    await expect(editor.getByLabel('Name', { exact: true })).toHaveValue('Changed');
    await opener.click();
    await discardAsk(page).getByRole('button', { name: 'Discard' }).click();
    await expect(editor).toHaveCount(0);
  }

  await btn(page, `Edit ${item}`).click();
  await sectionHead(page, 'Strategy').click(); // closed
  await sectionHead(page, 'Strategy').click();
  await expect(sectionHead(page, 'Strategy')).toHaveAttribute('aria-expanded', 'true');
  await expect(editor).toHaveCount(0);
  await btn(page, `Edit ${item}`).click();
  await sectionHead(page, 'Overview').click();
  await sectionHead(page, 'Strategy').click();
  await expect(editor).toHaveCount(0);
  await btn(page, `Edit ${item}`).click();
  await btn(page, 'Table').click(); // nothing changed: no question
  await expect(page).toHaveURL(/\/game$/);
  await openStrategy(page);
  await expect(btn(page, `Edit ${item}`)).toHaveAttribute('aria-expanded', 'false');
  expect([api.strategyPuts, api.bettingPuts, api.saves]).toEqual([[], [], []]);
});

test('a choice and an edited strategy wait in the bar through a filter change and a closed section; one press saves both (#256)', async ({ page }) => {
  const api = await analytics(page);
  await flipOdds(page);
  await btn(page, 'Edit Alpha').click();
  await page.getByLabel('Name', { exact: true }).fill('Alpha two');
  await expect(bar(page)).toContainText('2 unsaved changes');
  await page.getByLabel('Range').selectOption('30');
  await sectionHead(page, 'Strategy').click(); // closed: the bar and the dot stay
  await expect(sectionHead(page, 'Strategy')).toContainText('unsaved changes');
  await expect(bar(page)).toContainText('2 unsaved changes');
  expect([api.saves, api.strategyPuts]).toEqual([[], []]);
  for (const name of ['Discard', 'Save changes']) {
    const box = await bar(page).getByRole('button', { name }).boundingBox();
    expect(box.height).toBeGreaterThanOrEqual(44);
    expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize().width);
  }
  await expectNoSeriousA11y(page, '/stats, the save bar with the section closed');
  await save(page);
  await expect(note(page)).toHaveText('Saved');
  await expect(bar(page)).toHaveCount(0);
  await expect.poll(() => api.saves.at(-1)).toMatchObject({ showOdds: true });
  expect(api.strategyPuts.map((p) => p.body.name)).toEqual(['Alpha two']);
});

test('a choice the server refuses is named and kept while the strategy saves; never "Saved", and the next press sends it (#256)', async ({ page }) => {
  const api = await analytics(page);
  let refuse = true;
  await page.route('**/player/me/settings', (route) => (refuse && route.request().method() === 'PATCH'
    ? route.fulfill({ status: 500, headers: { 'Access-Control-Allow-Origin': '*' }, json: { message: 'Boom' } })
    : route.fallback()));
  await flipOdds(page);
  await btn(page, 'Edit Alpha').click();
  await page.getByLabel('Name', { exact: true }).fill('Alpha two');
  await save(page);
  await expect(note(page)).toHaveText("Couldn't save your strategy settings to your account. They apply here until you reload.");
  await expect(bar(page)).toContainText('1 unsaved change');
  expect(api.strategyPuts).toHaveLength(1);
  expect(api.saves).toEqual([]);
  refuse = false;
  await save(page);
  await expect(note(page)).toHaveText('Saved');
  await expect(bar(page)).toHaveCount(0);
  expect(api.saves).toHaveLength(1);
  expect(api.strategyPuts).toHaveLength(1); // the part already saved is not sent again
});

for (const [link, leave, arrives] of [
  ['the Table button', (page) => btn(page, 'Table').click(), (page) => expect(page).toHaveURL(/\/game$/)],
  ['the Settings button', (page) => btn(page, 'Settings').click(), (page) => expect(page).toHaveURL(/\/settings$/)],
  ['the menu\'s Settings', (page) => fromMenu(page, 'Settings'), (page) => expect(page).toHaveURL(/\/settings$/)],
  ['the menu\'s Home', (page) => fromMenu(page, 'Home'), (page) => expect(page).toHaveURL(/\/$/)],
  ['the rules sheet\'s Change rules', async (page) => {
    await fromMenu(page, 'Table rules');
    await page.getByRole('dialog').getByRole('link', { name: 'Change rules' }).click();
  }, (page) => expect(page).toHaveURL(/\/settings#rules$/)],
]) test(`leaving by ${link} with unsaved changes asks first (#256)`, async ({ page }) => {
  const api = await analytics(page);
  await flipOdds(page);
  await btn(page, 'Edit Alpha').click();
  await page.getByLabel('Name', { exact: true }).fill('Not kept');
  await leave(page);
  await expect(discardAsk(page)).toBeVisible();
  await expect(page).toHaveURL(/\/stats/);
  await discardAsk(page).getByRole('button', { name: 'Keep editing' }).click();
  await expect(page.getByLabel('Name', { exact: true })).toHaveValue('Not kept');
  await expect(showOdds(page)).toBeChecked();
  await leave(page);
  await discardAsk(page).getByRole('button', { name: 'Discard and leave' }).click();
  await arrives(page);
  expect([api.saves, api.strategyPuts]).toEqual([[], []]);
});

test('the menu\'s Log out asks only "Log out?", which says the changes will be lost, and discards nothing before the yes (#260)', async ({ page }) => {
  const api = await analytics(page);
  await flipOdds(page);
  await btn(page, 'Edit Alpha').click();
  await page.getByLabel('Name', { exact: true }).fill('Not kept');
  await fromMenu(page, 'Log out');
  const ask = page.getByRole('dialog', { name: 'Log out?' });
  await expect(ask).toContainText('Unsaved changes will be lost.');
  await expect(discardAsk(page)).toHaveCount(0);
  await ask.getByRole('button', { name: 'Stay logged in' }).click();
  await expect(page.getByLabel('Name', { exact: true })).toHaveValue('Not kept');
  await expect(showOdds(page)).toBeChecked();
  await fromMenu(page, 'Log out');
  await ask.getByRole('button', { name: 'Log out' }).click();
  await expect(page).toHaveURL(/\/$/);
  expect([api.saves, api.strategyPuts]).toEqual([[], []]);
});

test('the browser warns before a reload only while a change waits, and Back asks before dropping an edited strategy (#256)', async ({ page }) => {
  await analytics(page);
  const warns = () => page.evaluate(() => { const e = new Event('beforeunload', { cancelable: true }); dispatchEvent(e); return e.defaultPrevented; });
  expect(await warns()).toBe(false);
  await flipOdds(page);
  expect(await warns()).toBe(true);
  await btn(page, 'Discard').click();
  expect(await warns()).toBe(false);
  await btn(page, 'Edit Alpha').click();
  await page.getByLabel('Name', { exact: true }).fill('Kept over Back');
  await page.goBack();
  await expect(discardAsk(page)).toBeVisible();
  await expect(page).toHaveURL(/\/stats/);
  await discardAsk(page).getByRole('button', { name: 'Keep editing' }).click();
  await expect(page.getByLabel('Name', { exact: true })).toHaveValue('Kept over Back');
  await expect(bar(page)).toContainText('1 unsaved change');
  await page.goBack();
  await discardAsk(page).getByRole('button', { name: 'Discard and leave' }).click();
  await expect(page).toHaveURL(/\/game$/);
  expect(await warns()).toBe(false);
});

// The bar lies over the foot of the page: on the two smallest screens nothing may stay under it, and the chart's tools sit above it.
for (const [width, heightPx] of [[320, 568], [568, 320]]) test(`with the save bar up at ${width}x${heightPx}: no sideways scroll, the chart tools above the bar, the last button clear of it (#256)`, async ({ page }) => {
  await page.setViewportSize({ width, height: heightPx });
  await analytics(page);
  await flipOdds(page);
  await btn(page, 'Edit Alpha').click();
  await page.getByLabel('Name', { exact: true }).fill('Renamed');
  await expect(bar(page)).toBeVisible();
  const box = await bar(page).boundingBox();
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(width);
  expect(box.y + box.height).toBeLessThanOrEqual(heightPx);
  for (const name of ['Discard', 'Save changes']) expect((await bar(page).getByRole('button', { name }).boundingBox()).height).toBeGreaterThanOrEqual(44);
  expect(await page.evaluate(() => Math.max(...[document.documentElement, document.querySelector('.stats')].map((el) => el.scrollWidth - el.clientWidth)))).toBeLessThanOrEqual(0);

  const clear = async (locator, what) => { // its bottom at or above the bar's top
    const [a, b] = [await locator.boundingBox(), await bar(page).boundingBox()];
    expect(a.y + a.height, what).toBeLessThanOrEqual(b.y + 0.5);
  };
  await page.locator('[data-cell="h12v2"]').evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await clear(page.locator('.ed-tools'), 'the chart tools');
  await page.locator('[data-cell="h20v2"]').focus();
  await clear(page.locator('[data-cell="h20v2"]'), 'a focused cell');
  await page.locator('.stats').evaluate((el) => { el.scrollTop = el.scrollHeight; });
  await clear(sectionHead(page, 'Simulator'), 'the last section header, scrolled to the end');
});

// The head's message grows to three lines on the narrowest phone; the chart's sticky column headings must stay below it.
test('at 320 px a long save error in the head does not cover the chart\'s column headings (#256)', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await analytics(page);
  await page.route('**/player/me/**', (route) => (['PUT', 'PATCH'].includes(route.request().method())
    ? route.fulfill({ status: 500, headers: { 'Access-Control-Allow-Origin': '*' }, json: { message: 'Boom' } })
    : route.fallback()));
  await flipOdds(page);
  await btn(page, 'New strategy').click();
  await save(page);
  await expect(note(page)).toHaveText("Your strategy isn't saved yet. Couldn't save your strategy settings to your account. They apply here until you reload.");
  await page.locator('[data-cell="h16v2"]').evaluate((el) => el.scrollIntoView({ block: 'center' }));
  const headings = page.locator('.ed .chart .cr').first();
  await expect.poll(async () => {
    const [row, head] = [await headings.boundingBox(), await page.locator('.s-head').boundingBox()];
    return Math.round(head.y + head.height - row.y); // px of the headings under the head
  }, 'the column headings are under the page head').toBeLessThanOrEqual(0);
});

// ---- #256 C10: the browser's own Back and Forward, with unsaved work. react-router numbers its entries (history.state.idx). ----
const entry = (page) => page.evaluate(() => history.state.idx);
// The question is up and the page has not moved: same address, same history entry.
async function heldAt(page, url, idx) {
  await expect(discardAsk(page)).toBeVisible();
  await expect(page).toHaveURL(url);
  await expect.poll(() => entry(page)).toBe(idx);
}
const keep = (page) => discardAsk(page).getByRole('button', { name: 'Keep editing' }).click();
const discardAndLeave = (page) => discardAsk(page).getByRole('button', { name: 'Discard and leave' }).click();
const countSwitch = (page) => page.getByRole('switch', { name: /^Show the count/ });
async function dirtySettings(page) {
  if (!await countSwitch(page).isVisible()) await sectionHead(page, 'Gameplay').click();
  await page.locator('label.sw', { hasText: 'Show the count' }).click();
  await expect(bar(page)).toContainText('1 unsaved change');
  return countSwitch(page).isChecked();
}

test('Back, Forward and two steps back with unsaved settings ask first; Keep editing stays, Discard goes there once (#256 C10)', async ({ page }) => {
  const api = await stubApi(page);
  await login(page);
  await btn(page, 'Settings').click();
  await expect(page).toHaveURL(/\/settings$/);
  await page.evaluate(() => { window.__sameLoad = true; });
  const here = await entry(page);
  let was = await dirtySettings(page);

  await page.goBack();
  await heldAt(page, /\/settings$/, here);
  await keep(page);
  await expect(discardAsk(page)).toHaveCount(0);
  await expect(countSwitch(page)).toBeChecked({ checked: was });
  await page.goBack(); // asks again, not once only
  await heldAt(page, /\/settings$/, here);
  await discardAndLeave(page);
  await expect(page).toHaveURL(/\/game$/);
  await expect.poll(() => entry(page)).toBe(here - 1);
  await expect(discardAsk(page)).toHaveCount(0);

  // Two steps back: /game, /stats, /settings.
  await fromMenu(page, 'Analytics');
  await expect(page).toHaveURL(/\/stats$/);
  await btn(page, 'Settings').click();
  await expect(page).toHaveURL(/\/settings$/);
  was = await dirtySettings(page);
  await page.evaluate(() => history.go(-2));
  await heldAt(page, /\/settings$/, here + 1);
  await keep(page);
  await expect(countSwitch(page)).toBeChecked({ checked: was });
  await page.evaluate(() => history.go(-2));
  await heldAt(page, /\/settings$/, here + 1);
  await discardAndLeave(page);
  await expect(page).toHaveURL(/\/game$/);
  await expect.poll(() => entry(page)).toBe(here - 1);

  // Forward: back to /settings from a page opened after it, then forward with a change.
  await btn(page, 'Settings').click();
  await fromMenu(page, 'Analytics');
  await expect(page).toHaveURL(/\/stats$/);
  await page.goBack();
  await expect(page).toHaveURL(/\/settings$/);
  was = await dirtySettings(page);
  await page.goForward();
  await heldAt(page, /\/settings$/, here);
  await keep(page);
  await expect(countSwitch(page)).toBeChecked({ checked: was });
  await page.goForward();
  await discardAndLeave(page);
  await expect(page).toHaveURL(/\/stats$/);
  await expect.poll(() => entry(page)).toBe(here + 1);
  await expect(discardAsk(page)).toHaveCount(0);

  expect(await page.evaluate(() => window.__sameLoad)).toBe(true); // no reload on the way
  expect(api.saves).toEqual([]);
});

test('a Back that only drops the hash does not ask and keeps the draft; the next one, which leaves, does (#256 C10)', async ({ page }) => {
  await stubApi(page);
  await login(page);
  await btn(page, 'Settings').click();
  const here = await entry(page);
  await fromMenu(page, 'Table rules');
  await page.getByRole('dialog').getByRole('link', { name: 'Change rules' }).click();
  await expect(page).toHaveURL(/\/settings#rules$/);
  const was = await dirtySettings(page);

  await page.goBack();
  await expect(page).toHaveURL(/\/settings$/);
  await expect.poll(() => entry(page)).toBe(here);
  await expect(discardAsk(page)).toHaveCount(0);
  await expect(countSwitch(page)).toBeChecked({ checked: was });
  await expect(bar(page)).toContainText('1 unsaved change');

  await page.goBack();
  await heldAt(page, /\/settings$/, here);
});

test('on /stats: a Back within the page does not ask; leaving by Back or Forward does, with the drafts kept (#256 C10)', async ({ page }) => {
  const api = await analytics(page);
  const here = await entry(page);
  await fromMenu(page, 'Strategy'); // a second entry of the same page, with a hash
  await expect(page).toHaveURL(/\/stats#strategy$/);
  await expect.poll(() => entry(page)).toBe(here + 1);
  await flipOdds(page);
  await btn(page, 'Edit Alpha').click();
  await page.getByLabel('Name', { exact: true }).fill('Held');

  await page.goBack();
  await expect.poll(() => entry(page)).toBe(here);
  await expect(discardAsk(page)).toHaveCount(0);
  await expect(bar(page)).toContainText('2 unsaved changes');

  await page.goBack();
  await heldAt(page, /\/stats$/, here);
  await keep(page);
  await expect(page.getByLabel('Name', { exact: true })).toHaveValue('Held');
  await page.goBack();
  await discardAndLeave(page);
  await expect(page).toHaveURL(/\/game$/);
  await expect.poll(() => entry(page)).toBe(here - 1);

  await page.goForward(); // nothing unsaved now
  await expect(page).toHaveURL(/\/stats$/);
  await btn(page, 'Settings').click();
  await expect(page).toHaveURL(/\/settings$/);
  await page.goBack();
  await expect(page).toHaveURL(/\/stats$/);
  await sectionHead(page, 'Strategy').click();
  await flipOdds(page);
  await page.goForward();
  await heldAt(page, /\/stats$/, here);
  await discardAndLeave(page);
  await expect(page).toHaveURL(/\/settings$/);
  expect([api.saves, api.strategyPuts]).toEqual([[], []]);
});

// #256 C9: the table says why there are no tips, whole on the narrowest screens, and stops saying it once the list is in.
for (const [width, heightPx] of [[375, 667], [320, 568], [568, 320]]) {
  test(`a chosen strategy that cannot be loaded is said on the table at ${width}x${heightPx}, before and during a hand, until it loads (#256 C9)`, async ({ page }) => {
    await page.setViewportSize({ width, height: heightPx });
    await stubApi(page, { settings: { ...VEGAS, playTimeout: 250, strategyHelp: 'coach', strategyId: ALPHA.id }, strategies: [ALPHA] });
    let failing = true;
    await page.route('**/player/me/strategies', (route) => (failing && route.request().method() === 'GET'
      ? route.fulfill({ status: 503, json: { message: 'e2e: unavailable' }, headers: { 'Access-Control-Allow-Origin': '*' } }) : route.fallback()));
    await seedRandom(page, 183);
    await login(page);
    const note = page.getByText("Couldn't load your strategy. No tips yet, still trying.", { exact: true });
    const whole = () => page.locator('.tip-line .tip-text').evaluate((el) => {
      const r = el.getBoundingClientRect();
      return {
        cut: Math.max(el.scrollWidth - el.clientWidth, el.scrollHeight - el.clientHeight) > 1,
        off: r.left < 0 || r.right > innerWidth || r.bottom > innerHeight,
        sideways: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      };
    });
    await expect(note).toBeVisible();
    expect(await whole()).toEqual({ cut: false, off: false, sideways: false });
    await placeBet(page);
    await btn(page, 'Deal').click();
    await expect(page.getByRole('button', { name: /^Hit/ })).toBeEnabled({ timeout: 15_000 });
    await expect(note).toBeVisible();
    expect(await whole()).toEqual({ cut: false, off: false, sideways: false });
    failing = false;
    await expect(note).toHaveCount(0, { timeout: 35_000 }); // the next retry: 1, 2, 4, 8, 16 s apart
  });
}

// #256 C4: a deploy while a draft waits. The draft is kept (sessionStorage), so it must not stand in the way of the one reload that gets the new chunk.
// The failing tab is a fresh one, handed the first tab's kept copy: WebKit answers a reload from its memory cache, past page.route, so it must never have had the chunk.
for (const [kind, item, key] of [['strategy', 'Alpha', 'bj.strategyDraft'], ['betting strategy', 'Ladder', 'bj.bettingDraft']]) {
  test(`the Analytics chunk failing with a kept ${kind} draft reloads with no browser question, and the draft is back (#256 C4)`, async ({ page, context }) => {
    await analytics(page);
    await btn(page, `Edit ${item}`).click();
    await page.getByLabel('Name', { exact: true }).fill('Kept draft');
    await expect(bar(page)).toContainText('1 unsaved change');
    const kept = await page.evaluate((k) => sessionStorage.getItem(k), key);

    const tab = await context.newPage();
    await stubApi(tab, { strategies: [ALPHA], bettingStrategies: [LADDER] });
    await login(tab);
    await tab.evaluate(([k, v]) => sessionStorage.setItem(k, v), [key, kept]);
    await tab.reload(); // the restored session hands the draft back

    // The chunk is gone until the app has reloaded by itself (Vite preloads it, then imports it).
    let reloads = 0;
    const asked = [];
    tab.on('request', (request) => { if (request.isNavigationRequest()) reloads += 1; });
    tab.on('dialog', (dialog) => { asked.push(dialog.type()); dialog.accept(); });
    await tab.route(/\/assets\/Stats-[^/]*\.js$/, (route) => (reloads ? route.continue() : route.abort()));

    await fromMenu(tab, 'Analytics');
    await expect.poll(() => reloads, { timeout: 15_000 }).toBe(1);
    await expect(tab).toHaveURL(/\/stats$/);
    await sectionHead(tab, 'Strategy').click();
    await expect(tab.getByLabel('Name', { exact: true })).toHaveValue('Kept draft');
    await expect(bar(tab)).toContainText('1 unsaved change');
    expect(asked).toEqual([]);
  });
}

// #256 D7: Coach's two reworded reasons, word for word and whole on the two smallest phones. Seeds as in layout-sizes.spec.js:
// 18128 is 16 against an ace (no surrender in these rules, so Hit); 397 with three spots is a blackjack on spot 1 against an ace.
for (const viewport of [{ width: 320, height: 568 }, { width: 375, height: 667 }]) {
  test.describe(`Coach's new words at ${viewport.width}x${viewport.height} (#256 D7)`, () => {
    test.use({ viewport });
    const why = async (page, words) => {
      await btn(page, 'Why this move').click();
      const bubble = page.getByRole('note');
      await expect(bubble).toContainText(words);
      await expect(bubble).toBeInViewport({ ratio: 1 });
      expect(await bubble.evaluate((el) => [el.scrollWidth - el.clientWidth, el.scrollHeight - el.clientHeight, document.documentElement.scrollWidth > innerWidth])).toEqual([0, 0, false]);
    };

    test('on hitting', async ({ page }) => {
      await sit(page, 'coach', { seed: 18128, surrender: 'none' });
      await deal(page);
      await page.getByRole('group', { name: 'Offers' }).getByRole('button', { name: /^No thanks/ }).click();
      await expect(btn(page, 'Hit')).toBeEnabled({ timeout: 20_000 });
      await why(page, 'On average, standing on 16 against an ace loses more than hitting.');
    });

    test('on even money', async ({ page }) => {
      await sit(page, 'coach', { seed: 397, handSpots: 3 });
      await btn(page, '$25 chip').click();
      for (const n of [1, 2, 3]) await page.getByRole('button', { name: new RegExp(`^Bet spot ${n},`) }).click();
      await btn(page, 'Deal').click();
      await expect(page.getByRole('group', { name: 'Offers' }).getByRole('button', { name: /^Even money/ })).toBeEnabled({ timeout: 20_000 });
      await why(page, 'On average, your blackjack earns more without it.');
    });
  });
}
