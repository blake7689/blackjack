import { test as base, expect, stubApi, fakeAccount, login, VEGAS } from './fixtures';
import { expectNoSeriousA11y } from './a11y';

// Two tabs (or devices) on one account (#256): both pages talk to one fake account, so what one saves is what the other reads next.
// A newer change stays, or the player is told. Each test reads the account to see what is really stored.
const T0 = '2026-12-31T19:13:58.4476632Z'; // 7 fraction digits: a Date round trip would no longer match
const chart = 'S'.repeat(340);
const ALPHA = { id: '00000000-0000-4000-8000-000000000001', name: 'Alpha', chart, deviations: false, betRamp: null, updatedAt: T0 };
const LADDER = { id: '00000000-0000-4000-8000-000000000002', name: 'Ladder', unit: 10, maxBet: 100, steps: '1,2,4', onWin: 'next', onLoss: 'first', atEnd: 'first', updatedAt: T0 };
const savedRun = (n, name) => ({ id: `00000000-0000-4000-8000-00000000001${n}`, name, pinned: false, params: {}, summary: {}, createdAt: `2026-12-1${n}T10:00:00Z` });
const CHANGED = 'This strategy was changed in another tab or device.';
const DELETED = 'This strategy was deleted in another tab or device.';
const GONE = 'This run was deleted in another tab or device.';

const btn = (page, name) => page.getByRole('button', { name, exact: true });
const save = (page) => btn(page, 'Save changes').click();
const note = (page) => page.locator('.s-head .s-note');
const section = (page, name) => page.getByRole('button', { name: new RegExp(`^${name}`) });
const dialog = (page, name) => page.getByRole('dialog', { name });
const list = (page, attr) => page.locator(`[data-${attr}] > span`);

// `open(stub)` signs the same account in on `page` (A) and on a second page of the same context (B), each with its own record of requests.
const test = base.extend({
  open: async ({ page, context }, use) => {
    let second;
    await use(async (stub = {}) => {
      const account = fakeAccount(stub);
      const other = await context.newPage();
      const apiA = await stubApi(page, { account });
      second = await stubApi(other, { account });
      await login(page);
      await login(other);
      return { a: page, b: other, apiA, apiB: second, account };
    });
    expect(second?.unknown ?? []).toEqual([]); // the fixtures only check `page`
  },
});

async function analytics(page, name) {
  await page.goto(`/stats#${name.toLowerCase()}`);
  await expect(section(page, name)).toHaveAttribute('aria-expanded', 'true');
}

// Opens the named item's editor, types a new name and presses Save.
async function rename(page, item, name, group = 'Strategy editor') {
  const editor = page.getByRole('group', { name: group });
  if (!(await editor.isVisible())) await btn(page, `Edit ${item}`).click();
  await editor.getByLabel('Name', { exact: true }).fill(name);
  await save(page);
}
const nameIn = (page, group) => page.getByRole('group', { name: group }).getByLabel('Name', { exact: true });
async function remove(page, item, group, confirm) {
  await btn(page, `Edit ${item}`).click();
  await page.getByRole('group', { name: group }).getByRole('button', { name: 'Delete' }).click();
  await page.getByRole('dialog').getByRole('button', { name: confirm }).click();
  await expect(page.getByRole('button', { name: `Edit ${item}` })).toHaveCount(0);
}
const stored = (account, key) => [...account[key].values()].map((item) => item.name);

test('saved runs: a rename in one tab and a pin in the other both stay, and the second shows what is stored (#256)', async ({ open }) => {
  const { a, b, apiA, apiB, account } = await open({ simRuns: [savedRun(1, 'Long session')] });
  await analytics(a, 'Simulator');
  await analytics(b, 'Simulator');
  await btn(a, 'Rename Long session').click();
  await a.getByLabel('New name').fill('Renamed in A');
  await btn(a, 'Save name').click();
  await expect(a.locator('.run-name')).toHaveText('Renamed in A');

  await expect(b.locator('.run-name')).toHaveText('Long session'); // B read its list before that
  await btn(b, 'Pin Long session').click();
  await expect(b.locator('.run-name')).toHaveText('Renamed in A');
  await expect(b.locator('.runs > li')).toContainText('Pinned');
  expect([...account.runs.values()]).toEqual([expect.objectContaining({ name: 'Renamed in A', pinned: true })]);
  expect(apiA.runPatches.map((p) => p.body)).toEqual([{ name: 'Renamed in A' }]);
  expect(apiB.runPatches.map((p) => p.body)).toEqual([{ pinned: true }]);
  expect([apiA.runPuts, apiB.runPuts]).toEqual([[], []]);
});

test('saved runs deleted in one tab: a pin or a rename in the other says so and does not bring them back (#256)', async ({ open }) => {
  const { a, b, apiB, account } = await open({ simRuns: [savedRun(1, 'First'), savedRun(2, 'Second')] });
  await analytics(a, 'Simulator');
  await analytics(b, 'Simulator');
  const deleteInA = async (name) => {
    await btn(a, `Delete ${name}`).click();
    await dialog(a, 'Delete run?').getByRole('button', { name: 'Delete run' }).click();
    await expect(btn(a, `Delete ${name}`)).toHaveCount(0);
  };
  const heading = b.getByRole('heading', { name: 'Saved runs' });

  await deleteInA('First');
  await btn(b, 'Pin First').click();
  await expect(b.getByRole('alert')).toHaveText(GONE);
  await expect(b.locator('.run-name')).toHaveText(['Second']);
  await expect(heading).toBeFocused();

  await btn(b, 'Rename Second').click();
  await b.getByLabel('New name').fill('Too late');
  await deleteInA('Second');
  await btn(b, 'Save name').click();
  await expect(b.getByRole('alert')).toHaveText(GONE);
  await expect(b.getByLabel('New name')).toHaveCount(0);
  await expect(b.getByText('No saved runs yet')).toBeVisible();
  await expect(heading).toBeFocused();
  expect([account.runs.size, apiB.runPuts]).toEqual([0, []]);
});

// Settings: each tab changes a draft and saves it from the bar.
const openSettings = async (page, name) => {
  await page.goto('/settings');
  await expect(section(page, 'Gameplay')).toContainText('Very fast'); // the saved settings have loaded
  await section(page, name).click();
};

test('settings: different settings changed in two tabs both stay, and for the same one the last save wins (#256)', async ({ open }) => {
  const { a, b, apiA, apiB, account } = await open({ settings: { ...VEGAS, playTimeout: 250 } });
  await openSettings(a, 'Gameplay');
  await openSettings(b, 'Appearance');

  await a.locator('label.sw', { hasText: 'Show hand totals' }).click();
  await save(a);
  await expect(note(a)).toHaveText('Saved');
  await b.getByRole('radio', { name: 'Red' }).click(); // B has not seen A's change
  await save(b);
  await expect(note(b)).toHaveText('Saved');
  expect(account.settings).toMatchObject({ showTotals: false, feltTheme: 'red' });
  expect([apiA.saves, apiB.saves]).toEqual([[{ showTotals: false }], [{ feltTheme: 'red' }]]);
  await a.reload();
  await expect(a.locator('html')).toHaveAttribute('data-felt', 'red'); // the other tab's, read back
  // The felt is red before the lazy Settings chunk is in: a goto now would cancel it, and lazyReload would reload over the goto (WebKit).
  await expect(section(a, 'Gameplay')).toContainText('Very fast');

  await openSettings(a, 'Appearance');
  await openSettings(b, 'Appearance');
  await a.getByRole('radio', { name: 'Blue' }).click();
  await b.getByRole('radio', { name: 'Green' }).click();
  await save(a);
  await expect(note(a)).toHaveText('Saved');
  await save(b);
  await expect(note(b)).toHaveText('Saved');
  await expect(b.getByRole('dialog')).toHaveCount(0); // nothing is asked
  expect(account.settings).toMatchObject({ showTotals: false, feltTheme: 'green' });
});

// The rules: a tab sends what its draft holds, so a preset goes whole and a single rule goes alone.
const group = (page, name) => page.getByRole('radiogroup', { name, exact: true });
const option = (page, name, label) => group(page, name).getByRole('radio', { name: new RegExp(`^${label}(?=\\s*[+-]\\d|$)`) });
const pickPreset = async (page, name) => {
  await page.getByRole('button', { name: /^Preset/ }).click();
  await page.getByRole('option', { name: new RegExp(`^${name}`) }).click();
};
const saved = async (page) => {
  await save(page);
  await expect(note(page)).toHaveText('Saved');
};

test('a preset picked in a tab that has not seen the other tab\'s preset ends as that preset, not a mix (#256)', async ({ open }) => {
  const { a, b, account } = await open({ settings: { ...VEGAS, playTimeout: 250 } });
  await openSettings(a, 'Table rules');
  await openSettings(b, 'Table rules');
  await pickPreset(b, 'Europe');
  await saved(b);
  await pickPreset(a, 'Atlantic City'); // A still shows Vegas, whose split, doubling and surrender rules Atlantic City shares
  await saved(a);
  expect(account.settings).toMatchObject({
    dealerHoleBehaviour: 'drawAfter', deckCount: 8, dealerHitsSoft17: false, doubleOn: 'any', maxSplitHands: 4,
    noHoleCardLoss: 'original', surrender: 'late', blackjackPaysImmediately: false,
  });
  await a.reload();
  await expect(section(a, 'Table rules')).toContainText('Atlantic City');
});

test('single rules changed in two tabs both stay (#256)', async ({ open }) => {
  const { a, b, apiA, apiB, account } = await open({ settings: { ...VEGAS, playTimeout: 250 } });
  await openSettings(a, 'Table rules');
  await openSettings(b, 'Table rules');
  await option(a, 'Deck size', '8').click();
  await saved(a);
  await option(b, 'Surrender', 'None').click();
  await saved(b);
  expect(account.settings).toMatchObject({ deckCount: 8, surrender: 'none' });
  expect([apiA.saves, apiB.saves]).toEqual([[{ deckCount: 8 }], [{ surrender: 'none' }]]);
});

test('Rebet turned off in a tab that has not seen Auto deal come on turns Auto deal off too (#256)', async ({ open }) => {
  const { a, b, account } = await open({ settings: { ...VEGAS, playTimeout: 250, resetInitialBet: true } });
  await openSettings(a, 'Gameplay');
  await openSettings(b, 'Gameplay');
  await b.getByRole('switch', { name: /^Auto deal/ }).press('Space');
  await saved(b);
  expect(account.settings).toMatchObject({ resetInitialBet: true, autoDeal: true });
  await a.getByRole('switch', { name: /^Rebet automatically/ }).press('Space');
  await saved(a);
  expect(account.settings).toMatchObject({ resetInitialBet: false, autoDeal: false });
});

// A strategy open in both tabs: A saves (or deletes) first, B saves after.
async function bothEditing(open) {
  const both = await open({ strategies: [ALPHA] });
  await analytics(both.a, 'Strategy');
  await analytics(both.b, 'Strategy');
  await btn(both.b, 'Edit Alpha').click();
  return both;
}
async function changedInA(open) {
  const both = await bothEditing(open);
  await rename(both.a, 'Alpha', 'From A');
  await expect(note(both.a)).toHaveText('Saved');
  await rename(both.b, 'Alpha', 'From B');
  const box = dialog(both.b, 'Strategy editor');
  await expect(box).toContainText(CHANGED);
  await expect(list(both.b, 'strategy')).toHaveText(['From A']); // the list shows the server at once
  expect(stored(both.account, 'strategies')).toEqual(['From A']); // nothing overwritten while it asks
  expect(both.apiB.strategyPuts.map((p) => p.body.expectedUpdatedAt)).toEqual([T0]);
  return { ...both, box };
}

test('a strategy changed in another tab: Load that version shows it and keeps it (#256)', async ({ open }) => {
  const { b, apiB, account, box } = await changedInA(open);
  await expect(box.getByRole('heading')).toBeFocused(); // neither button is pressed by a stray Enter
  await box.getByRole('button', { name: 'Load that version' }).click();
  await expect(box).toHaveCount(0);
  await expect(nameIn(b, 'Strategy editor')).toHaveValue('From A');
  await expect(b.getByRole('region', { name: 'Unsaved changes', exact: true })).toHaveCount(0);
  expect([stored(account, 'strategies'), apiB.strategyPuts.length]).toEqual([['From A'], 1]);
  await rename(b, 'From A', 'B again'); // now on the newest version: no question
  await expect(note(b)).toHaveText('Saved');
  expect(stored(account, 'strategies')).toEqual(['B again']);
});

test('a strategy changed in another tab: Save mine anyway stores this one (#256)', async ({ open }) => {
  const { b, apiB, account, box } = await changedInA(open);
  await box.getByRole('button', { name: 'Save mine anyway' }).click();
  await expect(note(b)).toHaveText('Saved');
  await expect(list(b, 'strategy')).toHaveText(['From B']);
  expect(stored(account, 'strategies')).toEqual(['From B']);
  expect(apiB.strategyPuts.at(-1).body).not.toHaveProperty('expectedUpdatedAt');
});

for (const answer of ['Discard mine', 'Save mine anyway']) {
  test(`a strategy deleted in another tab: ${answer} (#256)`, async ({ open }) => {
    const { a, b, account } = await bothEditing(open);
    await remove(a, 'Alpha', 'Strategy editor', 'Delete strategy');
    await rename(b, 'Alpha', 'From B');
    const box = dialog(b, 'Strategy editor');
    await expect(box).toContainText(DELETED);
    await expect(box.getByRole('heading')).toBeFocused();
    await expect(list(b, 'strategy')).toHaveCount(0);
    expect(stored(account, 'strategies')).toEqual([]); // not brought back by itself
    await box.getByRole('button', { name: answer }).click();
    await expect(box).toHaveCount(0);
    if (answer === 'Discard mine') {
      await expect(b.getByRole('group', { name: 'Strategy editor' })).toHaveCount(0);
      expect(stored(account, 'strategies')).toEqual([]);
    } else {
      await expect(note(b)).toHaveText('Saved');
      await expect(list(b, 'strategy')).toHaveText(['From B']);
      expect(stored(account, 'strategies')).toEqual(['From B']);
    }
  });
}

test('a betting strategy changed, then deleted, in another tab asks both times (#256)', async ({ open }) => {
  const { a, b, account } = await open({ bettingStrategies: [LADDER] });
  const group = 'Betting strategy editor';
  await analytics(a, 'Strategy');
  await analytics(b, 'Strategy');
  await btn(b, 'Edit Ladder').click();
  await rename(a, 'Ladder', 'Ladder A', group);
  await expect(note(a)).toHaveText('Saved');

  await rename(b, 'Ladder', 'Ladder B', group);
  const box = dialog(b, group);
  await expect(box).toContainText(CHANGED);
  await box.getByRole('button', { name: 'Load that version' }).click();
  await expect(nameIn(b, group)).toHaveValue('Ladder A');
  expect(stored(account, 'plans')).toEqual(['Ladder A']);

  await a.getByRole('group', { name: group }).getByRole('button', { name: 'Delete' }).click();
  await a.getByRole('dialog').getByRole('button', { name: 'Delete betting strategy' }).click();
  await expect(list(a, 'betting')).toHaveCount(0);
  await rename(b, 'Ladder A', 'Ladder B again', group);
  await expect(box).toContainText(DELETED);
  await box.getByRole('button', { name: 'Save mine anyway' }).click();
  await expect(note(b)).toHaveText('Saved');
  expect(stored(account, 'plans')).toEqual(['Ladder B again']);
});

test('at phone width the conflict dialog fits, passes the accessibility scan and works by keyboard (#256)', async ({ open }) => {
  const { a, b, account, apiB } = await bothEditing(open);
  await b.setViewportSize({ width: 375, height: 667 });
  await rename(a, 'Alpha', 'From A');
  await expect(note(a)).toHaveText('Saved');

  await nameIn(b, 'Strategy editor').fill('From B');
  await btn(b, 'Save changes').focus();
  await b.keyboard.press('Enter');
  const box = dialog(b, 'Strategy editor');
  const load = box.getByRole('button', { name: 'Load that version' });
  const mine = box.getByRole('button', { name: 'Save mine anyway' });
  const heading = box.getByRole('heading');
  await expect(heading).toBeFocused();

  const fits = async () => {
    const frame = await box.boundingBox();
    expect([frame.x >= 0, frame.y >= 0, frame.x + frame.width <= 375, frame.y + frame.height <= 667], JSON.stringify(frame)).toEqual([true, true, true, true]);
    for (const key of await box.getByRole('button').all()) expect((await key.boundingBox()).height).toBeGreaterThanOrEqual(44);
    expect(await b.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  };
  await fits();
  await expectNoSeriousA11y(b, 'the changed-elsewhere dialog');

  await b.keyboard.press('Enter'); // on the heading: nothing is chosen
  await b.keyboard.press('Space');
  await expect(heading).toBeFocused();
  expect([stored(account, 'strategies'), apiB.strategyPuts.length]).toEqual([['From A'], 1]);
  await b.keyboard.press('Shift+Tab'); // back from the heading stays inside
  await expect(mine).toBeFocused();
  await b.keyboard.press('Tab');
  await expect(load).toBeFocused();
  await b.keyboard.press('Shift+Tab');
  await expect(mine).toBeFocused();
  await b.keyboard.press('Escape');
  await expect(box).toHaveCount(0);
  await expect(b.getByRole('alert')).toHaveText(CHANGED);
  await expect(nameIn(b, 'Strategy editor')).toHaveValue('From B');
  await expect(btn(b, 'Save changes')).toBeFocused();
  expect([stored(account, 'strategies'), apiB.strategyPuts.length]).toEqual([['From A'], 1]);

  await b.keyboard.press('Enter'); // the next save asks again
  await expect(heading).toBeFocused();
  await b.keyboard.press('Tab');
  await expect(load).toBeFocused(); // the first button after the heading
  await b.keyboard.press('Tab');
  await b.keyboard.press('Enter');
  await expect(note(b)).toHaveText('Saved');
  expect(stored(account, 'strategies')).toEqual(['From B']);
});
