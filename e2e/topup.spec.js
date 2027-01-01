import { test, expect, stubApi, openTable, placeBet, VEGAS } from './fixtures';

// Hidden credits top-up (#90). The real code is never written here: every test types this arbitrary stand-in.
const CODE = 'dummy-code-123';
const V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

// The balance in the top bar (the chip buttons also read '$100').
const shown = (page) => page.locator('#bal');

// Seven quick clicks on the balance (the hidden gesture: 7 within 3 s). Raw mouse clicks at one point: locator.click() re-checks the element
// each time (~0.4-0.6 s per click in WebKit), which can push 7 clicks past the 3 s window.
async function tapBalance(page, times = 7) {
  const box = await page.getByText('Balance', { exact: true }).boundingBox();
  for (let i = 0; i < times; i++) await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
}

test('seven taps on a low balance open the prompt: a wrong code fails generically, the right one tops up (#90)', async ({ page }) => {
  const api = await stubApi(page, {
    startCredits: 40,
    topUps: [
      { status: 400, message: "That didn't work." },
      { status: 200, credits: 10040 },
    ],
  });
  await openTable(page);
  await expect(shown(page)).toHaveText('$40');
  await expect(page.getByRole('dialog')).toHaveCount(0);

  await tapBalance(page);
  const dialog = page.getByRole('dialog', { name: 'Enter code' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel('Code')).toBeFocused();
  await expect(dialog.getByLabel('Code')).toHaveAttribute('type', 'password');

  await dialog.getByLabel('Code').fill('wrong-dummy-code');
  await dialog.getByRole('button', { name: 'Submit' }).click();
  await expect(dialog.getByRole('alert')).toHaveText("That didn't work.");
  await expect(dialog.getByLabel('Code')).toHaveValue('');
  await expect(dialog.getByLabel('Code')).toBeFocused();

  await dialog.getByLabel('Code').fill(CODE);
  await dialog.getByRole('button', { name: 'Submit' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(shown(page)).toHaveText('$10,040');
  await expect(page.getByText(CODE)).toHaveCount(0);

  expect(api.topups).toEqual([
    { code: 'wrong-dummy-code', requestId: expect.stringMatching(V4) },
    { code: CODE, requestId: expect.stringMatching(V4) },
  ]);
  expect(api.topups[0].requestId).not.toBe(api.topups[1].requestId); // each submit is its own request
  expect(api.failed).toEqual([]);
});

test('a locked-out code attempt shows the wait from Retry-After, and no retry follows (#90)', async ({ page }) => {
  const api = await stubApi(page, {
    startCredits: 40,
    topUps: [{ status: 429, message: 'Too many attempts.', headers: { 'Retry-After': '600' } }],
  });
  await openTable(page);
  await tapBalance(page);
  const dialog = page.getByRole('dialog', { name: 'Enter code' });
  await dialog.getByLabel('Code').fill(CODE);
  await dialog.getByRole('button', { name: 'Submit' }).click();
  await expect(dialog.getByRole('alert')).toHaveText('Too many attempts. Try again later in about 10 minutes.');
  await expect(dialog.getByRole('button', { name: 'Submit' })).toBeEnabled();
  expect(api.topups).toHaveLength(1); // a lockout is final for this attempt; the stub would 501 a second call
  await expect(shown(page)).toHaveText('$40');
});

test('Escape and Cancel close the prompt and leave the balance alone (#90)', async ({ page }) => {
  const api = await stubApi(page, { startCredits: 40 });
  await openTable(page);
  await tapBalance(page);
  // The box opens after the balance read (#260), so it can be painted a moment before it listens for Escape: wait until it has taken focus.
  await expect(page.getByRole('dialog').getByLabel('Code')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await tapBalance(page);
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(shown(page)).toHaveText('$40');
  expect(api.topups).toEqual([]);
});

test('seven taps open nothing at $100 or more (#90)', async ({ page }) => {
  await stubApi(page, { startCredits: 100 });
  await openTable(page);
  await tapBalance(page, 14);
  await expect(shown(page)).toHaveText('$100');
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('the backdrop covers the whole viewport, header and betting footer included (#90)', async ({ page }) => {
  await stubApi(page, { startCredits: 40 });
  await openTable(page);
  await tapBalance(page);
  await expect(page.getByRole('dialog', { name: 'Enter code' })).toBeVisible();

  // Header and footer controls sit under the overlay, so a real click there could not reach them.
  const settings = await page.getByRole('button', { name: 'Settings', exact: true }).boundingBox();
  const chip = await page.getByRole('button', { name: '$10 chip', exact: true }).boundingBox();
  const { width, height } = page.viewportSize();
  const points = [
    [2, 2], [width / 2, 2], [width - 3, 2], // header: corners and top edge
    [settings.x + settings.width / 2, settings.y + settings.height / 2], // the Settings button
    [chip.x + chip.width / 2, chip.y + chip.height / 2], // a betting chip
    [2, height - 3], [width / 2, height - 3], [width - 3, height - 3], // bottom edge
  ];
  const outside = await page.evaluate(
    (pts) => pts.filter(([x, y]) => !document.elementFromPoint(x, y)?.closest('.dlg-overlay')),
    points,
  );
  expect(outside).toEqual([]);
  expect(await page.evaluate(() => document.querySelector('.dlg-overlay').parentElement === document.body)).toBe(true);
});

test('the code dialog is styled like the other dialogs: surface, radius 22, Cancel then a primary Submit, 358 px wide on a phone (L1-13)', async ({ page }) => {
  await stubApi(page, { startCredits: 40 });
  await openTable(page);
  await tapBalance(page);
  const dialog = page.getByRole('dialog', { name: 'Enter code' });
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveCSS('border-radius', '22px');
  await expect(dialog).toHaveCSS('border-top-width', '1px');
  const { width } = page.viewportSize();
  const box = await dialog.boundingBox();
  expect(box.width).toBe(Math.min(380, width - 32)); // 358 at 390 wide; the shared .dlg max-width
  const [cancel, submit] = await dialog.getByRole('button').all();
  await expect(cancel).toHaveText('Cancel');
  await expect(submit).toHaveText('Submit');
  const colours = await page.evaluate(() => {
    const dlg = document.querySelector('.dlg.topup');
    const primary = dlg.querySelector('button[type=submit]');
    const root = getComputedStyle(document.documentElement);
    const probe = (v) => { const e = document.createElement('i'); e.style.background = `var(${v})`; document.body.append(e); const c = getComputedStyle(e).backgroundColor; e.remove(); return c; };
    return { bg: getComputedStyle(dlg).backgroundColor, surf: probe('--surf'), btn: getComputedStyle(primary).backgroundColor, accent: probe('--accent'), font: getComputedStyle(dlg.querySelector('h2')).fontFamily, display: root.getPropertyValue('--font-display').trim() };
  });
  expect(colours.bg).toBe(colours.surf);
  expect(colours.btn).toBe(colours.accent);
  expect(colours.font).toContain(colours.display.split(',')[0].replace(/["']/g, '')); // the title is in the display face
});

// #256: on one line (900 px up, or 520 px high and less) only the digits and the label took clicks, not the gap between them or the rest of the bar.
const ONE_LINE = [[1366, 768], [568, 320]];

for (const [width, height] of ONE_LINE) {
  test(`at ${width}x${height} seven clicks in the label-to-number gap and near the bar's edges open the prompt (#256)`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await stubApi(page, { startCredits: 40 });
    await openTable(page);
    const bar = await page.locator('.top-in').boundingBox();
    const label = await page.getByText('Balance', { exact: true }).boundingBox();
    const number = await shown(page).boundingBox();
    const gap = (label.x + label.width + number.x) / 2;
    expect(number.x - (label.x + label.width)).toBeGreaterThan(4); // there is a gap to click
    const points = {
      gap: [gap, label.y + label.height / 2],
      'above the label': [label.x + label.width / 2, bar.y + 2],
      'below the label': [label.x + label.width / 2, bar.y + bar.height - 2],
      'gap, top': [gap, bar.y + 2],
      'gap, bottom': [gap, bar.y + bar.height - 2],
      'above the number': [number.x + number.width / 2, bar.y + 2],
      'below the number': [number.x + number.width / 2, bar.y + bar.height - 2],
    };
    for (const [name, [x, y]] of Object.entries(points)) {
      for (let i = 0; i < 7; i++) await page.mouse.click(x, y);
      await expect(page.getByRole('dialog', { name: 'Enter code' }), name).toBeVisible();
      await page.getByRole('button', { name: 'Cancel' }).click();
      await expect(page.getByRole('dialog')).toHaveCount(0);
    }
  });

  // The widest balance pushes the label furthest towards the menu; the hit area must take nothing from the bar's other targets.
  test(`at ${width}x${height} the menu, count and Settings keep their own clicks beside the balance's hit area (#256)`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await stubApi(page, { startCredits: 1234567.5, settings: { ...VEGAS, playTimeout: 250, showCardCount: true } });
    await openTable(page);
    const menu = page.getByRole('button', { name: 'Menu', exact: true });
    const count = page.getByRole('group', { name: 'Card count' });
    const settings = page.getByRole('button', { name: 'Settings', exact: true });
    for (const target of [menu, count, settings]) {
      await expect(target).toBeVisible();
      const taken = await target.evaluate((el) => {
        const { left, right, top, bottom } = el.getBoundingClientRect();
        const points = [[left + 1, top + 1], [right - 1, top + 1], [(left + right) / 2, (top + bottom) / 2], [left + 1, bottom - 1], [right - 1, bottom - 1]];
        // the buttons' corners are rounded, so a corner may hit the bar behind them: only the balance must never get it
        return points.filter(([x, y]) => document.elementFromPoint(x, y)?.closest('.bal')).length + (el.contains(document.elementFromPoint(...points[2])) ? 0 : 1);
      });
      expect(taken).toBe(0);
    }
    await menu.click();
    await expect(page.locator('.menu')).toBeVisible();
    await menu.click();
    await expect(page.locator('.menu')).toBeHidden();
    await settings.click();
    await expect(page).toHaveURL(/\/settings$/);
  });
}

test('seven taps with a bet in the circle open the prompt, and the chips are still there after the top-up (#256)', async ({ page }) => {
  const api = await stubApi(page, { startCredits: 40, topUps: [{ status: 200, credits: 10040 }] });
  await openTable(page);
  await placeBet(page);
  await expect(shown(page)).toHaveText('$30');
  await tapBalance(page);
  const dialog = page.getByRole('dialog', { name: 'Enter code' });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('Code').fill(CODE);
  await dialog.getByRole('button', { name: 'Submit' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(shown(page)).toHaveText('$10,030'); // the server's 10040, less the $10 still in the circle
  await expect(page.getByRole('button', { name: 'Deal', exact: true })).toBeEnabled();
  expect(api.topups).toHaveLength(1);
  expect(api.bets).toEqual([]); // nothing was dealt
});

test('seven taps open nothing when the shown balance and the bet in the circle come to $100 (#256)', async ({ page }) => {
  await stubApi(page, { startCredits: 100 });
  await openTable(page);
  await placeBet(page);
  await expect(shown(page)).toHaveText('$90');
  await tapBalance(page, 14);
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

// #260 (L6/L20): the shown balance is behind the server's (another tab or device). The 7th tap reads the server's first.
test('seven taps open nothing when the server says the balance is high, and the shown balance is corrected, the chip taken off (#260)', async ({ page }) => {
  const api = await stubApi(page, { startCredits: 40 });
  await openTable(page);
  await placeBet(page);
  await expect(shown(page)).toHaveText('$30');
  let reads = 0;
  await page.route('http://api.e2e.test/api/player/me', (route) => {
    if (route.request().method() !== 'GET') return route.fallback(); // the preflight
    reads += 1;
    return route.fulfill({ status: 200, headers: { 'Access-Control-Allow-Origin': '*' }, contentType: 'application/json', body: JSON.stringify({ userName: 'tester', email: 'tester@e2e.test', credits: 500 }) });
  });

  await tapBalance(page);
  await expect(shown(page)).toHaveText('$490'); // the server's 500, less the $10 in the circle
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(reads).toBe(1);
  await expect(page.getByRole('button', { name: /^Bet spot 1,/ })).toHaveAccessibleName(/^Bet spot 1, \$10\b/);
  expect(api.topups).toEqual([]);
});

test('the top-up window closes while its code is out; no second one opens until it is answered, and the badge is what was added (#256)', async ({ page }) => {
  const api = await stubApi(page, { startCredits: 40, topUps: [{ status: 200, credits: 10040 }] });
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  await page.route('**/ledger/topup', async (route) => {
    if (route.request().method() === 'POST') await held;
    await route.fallback();
  });
  await openTable(page);
  const dialog = page.getByRole('dialog', { name: 'Enter code' });
  const send = async () => {
    await tapBalance(page);
    await dialog.getByLabel('Code').fill(CODE);
    await dialog.getByRole('button', { name: 'Submit' }).click();
    await expect(dialog.getByRole('button', { name: 'Submit' })).toBeDisabled();
  };
  const warns = () => page.evaluate(() => { const e = new Event('beforeunload', { cancelable: true }); dispatchEvent(e); return e.defaultPrevented; });
  await send();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(await warns()).toBe(true); // #256: a reload now could lose it
  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  await page.getByRole('navigation', { name: 'Menu' }).getByRole('button', { name: 'Log out', exact: true }).click();
  const logOut = page.getByRole('dialog', { name: 'Log out?' });
  await expect(logOut).toContainText('A top-up is still being sent and may not go through.');
  await logOut.getByRole('button', { name: 'Stay logged in' }).click();
  await tapBalance(page);
  await expect(page.getByRole('dialog')).toHaveCount(0);

  await placeBet(page); // a chip while the code is out
  await expect(shown(page)).toHaveText('$30');
  release();
  await expect(shown(page)).toHaveText('$10,030');
  await expect(page.locator('.delta')).toHaveText('+$10,000');
  expect(await warns()).toBe(false);
  expect(api.topups).toHaveLength(1);
});
