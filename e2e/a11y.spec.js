import { test, expect, stubApi, seedRandom, login, submitLogin, openTable, placeBet, sampleRounds, VEGAS } from './fixtures';
import { expectNoSeriousA11y, expectScreenContrastInEveryLook } from './a11y';

// Automated accessibility scans (#120): axe on each screen; serious and critical violations fail (see e2e/a11y.js).

test('sign-in page has no serious accessibility violations (#120)', async ({ page }) => {
  await stubApi(page);
  await page.goto('/login');
  await expect(page.getByRole('button', { name: 'Log in', exact: true })).toBeVisible();
  await expectNoSeriousA11y(page, 'sign-in');
});

test('Create an account has no serious accessibility violations, empty and with its errors showing (#87)', async ({ page }) => {
  await stubApi(page);
  await page.goto('/signup');
  await expect(page.getByRole('heading', { level: 1, name: 'Create an account' })).toBeVisible();
  await expectNoSeriousA11y(page, 'create an account');
  await page.getByLabel('Username', { exact: true }).fill('ab');
  await page.getByLabel('Email', { exact: true }).fill('nope');
  await expect(page.getByText('Invalid email format.')).toBeVisible();
  await expectNoSeriousA11y(page, 'create an account, with errors');
  await expectScreenContrastInEveryLook(page, 'create an account, with errors');
});

test('Home, signed out and signed in, and the Error screen have no serious accessibility violations (#87)', async ({ page }) => {
  await stubApi(page, { meFailures: 1 });
  await page.goto('/');
  await expect(page.getByText('Please log in to start playing.')).toBeVisible();
  await expectNoSeriousA11y(page, 'home, signed out');

  await page.addInitScript(() => sessionStorage.setItem('bj.token', 'e2e-token'));
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Can\'t reach the table' })).toBeVisible();
  await expectNoSeriousA11y(page, 'error screen');
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByText('Place your bets', { exact: true })).toBeVisible({ timeout: 15_000 });
  await page.getByRole('button', { name: 'Menu' }).click();
  await page.getByRole('navigation', { name: 'Menu' }).getByRole('button', { name: 'Home' }).click();
  await expect(page.getByText('Signed in as tester')).toBeVisible();
  await expect(page.locator('main.page.home')).toBeVisible(); // Home has no hero any more (L2-5): nothing on it pops in
  await expectNoSeriousA11y(page, 'home, signed in');
  await expectScreenContrastInEveryLook(page, 'home, signed in');
});

test('the Loading screen has no serious accessibility violations (#214)', async ({ page }) => {
  await stubApi(page);
  let answer;
  const held = new Promise((resolve) => { answer = resolve; });
  await page.route('http://api.e2e.test/**/player/me', async (route) => { await held; await route.fallback(); });
  await page.addInitScript(() => sessionStorage.setItem('bj.token', 'e2e-token'));
  await page.goto('/');
  await expect(page.getByText('Shuffling up...')).toBeVisible();
  await expectNoSeriousA11y(page, 'loading');
  answer();
});

test('the Table rules sheet has no serious accessibility violations, over the table and over Home (#87)', async ({ page }) => {
  await stubApi(page);
  await openTable(page);
  await page.getByRole('button', { name: 'Table rules' }).click();
  const sheet = page.getByRole('dialog', { name: 'Table rules' });
  await expect(sheet).toBeVisible();
  await expectNoSeriousA11y(page, 'rules sheet, over the table');
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: 'Menu' }).click();
  await page.getByRole('navigation', { name: 'Menu' }).getByRole('button', { name: 'Home' }).click();
  await page.getByRole('button', { name: 'Table rules' }).click();
  await expect(sheet).toBeVisible();
  await expectNoSeriousA11y(page, 'rules sheet, over Home');
});

test('game board while betting has no serious accessibility violations (#120)', async ({ page }) => {
  await stubApi(page);
  await openTable(page);
  await expectNoSeriousA11y(page, 'board, betting');
});

test('game board mid-round has no serious accessibility violations (#120)', async ({ page }) => {
  await stubApi(page);
  await seedRandom(page, 183); // the smoke test's deal: king of diamonds + 4 of clubs against a 6 of clubs, a jack in the hole
  await openTable(page);
  await placeBet(page);
  await page.getByRole('button', { name: 'Deal', exact: true }).click();
  await expect(page.getByRole('img', { name: 'king of diamonds' })).toBeVisible();
  await expect(page.getByRole('img', { name: '6 of clubs' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Hit' })).toBeEnabled({ timeout: 15_000 }); // the keys wake up once the cards have landed
  await expect(page.locator('.board.busy')).toHaveCount(0);
  await expect(page.locator('.bal-lbl')).toHaveCSS('opacity', '1'); // on a phone the bet badge hides the label for 3 s: axe skips a hidden one
  await expectNoSeriousA11y(page, 'board, mid-round');
});

test('game board at the results has no serious accessibility violations, and announces them (#85)', async ({ page }) => {
  await stubApi(page);
  await seedRandom(page, 183); // the smoke test's deal: Hit makes 19, Stand, the dealer draws to 19 (a push)
  await openTable(page);
  await placeBet(page);
  await page.getByRole('button', { name: 'Deal', exact: true }).click();
  await page.getByRole('button', { name: 'Hit', exact: true }).click({ timeout: 15_000 });
  await expect(page.getByRole('img', { name: '5 of hearts' })).toBeVisible();
  await page.getByRole('button', { name: 'Stand', exact: true }).click({ timeout: 15_000 });
  await expect(page.getByRole('button', { name: 'Next hand' })).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('.board.busy')).toHaveCount(0);
  await expect(page.locator('.msg .verdict')).toBeVisible();
  await expect(page.locator('.bal .delta')).toHaveCSS('opacity', '1'); // the balance badge is on show for the scan: axe skips a faded-out one
  await expect(page.getByText('Hand 1: push, 19. Dealer: 19.')).toBeAttached(); // what a screen reader hears
  await expect(page.locator('[aria-live]')).toHaveCount(1); // one live region on the table
  await expectNoSeriousA11y(page, 'board, results');
});

// Touch targets (#85): 44 px or more, in both directions, on the table's top bar (and its open menu), the dock's keys in every face, and the sign-in form.
const tooSmall = (locator) => locator.evaluateAll((els) => els
  .filter((el) => el.checkVisibility())
  .map((el) => [el.getAttribute('aria-label') || el.textContent.trim().slice(0, 20) || el.placeholder, Math.round(el.getBoundingClientRect().width), Math.round(el.getBoundingClientRect().height)])
  .filter(([, w, h]) => w < 44 || h < 44));

test('the top bar, its menu and the dock keys are at least 44 px, in every face of the dock (#85)', async ({ page }) => {
  await stubApi(page);
  await seedRandom(page, 65); // the layout test's round: offers (insurance), your move, the results
  await openTable(page);
  const bar = page.getByRole('banner').getByRole('button');
  const dock = page.getByRole('contentinfo', { name: 'Controls' }).getByRole('button');
  const small = async (label) => expect({ label, found: [...await tooSmall(bar), ...await tooSmall(dock)] }, `${label}: targets under 44 px`).toEqual({ label, found: [] });
  await placeBet(page);
  await small('betting');
  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  await expect(page.getByRole('navigation', { name: 'Menu' })).toBeVisible();
  expect(await tooSmall(page.getByRole('navigation', { name: 'Menu' }).getByRole('button')), 'the open menu').toEqual([]);
  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  await page.getByRole('button', { name: 'Deal', exact: true }).click();
  const offers = page.getByRole('group', { name: 'Offers' });
  await expect(offers.getByRole('button', { name: 'Insurance $5' })).toBeEnabled({ timeout: 15_000 });
  await small('offers');
  await offers.getByRole('button', { name: 'No thanks' }).click();
  await expect(page.getByRole('button', { name: 'Hit', exact: true })).toBeEnabled({ timeout: 15_000 });
  await small('your move');
  await page.getByRole('button', { name: 'Stand', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Next hand' })).toBeVisible({ timeout: 30_000 });
  await small('results');
});

test('the sign-in form has 44 px targets (#85)', async ({ page }) => {
  await stubApi(page);
  await page.goto('/login');
  await expect(page.getByRole('button', { name: 'Log in', exact: true })).toBeVisible();
  expect(await tooSmall(page.locator('main').getByRole('textbox').or(page.locator('main input')).or(page.locator('main').getByRole('button'))), 'sign-in').toEqual([]);
});

// Settings is one page (#84): scan it closed, then once per section opened.

test.describe('settings', () => {
  test.beforeEach(async ({ page }) => {
    await stubApi(page);
    await login(page);
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    // Scan only once the loaded table shows (the fixture's Rate of Play), as settings.spec.js does.
    await expect(page.getByRole('button', { name: /^Gameplay/ })).toContainText('Very fast');
  });

  test('Settings with every section closed has no serious accessibility violations (#84)', async ({ page }) => {
    await expect(page.getByRole('button', { name: /^Table rules/ })).toHaveAttribute('aria-expanded', 'false');
    await expectNoSeriousA11y(page, 'settings, closed');
  });

  for (const name of ['Table rules', 'Gameplay', 'Chips', 'Appearance', 'Sound & haptics', 'Account']) {
    test(`Settings with ${name} open has no serious accessibility violations (#84)`, async ({ page }) => {
      await page.getByRole('button', { name: new RegExp(`^${name}`) }).click();
      await expect(page.getByRole('button', { name: new RegExp(`^${name}`) })).toHaveAttribute('aria-expanded', 'true');
      await expectNoSeriousA11y(page, `settings, ${name} open`);
    });
  }

  // Sound is "coming soon" (#252), so Volume can no longer be enabled: the scan has Vibration on and the save bar over the dimmed controls.
  test('Settings with Sound & haptics open, Sound coming soon and Vibration on has no serious accessibility violations (#86, #252)', async ({ page }) => {
    await page.getByRole('button', { name: /^Sound & haptics/ }).click();
    await page.locator('label.sw', { hasText: 'Vibration' }).click(); // the checkbox sits under its track: tap the row
    await expect(page.getByRole('switch', { name: /^Vibration/ })).toBeChecked();
    await expect(page.getByText('Coming soon', { exact: true })).toHaveCount(2); // under Sound and under Volume
    await expect(page.getByRole('slider', { name: 'Volume' })).toHaveAttribute('aria-disabled', 'true');
    await expectNoSeriousA11y(page, 'settings, Sound & haptics open, coming soon');
  });

  test('Settings with unsaved changes and the save bar has no serious accessibility violations (#84)', async ({ page }) => {
    await page.getByRole('button', { name: /^Table rules/ }).click();
    await page.getByRole('radiogroup', { name: 'Surrender', exact: true }).getByRole('radio', { name: /^None/ }).click();
    await expect(page.getByRole('region', { name: 'Unsaved changes', exact: true })).toBeVisible();
    await expectNoSeriousA11y(page, 'settings, unsaved changes');
  });

  test('Settings preset dropdown open has no serious accessibility violations (#84)', async ({ page }) => {
    await page.getByRole('button', { name: /^Table rules/ }).click();
    await page.getByRole('button', { name: /^Preset/ }).click();
    await expect(page.getByRole('listbox')).toBeFocused();
    await expectNoSeriousA11y(page, 'settings, preset dropdown');
  });

  test('Settings confirm dialog (Discard your changes?) has no serious accessibility violations (#84)', async ({ page }) => {
    await page.getByRole('button', { name: /^Gameplay/ }).click();
    await page.locator('label.sw', { hasText: 'Show the count' }).click(); // the checkbox sits under its track: tap the row
    await page.getByRole('button', { name: 'Table', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Discard your changes?' })).toBeVisible();
    await expectNoSeriousA11y(page, 'settings, discard dialog');
  });
});

// Analytics (#15): every section with data, the chart tooltips and table views, in both modes and every felt; then its other states.
const openAnalytics = async (page) => {
  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  await page.getByRole('navigation', { name: 'Menu' }).getByRole('button', { name: 'Analytics' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Analytics' })).toBeVisible();
};
const statsSection = (page, name) => page.getByRole('button', { name: new RegExp(`^${name}`) });
const everyFelt = async (page, label) => {
  for (const felt of ['green', 'blue', 'red']) {
    await page.locator('html').evaluate((el, to) => { el.dataset.felt = to; }, felt);
    await expectNoSeriousA11y(page, `${label}, ${felt}`);
  }
};

for (const mode of ['dark', 'light']) {
  test(`Analytics, its sections, tooltips and tables, has no serious accessibility violations in every felt, ${mode} (#15)`, async ({ page }) => {
    test.slow(); // a dozen scans
    await stubApi(page, { settings: { ...VEGAS, playTimeout: 250, mode }, rounds: sampleRounds(8) });
    await login(page);
    await openAnalytics(page);
    await expect(page.locator('html')).toHaveAttribute('data-mode', mode);
    await expectNoSeriousA11y(page, 'analytics, closed');

    await statsSection(page, 'Overview').click();
    const line = page.getByRole('slider', { name: 'Net by day' });
    await line.focus();
    await expect(page.locator('.ln-plot .viz-tip')).toBeVisible();
    await expectNoSeriousA11y(page, 'analytics overview, line tooltip');
    await page.locator('.bars li').first().focus();
    await expect(page.locator('.bars li').first().locator('.viz-tip')).toBeVisible();
    for (const summary of await page.locator('.viz-table summary').all()) await summary.click();
    await expect(page.getByRole('region', { name: 'Net by day, as a table' })).toBeVisible();
    await everyFelt(page, `analytics overview, tables open, ${mode}`);

    await statsSection(page, 'History').click();
    await page.locator('.rnd-h').nth(1).click();
    await page.locator('.rnd-h').nth(2).click(); // a refused hand
    await expect(page.locator('.tag.refused').first()).toBeVisible();
    await everyFelt(page, `analytics history, rounds open, ${mode}`);

    await statsSection(page, 'Strategy').click();
    await page.getByRole('slider', { name: 'Accuracy by day' }).focus();
    await page.locator('.viz-table summary').click();
    await expect(page.locator('.misses li').first()).toBeVisible();
    await everyFelt(page, `analytics strategy, ${mode}`);
  });

  test(`Analytics, empty, failed and signed out, has no serious accessibility violations, ${mode} (#15)`, async ({ page }) => {
    await stubApi(page, { settings: { ...VEGAS, playTimeout: 250, mode }, roundsFailures: 1 });
    await login(page);
    await openAnalytics(page);
    await statsSection(page, 'History').click();
    await expect(page.getByRole('alert')).toHaveText("Couldn't load your stats.");
    await expectNoSeriousA11y(page, 'analytics, error');
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(page.getByText('Play a few rounds to see your stats')).toBeVisible();
    await expectNoSeriousA11y(page, 'analytics, empty');
    await page.evaluate(() => sessionStorage.clear());
    await page.reload();
    await expect(page.getByText('Please log in to see your stats.')).toBeVisible();
    await expectNoSeriousA11y(page, 'analytics, signed out');
  });
}

// The simulator (#3): results beside basic strategy, a saved run open, an input error, a run under way and the delete dialog.
for (const mode of ['dark', 'light']) {
  test(`the simulator, its results and saved runs, has no serious accessibility violations in every felt, ${mode} (#3)`, async ({ page }) => {
    test.slow();
    await stubApi(page, { settings: { ...VEGAS, playTimeout: 250, mode }, rounds: sampleRounds(8) });
    await login(page);
    await openAnalytics(page);
    await statsSection(page, 'Simulator').click();
    await expect(page.getByText('No saved runs yet')).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('data-mode', mode);
    const run = page.getByRole('button', { name: 'Run', exact: true });
    await page.getByLabel('Strategy', { exact: true }).selectOption('basic-dev');
    await run.click();
    await expect(page.locator('.sim-play')).toBeVisible();
    await page.getByRole('button', { name: 'Save run' }).click();
    await page.getByRole('button', { name: /^Open / }).click();
    await expect(page.locator('.run-open .figs')).toBeVisible();
    await everyFelt(page, `simulator, results and saved runs, ${mode}`);

    await page.getByLabel('Seed').fill('');
    await run.click();
    await page.getByRole('button', { name: /^Rename / }).click();
    await page.getByLabel('New name').fill('');
    await expectNoSeriousA11y(page, `simulator, input error and empty rename, ${mode}`);

    await page.getByLabel('Seed').fill('1');
    await page.evaluate(() => { Worker.prototype.postMessage = () => {}; }); // held where it starts
    await run.click();
    await expect(page.locator('#sim-progress')).toBeVisible();
    await expectNoSeriousA11y(page, `simulator, running, ${mode}`);
    await page.getByRole('button', { name: 'Cancel rename' }).click();
    await page.getByRole('button', { name: /^Delete / }).click();
    await expect(page.getByRole('dialog', { name: 'Delete run?' })).toBeVisible();
    await everyFelt(page, `simulator, delete dialog, ${mode}`);
  });
}

// The strategy editor (#3): the list, the open editor with a changed cell, the ramp and both field errors, and the cell picker.
for (const mode of ['dark', 'light']) {
  test(`the strategy editor and its cell picker have no serious accessibility violations in every felt, ${mode} (#3)`, async ({ page }) => {
    test.slow();
    const mine = { id: '0f8fad5b-d9cb-469f-a165-70867728950e', name: 'Mine', chart: 'H'.repeat(340), deviations: false, betRamp: '25:1,1,2,4,8' };
    await stubApi(page, { settings: { ...VEGAS, playTimeout: 250, mode, strategyId: mine.id }, strategies: [mine] });
    await login(page);
    await openAnalytics(page);
    await statsSection(page, 'Strategy').click();
    await page.getByRole('button', { name: 'Edit Mine' }).click();
    await expect(page.locator('.cc[data-differs]').first()).toBeVisible();
    await everyFelt(page, `strategy editor, ${mode}`);
    await page.getByLabel('Name', { exact: true }).fill('');
    await page.getByLabel('Unit', { exact: true }).fill('0');
    await expectNoSeriousA11y(page, `strategy editor with errors, ${mode}`);
    await page.locator('[data-cell="h5v2"]').click();
    await expect(page.getByRole('dialog', { name: 'Hard 5 vs 2' })).toBeVisible();
    await everyFelt(page, `cell picker, ${mode}`);
  });
}

// Re-auth for account changes (BlackJackAPI#71): the new Settings field and the Delete profile dialog, each with its errors showing, in both modes.
for (const mode of ['dark', 'light']) {
  test.describe(`settings re-auth, ${mode}`, () => {
    test.beforeEach(async ({ page }) => {
      await stubApi(page, { settings: { ...VEGAS, playTimeout: 250, mode } });
      await login(page);
      await page.getByRole('button', { name: 'Settings', exact: true }).click();
      await expect(page.getByRole('button', { name: /^Gameplay/ })).toContainText('Very fast');
      await expect(page.locator('html')).toHaveAttribute('data-mode', mode);
    });

    test('the password for a username change: shown, missing and wrong have no serious accessibility violations (BlackJackAPI#71)', async ({ page }) => {
      await page.getByRole('button', { name: /^Account/ }).click();
      await page.getByLabel('Username', { exact: true }).fill('renamed');
      const password = page.getByLabel('Password to save this change');
      await expect(password).toBeVisible();
      await expectNoSeriousA11y(page, 'settings, identity password field');

      await page.getByRole('button', { name: 'Save changes' }).click();
      await expect(password).toBeFocused();
      await expect(password).toHaveAttribute('aria-invalid', 'true');
      await expectNoSeriousA11y(page, 'settings, identity password missing');

      await password.fill('wrong-dummy-password');
      await page.getByRole('button', { name: 'Save changes' }).click();
      await expect(page.getByRole('alert')).toHaveText('Incorrect password.');
      await expect(password).toBeFocused();
      await expectNoSeriousA11y(page, 'settings, identity password wrong');
    });

    test('the Delete profile dialog, open, with the field empty and refused, has no serious accessibility violations (BlackJackAPI#71)', async ({ page }) => {
      await page.getByRole('button', { name: 'Delete profile' }).click();
      const dialog = page.getByRole('dialog', { name: 'Delete profile?' });
      await expect(dialog.getByLabel('Current password')).toBeVisible();
      await expectNoSeriousA11y(page, 'delete dialog, open');

      await dialog.getByRole('button', { name: 'Delete for good' }).click();
      await expect(dialog.getByRole('alert')).toHaveText('Enter your current password to delete your account.');
      await expectNoSeriousA11y(page, 'delete dialog, missing password');

      await dialog.getByLabel('Current password').fill('wrong-dummy-password');
      await dialog.getByRole('button', { name: 'Delete for good' }).click();
      await expect(dialog.getByRole('alert')).toHaveText('Incorrect password.');
      await expectNoSeriousA11y(page, 'delete dialog, wrong password');
    });
  });
}

test('top-up dialog has no serious accessibility violations (#120)', async ({ page }) => {
  await stubApi(page, { startCredits: 40 });
  await openTable(page);
  const balance = page.getByText('Balance', { exact: true });
  for (let i = 0; i < 7; i++) await balance.click();
  await expect(page.getByRole('dialog', { name: 'Enter code' })).toBeVisible();
  await expectNoSeriousA11y(page, 'top-up dialog');
});

// Error, dialog, hover and focus states (#125).
test('sign-in error has no serious accessibility violations (#125)', async ({ page }) => {
  await stubApi(page, { loginError: { status: 401, message: 'Invalid username or password.' } });
  await submitLogin(page);
  await expect(page.getByRole('alert')).toHaveText('Invalid username or password.');
  await expectNoSeriousA11y(page, 'sign-in, error');
  await expectScreenContrastInEveryLook(page, 'sign-in, error');
});

test('top-up dialog error has no serious accessibility violations (#125)', async ({ page }) => {
  await stubApi(page, { startCredits: 40, topUps: [{ status: 400, message: "That didn't work." }] });
  await openTable(page);
  const balance = page.getByText('Balance', { exact: true });
  for (let i = 0; i < 7; i++) await balance.click();
  const dialog = page.getByRole('dialog', { name: 'Enter code' });
  await dialog.getByLabel('Code').fill('wrong-dummy-code');
  await dialog.getByRole('button', { name: 'Submit' }).click();
  await expect(dialog.getByRole('alert')).toHaveText("That didn't work.");
  await expectNoSeriousA11y(page, 'top-up dialog, error');
});

test('top-up dialog with the Code input focused has no serious accessibility violations (#125)', async ({ page }) => {
  await stubApi(page, { startCredits: 40 });
  await openTable(page);
  const balance = page.getByText('Balance', { exact: true });
  for (let i = 0; i < 7; i++) await balance.click();
  await expect(page.getByRole('dialog', { name: 'Enter code' }).getByLabel('Code')).toBeFocused();
  await expectNoSeriousA11y(page, 'top-up dialog, Code focused');
});

test('offers dialog (insurance) has no serious accessibility violations (#125)', async ({ page }) => {
  await stubApi(page);
  await seedRandom(page, 207); // the smoke test's insurance deal: 10 of clubs against an ace of diamonds
  await openTable(page);
  await placeBet(page);
  await page.getByRole('button', { name: 'Deal', exact: true }).click();
  await expect(page.getByRole('group', { name: 'Offers' }).getByRole('button', { name: 'Insurance $5' })).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('.board.busy')).toHaveCount(0);
  await expectNoSeriousA11y(page, 'offers (insurance)');
});

test('hovered and keyboard-focused controls while betting have no serious accessibility violations (#125)', async ({ page }) => {
  await stubApi(page);
  await openTable(page);
  const chip = page.getByRole('button', { name: '$10 chip', exact: true });
  await chip.hover();
  await expectNoSeriousA11y(page, 'board, chip hovered');
  await chip.dblclick(); // a double click selects the chip and bets it
  await expect(page.locator('.delta.down')).toHaveCSS('opacity', '1'); // the bet's "-$10" badge is on show for the next scan: axe skips a hidden one
  const deal = page.getByRole('button', { name: 'Deal', exact: true });
  await deal.hover();
  await expectNoSeriousA11y(page, 'board, Deal hovered');
  await page.keyboard.press('Tab'); // real keyboard focus, so :focus-visible styles apply
  await expect(page.locator(':focus-visible')).toHaveCount(1);
  await expectNoSeriousA11y(page, 'board, keyboard focus');
});

// The helper itself (#205). The fade lasts an hour, so it is certainly still running when the helper is called: no timing involved.
// Its text sits on a real app page. On a made-up page (no viewport meta) axe on CI's Linux WebKit only called it "incomplete"
// (elmPartiallyObscured, read from the CI trace), so neither scan checked its colour. The scan of the faint text at rest guards that.
test('the axe helper scans where a running fade ends: a good end colour passes, a low-contrast one still fails (#205)', async ({ page }) => {
  await stubApi(page);
  await page.goto('/login');
  await expect(page.getByRole('button', { name: 'Log in', exact: true })).toBeVisible();
  await page.addStyleTag({ content: '#probe-box { background: #000 } #probe { color: #fff; font-size: 16px; opacity: .3; transition: opacity 3600s linear } #probe.on { opacity: 1 }' });
  await page.locator('main').evaluate((el) => el.insertAdjacentHTML('afterbegin', '<div id="probe-box"><p id="probe">Fade probe</p></div>')); // opaque box: over the page's gradient axe only says "incomplete"
  const probe = page.locator('#probe');
  const styles = await page.locator('style').count();
  const faint = /color-contrast.*Fade probe/; // one violation line, about this text and no other
  // Control, nothing moving: this engine's axe reports the faint text at all.
  await expect(expectNoSeriousA11y(page, 'faint, at rest')).rejects.toThrow(faint);
  // Starts a fade; answers how many are then running on the text.
  const fade = (on) => probe.evaluate((el, to) => { getComputedStyle(el).opacity; el.classList.toggle('on', to); return el.getAnimations().length; }, on);
  expect(await fade(true)).toBe(1); // still about .3 (too faint), ending at 1
  await expectNoSeriousA11y(page, 'fading in');
  await expect(probe).toHaveCSS('opacity', '1');
  await expect(page.locator('style')).toHaveCount(styles); // the helper took its own style away again
  await expect(probe).toHaveCSS('transition-duration', '3600s');
  expect(await fade(false)).toBe(1); // still about 1 (readable), ending at .3
  const outcome = await expectNoSeriousA11y(page, 'fading out').then(() => 'the scan passed', (e) => e.message);
  await expect(probe).toHaveCSS('opacity', '0.3'); // first where the text ended up, then what axe made of it
  expect(outcome).toMatch(faint);
  await expect(page.locator('style')).toHaveCount(styles); // after a failed scan too
});

// Text straight on the gradient, no box (#214). #7d7d7d is 4.8:1 on the dark --bg and 4.2:1 on the green top colour, so only the scan of the top end can catch it.
test('the axe helper checks text lying on the page gradient, and fails on text it cannot check (#214)', async ({ page }) => {
  await stubApi(page);
  await page.goto('/login');
  await expect(page.getByRole('button', { name: 'Log in', exact: true })).toBeVisible();
  await page.locator('main').evaluate((el) => el.insertAdjacentHTML('afterbegin', '<p id="probe">Gradient probe</p>'));
  const probe = page.locator('#probe');
  await probe.evaluate((el) => { el.style.color = '#7d7d7d'; });
  await expect(expectNoSeriousA11y(page, 'faint on the gradient')).rejects.toThrow(/color-contrast \(serious\) #probe/);
  // Readable text over a gradient of its own: axe cannot judge it, and that must not pass either.
  await probe.evaluate((el) => { el.style.color = '#fff'; el.style.backgroundImage = 'linear-gradient(#000, #111)'; });
  await expect(expectNoSeriousA11y(page, 'unreadable to axe')).rejects.toThrow(/color-contrast could not be checked \(bgGradient\) #probe/);
});
