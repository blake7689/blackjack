import { test, expect, stubApi, seedRandom, login, placeBet, sampleRounds, VEGAS } from './fixtures';
import { expectNoSeriousA11y } from './a11y';

// Betting strategies, own count rules and the further Overview figures (#252), over the stubbed API, the real reducer and the real workers.
// Seeds as in smoke.spec.js: 183 is 14 against a 6 (Hit draws to 19 and pushes); 1149 is 19 against a 6.
const btn = (page, name) => page.getByRole('button', { name, exact: true });
const line = (page) => page.locator('.tip-line .tip-text');
const section = (page, name) => page.getByRole('button', { name: new RegExp(`^${name}`) });
const editor = (page) => page.getByRole('group', { name: 'Betting strategy editor' });
const picker = (page) => page.getByRole('radiogroup', { name: 'Betting strategy' });
const tile = (page, label) => page.locator('.tile', { has: page.locator('dt', { hasText: label }) }).locator('dd');
const id = (n) => `00000000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`;
// The page's one save bar saves the choices and the editors' drafts (#256); its answer is told in the page head.
const save = (page) => btn(page, 'Save changes').click();
const note = (page) => page.locator('.s-head .s-note');

async function sit(page, stub = {}, { seed = 183, ...settings } = {}) {
  const api = await stubApi(page, { ...stub, settings: { ...VEGAS, playTimeout: 250, ...settings } });
  await seedRandom(page, seed);
  await login(page);
  return api;
}

async function analytics(page, name) {
  await btn(page, 'Menu').click();
  await page.getByRole('navigation', { name: 'Menu' }).getByRole('button', { name: 'Analytics' }).click();
  await section(page, name).click();
}

const lightToo = async (page, label) => {
  await expectNoSeriousA11y(page, `${label}, dark`);
  await page.locator('html').evaluate((el) => { el.dataset.mode = 'light'; });
  await expectNoSeriousA11y(page, `${label}, light`);
  await page.locator('html').evaluate((el) => { el.dataset.mode = 'dark'; });
};

test('a betting strategy made in the editor is picked, drives the bet line with the streak, and deleting it goes back to Match (#252)', async ({ page }) => {
  const api = await sit(page, {}, { seed: 1149, strategyHelp: 'coach' });
  await analytics(page, 'Strategy');
  await btn(page, 'New betting strategy').click();
  await expect(editor(page).getByLabel('Name', { exact: true })).toHaveValue('Custom'); // a new one's name (#252)
  await editor(page).getByLabel('Name', { exact: true }).fill('Ladder');
  await editor(page).getByLabel('Unit', { exact: true }).fill('10');
  await editor(page).getByLabel('Maximum bet per spot').fill('100');
  await editor(page).getByLabel(/^Bet steps/).fill('1,3,5');
  await editor(page).getByLabel('After a loss').selectOption('next');
  await save(page);
  await expect(note(page)).toHaveText('Saved');
  expect(api.bettingPuts.map((p) => p.body)).toEqual([{ name: 'Ladder', unit: 10, maxBet: 100, steps: '1,3,5', onWin: 'next', onLoss: 'next', atEnd: 'first', count: null }]);
  await lightToo(page, 'the betting editor and picker');

  await picker(page).getByRole('radio', { name: 'Ladder' }).click();
  await save(page);
  await expect.poll(() => api.saves.at(-1)?.bettingId).toBe(api.bettingPuts[0].id);
  await btn(page, 'Table').click();
  await expect(line(page)).toHaveText('Suggested bet $10'); // the first step; no count: the plan does not bet by it
  await placeBet(page);
  await btn(page, 'Deal').click();
  await btn(page, 'Stand').click({ timeout: 20_000 });
  await btn(page, 'Next hand').click({ timeout: 30_000 });
  await placeBet(page); // the next bet takes the round's line away
  await expect(line(page)).toContainText('Suggested bet $30'); // the second step: this seed's 19 loses
  expect(api.settles.map((s) => s.payout)).toEqual([0]);

  await analytics(page, 'Strategy'); // the section is where it was left, or closed: open it
  if (!(await btn(page, 'Edit Ladder').isVisible())) await section(page, 'Strategy').click();
  await btn(page, 'Edit Ladder').click();
  await editor(page).getByRole('button', { name: 'Delete' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete betting strategy' }).click();
  await expect(page.locator('[data-betting]')).toHaveCount(0);
  await expect(picker(page).getByRole('radio', { name: 'None' })).toHaveAttribute('aria-checked', 'true');
  await expect.poll(() => api.saves.at(-1)?.bettingId).toBe('strategy');
  expect(api.bettingDeletes).toEqual([api.bettingPuts[0].id]);
});

test('a saved betting strategy is loaded with the account, and a 21st is refused in the API\'s words (#252)', async ({ page }) => {
  const plan = (i) => ({ id: id(i), name: `Plan ${String(i).padStart(2, '0')}`, unit: 5, maxBet: 50, steps: '1,2', onWin: 'next', onLoss: 'first', atEnd: 'first' });
  const api = await sit(page, { bettingStrategies: Array.from({ length: 20 }, (_, i) => plan(i)) }, { bettingId: id(3), strategyHelp: 'coach' });
  await expect(line(page)).toHaveText('Suggested bet $5');
  await analytics(page, 'Strategy');
  await expect(page.locator('[data-betting]')).toHaveCount(20);
  await expect(picker(page).getByRole('radio', { name: 'Plan 03' })).toHaveAttribute('aria-checked', 'true');
  await btn(page, 'New betting strategy').click();
  await save(page);
  await expect(editor(page).getByRole('alert')).toHaveText('You can save at most 20 betting strategies.');
  await expect(note(page)).toHaveText("Your betting strategy isn't saved yet.");
  await expect(page.getByRole('region', { name: 'Unsaved changes', exact: true })).toContainText('New betting strategy not saved'); // untouched: not counted (#260)
  expect(api.bettingPuts).toHaveLength(1);
});

test('a count rule added to a cell is saved and is what Coach says at the table (#252)', async ({ page }) => {
  const api = await sit(page, {}, { strategyHelp: 'coach' });
  await analytics(page, 'Strategy');
  await btn(page, 'New strategy').click();
  const form = page.getByRole('group', { name: 'Strategy editor' });
  await form.locator('label', { has: page.getByRole('switch', { name: /Deviations/ }) }).click(); // a new strategy starts with them off
  await expect(form.getByRole('switch', { name: /Deviations/ })).toBeChecked();
  await page.locator('[data-cell="h14v6"]').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Add count rule' }).click();
  await dialog.getByRole('combobox', { name: 'Count' }).selectOption('-10');
  await dialog.getByRole('combobox', { name: 'Move' }).selectOption('hit');
  await lightToo(page, 'the cell picker with the count rule form');
  await dialog.getByRole('button', { name: 'Save rule' }).click();
  await expect(dialog.locator('.rules li span')).toHaveText(['At -10 or more, hit']);
  await lightToo(page, 'the cell picker with a count rule');
  await dialog.getByRole('button', { name: 'Done' }).click();
  await expect(page.locator('[data-cell="h14v6"]')).toHaveAttribute('data-count', /-10/);
  await save(page);
  await expect.poll(() => api.strategyPuts.length).toBe(1);
  expect(api.strategyPuts[0].body.countRules.split(',')).toContain('h14v6g-10H');

  await page.getByRole('radiogroup', { name: 'Strategy', exact: true }).getByRole('radio', { name: api.strategyPuts[0].body.name }).click();
  await save(page);
  await expect.poll(() => api.saves.at(-1)?.strategyId).toBe(api.strategyPuts[0].id);
  await btn(page, 'Table').click();
  await placeBet(page);
  await btn(page, 'Deal').click();
  // basic strategy stands on 14 against a 6: the player's rule makes it Hit
  await expect(btn(page, 'Hit')).toHaveClass(/\brec\b/, { timeout: 20_000 });
  await expect(line(page)).toContainText('Hit');
});

test('where the dealer hits soft 17 the picker shows the table\'s count and saves a change for that table only (#256, #260)', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 667 });
  const api = await sit(page); // Vegas: the dealer hits soft 17
  await analytics(page, 'Strategy');
  await btn(page, 'New strategy').click();
  const form = page.getByRole('group', { name: 'Strategy editor' });
  await form.locator('label', { has: page.getByRole('switch', { name: /Deviations/ }) }).click();
  const tenVsAce = page.locator('[data-cell="h10vA"]');
  await expect(tenVsAce).toHaveAttribute('data-count', '+3');
  await tenVsAce.click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.locator('.rules li span')).toHaveText(['At +3 or more, double']);
  await dialog.getByRole('button', { name: /^Change rule/ }).click();
  await dialog.getByRole('combobox', { name: 'Count' }).selectOption('4');
  await dialog.getByRole('button', { name: 'Save rule' }).click();
  await expect(dialog.locator('.rules li span')).toHaveText(['At +4 or more, double']);
  await expect(dialog.getByText('Changes here are for tables like yours: the dealer hits soft 17.')).toBeVisible();
  await dialog.getByRole('button', { name: /^Change rule/ }).click();
  await lightToo(page, 'the cell picker with the soft 17 note and form');
  expect(await dialog.evaluate((el) => [el, ...el.querySelectorAll('*')].filter((e) => e.clientWidth && e.scrollWidth - e.clientWidth > 1 && getComputedStyle(e).overflowX !== 'visible' && !e.matches('select, .sr-only')).map((e) => e.className))).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  for (const name of ['Save rule', 'Cancel rule']) expect((await dialog.getByRole('button', { name }).boundingBox()).height).toBeGreaterThanOrEqual(44);
  await dialog.getByRole('combobox', { name: 'Count' }).selectOption('5');
  await dialog.getByRole('button', { name: 'Save rule' }).click();
  await expect(dialog.locator('.rules li span')).toHaveText(['At +5 or more, double']);
  await dialog.getByRole('button', { name: 'Done' }).click();
  await save(page);
  await expect.poll(() => api.strategyPuts.length).toBe(1);
  const saved = api.strategyPuts[0].body.countRules.split(',').filter((r) => r.startsWith('h10vA'));
  expect(saved).toEqual(['h10vAg4D', 'h10vAg5Dh']);
});

test('a count rule saved for one soft 17 rule is still that table\'s after a reload, and the other table keeps its own (#260)', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  const api = await sit(page); // Vegas: the dealer hits soft 17
  await analytics(page, 'Strategy');
  await btn(page, 'New strategy').click();
  const form = page.getByRole('group', { name: 'Strategy editor' });
  await form.getByLabel('Name', { exact: true }).fill('Soft');
  await form.locator('label', { has: page.getByRole('switch', { name: /Deviations/ }) }).click();
  const tenVsAce = page.locator('[data-cell="h10vA"]');
  const dialog = page.getByRole('dialog');
  const rows = dialog.locator('.rules li span');
  const sideways = async () => {
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  };
  await tenVsAce.click();
  await dialog.getByRole('button', { name: /^Change rule/ }).click();
  await dialog.getByRole('combobox', { name: 'Count' }).selectOption('5');
  await sideways(); // the form
  await dialog.getByRole('button', { name: 'Save rule' }).click();
  await expect(rows).toHaveText(['At +5 or more, double']);
  await sideways(); // the row and the note
  for (const name of [/^Change rule/, /^Remove rule/, 'Add count rule']) expect((await dialog.getByRole('button', { name }).boundingBox()).height).toBeGreaterThanOrEqual(44);
  await dialog.getByRole('button', { name: 'Done' }).click();
  await save(page);
  await expect(note(page)).toHaveText('Saved');
  const [{ body }] = api.strategyPuts;
  expect(body.countRules.split(',').filter((r) => r.startsWith('h10vA'))).toEqual(['h10vAg4D', 'h10vAg5Dh']);

  // a reload reads the list back from the account; the table's soft 17 rule decides which figure is on show
  for (const [hits, mark, row] of [[true, '+5', 'At +5 or more, double'], [false, '+4', 'At +4 or more, double'], [true, '+5', 'At +5 or more, double']]) {
    api.account.settings = { ...api.account.settings, dealerHitsSoft17: hits };
    await page.reload();
    await section(page, 'Strategy').click();
    await btn(page, 'Edit Soft').click();
    await expect(tenVsAce).toHaveAttribute('data-count', mark);
    await tenVsAce.click();
    await expect(rows).toHaveText([row]);
    await expect(dialog.getByText(`Changes here are for tables like yours: the dealer ${hits ? 'hits' : 'stands on'} soft 17.`)).toBeVisible();
    await sideways();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
  }
  expect(api.strategyPuts).toHaveLength(1); // looking writes nothing
});

test('the simulator runs a preset beside basic strategy at a flat bet on the same shoes (#252)', async ({ page }) => {
  await sit(page);
  await analytics(page, 'Simulator');
  await page.getByLabel('Betting strategy').selectOption('martingale');
  await expect(page.getByLabel('Bet', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Bets follow the betting strategy.')).toBeVisible();
  await btn(page, 'Run').click();
  await expect(page.locator('.sim-res .figs')).toBeVisible({ timeout: 45_000 });
  await expect(page.getByText('This run beside basic strategy at a flat bet on the same shoes')).toBeVisible();
  await expect(page.locator('.sim-res .figs tr', { hasText: 'Average bet' }).locator('td').last()).toHaveText('$10'); // 1% of the $1,000 bankroll (#260)
  await expect(page.locator('.sim-res')).toContainText('bets by Martingale');
  await lightToo(page, 'a betting strategy run');
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
});

test('a round with a mistake is settled with its dealer card and cost, and Overview shows them (#252)', async ({ page }) => {
  const api = await sit(page, {}, { showOdds: true });
  await placeBet(page);
  await btn(page, 'Deal').click();
  // the figures on the keys are this decision's answer: with them in, the mistake can be priced
  const figures = page.locator('.dock .key.odds:not([aria-disabled]) small', { hasNotText: /\S/ }); // a blank line until its figure arrives
  const hit = page.getByRole('button', { name: /^Hit/ });
  await expect(hit).toBeEnabled({ timeout: 20_000 });
  await expect(figures).toHaveCount(0);
  await hit.click(); // basic strategy stands on 14 against a 6
  await expect(page.getByRole('img', { name: '5 of hearts' })).toBeVisible();
  await expect(hit).toBeEnabled({ timeout: 20_000 });
  await expect(figures).toHaveCount(0);
  await page.getByRole('button', { name: /^Stand/ }).click();
  await expect(btn(page, 'Next hand')).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => api.settles.length).toBe(1);
  const { round } = api.settles[0];
  expect(round).toMatchObject({ dealerUp: 6, misses: 1 });
  expect(round.mistakeCost).toBeGreaterThan(0);

  await analytics(page, 'Overview');
  await expect(tile(page, 'Total bet')).toContainText('$10');
  await expect(tile(page, 'Best winning streak')).toContainText('None');
  await expect(tile(page, 'Biggest loss')).toContainText('None');
  await expect(tile(page, 'What mistakes cost')).toContainText(`$${round.mistakeCost.toFixed(2).replace(/\.00$/, '')}`);
  await expect(tile(page, 'What mistakes cost')).toContainText('Estimate over 1 round with mistakes.');
  await expect(page.getByText('Best and worst dealer card: nothing to compare yet.')).toBeVisible();
});

test('Overview over stored rounds: the best and worst dealer card and a part estimate (#252)', async ({ page }) => {
  await sit(page, { rounds: sampleRounds(8) });
  await analytics(page, 'Overview');
  await expect(tile(page, 'Best dealer card')).toContainText('2');
  await expect(tile(page, 'Worst dealer card')).toContainText('back per $100 bet');
  await expect(tile(page, 'What mistakes cost')).toContainText(/Estimate for \d of \d rounds with mistakes; the others have no estimate\./);
  await lightToo(page, 'Overview');
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
});

// #260: the built-in strategies bet in units of about 1% of the balance.
const SHARE = 'One unit is about 1% of your balance and moves with it.';
const pickerNote = (page) => page.locator('#nt-bettingId');

test('the suggested bet and the picker\'s note follow the balance, and a run keeps its unit (#260)', async ({ page }) => {
  await sit(page, { startCredits: 10_000 }, { bettingId: 'martingale', strategyHelp: 'coach' });
  await expect(line(page)).toHaveText('Suggested bet $100');
  await analytics(page, 'Strategy');
  await expect(pickerNote(page)).toHaveText(`$100, doubled after each loss up to $3,200; a win goes back to $100. After six losses in a row it starts again at $100 without winning them back. If your balance can't cover a bet, it is smaller. ${SHARE}`);
  await btn(page, 'Table').click();
  await placeBet(page);
  await btn(page, 'Deal').click();
  await btn(page, 'Stand').click({ timeout: 20_000 });
  await btn(page, 'Next hand').click({ timeout: 30_000 });
  await placeBet(page);
  await expect(line(page)).toContainText('Suggested bet $200'); // this seed's stand loses: the second step, of the same unit
});

// The longest amounts a built-in note states, on the narrowest phone, with Bet suggestions on and off; the simulator's note too.
test('at 320 px the note with the largest amounts is whole, suggestions on or off, with no sideways scroll (#260)', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await sit(page, { startCredits: 3_000_000 }, { bettingId: 'martingale', strategyHelp: 'coach' });
  await expect(line(page)).toHaveText('Suggested bet $25,000');
  const words = `$25,000, doubled after each loss up to $800,000; a win goes back to $25,000. After six losses in a row it starts again at $25,000 without winning them back. If your balance can't cover a bet, it is smaller. ${SHARE}`;
  const whole = async (locator) => {
    await locator.scrollIntoViewIfNeeded();
    const box = await locator.boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(320);
    expect(await locator.evaluate((el) => [el.scrollWidth - el.clientWidth, el.scrollHeight - el.clientHeight].filter((over) => over > 1)), 'text cut').toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  };

  await analytics(page, 'Strategy');
  await expect(pickerNote(page)).toHaveText(words);
  await whole(pickerNote(page));
  const toggle = page.getByRole('switch', { name: /^Bet suggestions/ });
  const label = page.locator('label', { has: toggle });
  for (const control of [picker(page).getByRole('radio', { name: 'Martingale' }), label]) expect((await control.boundingBox()).height).toBeGreaterThanOrEqual(44);
  await toggle.press('Space');
  await expect(toggle).not.toBeChecked();
  await expect(pickerNote(page)).toHaveText(`${words} Bet suggestions are off.`);
  await whole(pickerNote(page));

  await section(page, 'Simulator').click();
  await page.getByRole('textbox', { name: 'Bankroll' }).fill('3000000');
  await page.getByLabel('Betting strategy').and(page.locator('select')).selectOption('martingale');
  const sim = page.locator('#sim-betting-note');
  await expect(sim).toContainText('up to $800,000;');
  await expect(sim).toContainText('One unit is about 1% of the bankroll.');
  await whole(sim);
});

// The choice that follows the strategy is named after it (#252), and a 40-character name with no spaces must not push anything off a 320 px phone.
test('the betting choice says whose own bets it is; a 40-character name fits at 320 px (#252)', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  const name = 'W'.repeat(40);
  const mine = { id: id(1), name, chart: 'H'.repeat(340), deviations: false, betRamp: '25:1,1,2,4,8' };
  await sit(page, { strategies: [mine] }, { strategyHelp: 'coach', strategyId: mine.id });
  const sideways = () => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  const fits = async (locator) => {
    const box = await locator.boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(320);
    expect(await locator.evaluate((el) => el.scrollWidth - el.clientWidth), 'text cut').toBeLessThanOrEqual(1);
  };
  const own = picker(page).getByRole('radio', { name: `${name}'s own bets` });
  await analytics(page, 'Strategy');
  await expect(own).toHaveAttribute('aria-checked', 'true');
  await fits(own);
  expect(await sideways()).toBeLessThanOrEqual(0);

  await section(page, 'Simulator').click();
  const select = page.getByLabel('Betting strategy').and(page.locator('select'));
  await page.getByLabel('Strategy', { exact: true }).and(page.locator('select')).selectOption(mine.id);
  await expect(select.locator('option').first()).toHaveText(`${name}'s own bets`);
  const box = await select.boundingBox();
  expect(box.x + box.width).toBeLessThanOrEqual(320);
  expect(await sideways()).toBeLessThanOrEqual(0);

  // Basic + deviations has no entry of its own: its ramp is Count spread
  await page.getByLabel('Strategy', { exact: true }).and(page.locator('select')).selectOption('basic-dev');
  await expect(select).toHaveValue('count');
  await expect(select.locator('option', { hasText: 'own bets' })).toHaveCount(0);
  await page.getByLabel('Strategy', { exact: true }).and(page.locator('select')).selectOption('basic');
  await expect(select.locator('option').first()).toHaveText('None');
});

// #260: the save bar's words for untouched new drafts, and the dialog for a save that failed after /stats was left, on a phone.
test('the new-draft save bar and the failed-save dialog fit a narrow phone, with 44 px buttons (#260)', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 667 });
  await sit(page);
  let refuse;
  const refused = new Promise((resolve) => { refuse = resolve; });
  await page.route('**/player/me/settings', async (route) => {
    if (route.request().method() !== 'PATCH') return route.fallback();
    await refused;
    return route.fulfill({ status: 500, headers: { 'Access-Control-Allow-Origin': '*' }, contentType: 'application/json', body: '{"message":"Boom"}' });
  });
  const sideways = () => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  const bar = page.getByRole('region', { name: 'Unsaved changes', exact: true });
  const tall = async (locator) => expect((await locator.boundingBox()).height).toBeGreaterThanOrEqual(44);

  await analytics(page, 'Strategy');
  await btn(page, 'New betting strategy').click();
  for (const width of [375, 320]) {
    await page.setViewportSize({ width, height: 667 });
    await expect(bar).toContainText('New betting strategy not saved');
    expect(await sideways()).toBeLessThanOrEqual(0);
    for (const name of ['Discard', 'Save changes']) await tall(bar.getByRole('button', { name }));
  }
  await btn(page, 'New strategy').click();
  await expect(bar).toContainText('New strategies not saved');
  expect(await sideways()).toBeLessThanOrEqual(0);
  await bar.getByRole('button', { name: 'Discard' }).click();
  await expect(bar).toHaveCount(0);

  await page.setViewportSize({ width: 375, height: 667 });
  await page.locator('label', { has: page.getByRole('switch', { name: /^Show odds/ }) }).click();
  await save(page);
  await btn(page, 'Table').click(); // left while the save is out
  await expect(btn(page, '$10 chip')).toBeVisible();
  refuse();
  const dialog = page.getByRole('dialog', { name: "Couldn't save your strategy settings to your account. They apply here until you reload." });
  await expect(dialog).toBeVisible();
  expect(await sideways()).toBeLessThanOrEqual(0);
  await tall(dialog.getByRole('button', { name: 'Close' }));
  await expectNoSeriousA11y(page, 'the failed-save dialog');
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
});
