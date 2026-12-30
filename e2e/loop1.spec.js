import { test, expect, stubApi, seedRandom, login, placeBet, submitLogin, VEGAS } from './fixtures';

// The loop 1 fix pass (#166, L1-10 .. L1-27): what only a real layout shows. Seed 183 is the round described in smoke.spec.js (14 against a 6, Hit draws a 5).
const key = (page, name) => page.getByRole('button', { name, exact: true });
const icon = (locator) => locator.locator('svg use').getAttribute('href');
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, content-type' };

test('the play keys and Next hand carry the mockup\'s icons, and keep their accessible names (L1-10)', async ({ page }) => {
  await stubApi(page);
  await seedRandom(page, 183);
  await login(page);
  await placeBet(page);
  await key(page, 'Deal').click();
  await expect(key(page, 'Hit')).not.toHaveAttribute('aria-disabled', 'true', { timeout: 15_000 });
  expect(await Promise.all(['Double', 'Split', 'Surrender', 'Stand', 'Hit'].map((name) => icon(key(page, name))))).toEqual(
    ['#i-double', '#i-split', '#i-surrender', '#i-stay', '#i-hit']);
  await key(page, 'Hit').click();
  await key(page, 'Stand').click({ timeout: 15_000 });
  await expect(key(page, 'Next hand')).toBeVisible({ timeout: 30_000 });
  expect(await icon(key(page, 'Next hand'))).toBe('#i-next');
});

test('the chip in the bet circle is centred on the ring (L1-11)', async ({ page }) => {
  await stubApi(page);
  await login(page);
  await placeBet(page, 25);
  // The chip has landed when the circle draws its stack. Not when the flying copy has gone: that leaves on the animation's clock, the stack comes on a timer (#202).
  await expect(page.locator('.spot .stack svg')).toBeVisible();
  const off = () => page.evaluate(() => {
    const spot = document.querySelector('.spot').getBoundingClientRect();
    const svg = document.querySelector('.spot .stack svg').getBoundingClientRect();
    // one chip: its face is the top 100 of the viewBox's 106, so its centre is half a width below the svg's top
    return { x: svg.x + svg.width / 2 - (spot.x + spot.width / 2), y: svg.y + svg.width / 2 - (spot.y + spot.height / 2) };
  });
  await expect.poll(async () => Math.hypot((await off()).x, (await off()).y)).toBeLessThan(1.5);
});

test('the base text is 15 px in the --tx ink, and the felt keeps its light ink (L1-15)', async ({ page }) => {
  await stubApi(page);
  await login(page);
  const look = await page.evaluate(() => {
    const probe = document.createElement('i');
    probe.style.color = 'var(--tx)';
    document.body.append(probe);
    const tx = getComputedStyle(probe).color;
    probe.remove();
    return { body: getComputedStyle(document.body).fontSize, bodyColor: getComputedStyle(document.body).color, tx, felt: getComputedStyle(document.querySelector('.felt')).color };
  });
  expect(look.body).toBe('15px');
  expect(look.bodyColor).toBe(look.tx);
  expect(look.felt).toBe('rgb(238, 242, 239)');
});

test('the total pill is 26 px high with 14 px text at every width (L1-16)', async ({ page }) => {
  await stubApi(page);
  await seedRandom(page, 183);
  await login(page);
  await placeBet(page);
  await key(page, 'Deal').click();
  const pill = page.locator('.seat .pill').first();
  await expect(pill).toBeVisible({ timeout: 15_000 });
  await expect(pill).toHaveCSS('opacity', '1'); // it fades in over 220 ms
  const [height, size, radius] = await pill.evaluate((el) => { const c = getComputedStyle(el); return [el.getBoundingClientRect().height, c.fontSize, c.borderTopLeftRadius]; });
  expect(Math.abs(height - 26)).toBeLessThan(0.5); // WebKit measures 26.0009765625 at times: sub-pixel rounding, not a layout change
  expect([size, radius]).toEqual(['14px', '13px']);
});

test('inline links are underlined: Create an account on Log in, Log out on Home (L1-17)', async ({ page }) => {
  await stubApi(page);
  await page.goto('/login');
  await expect(page.getByRole('link', { name: 'Create an account' })).toHaveCSS('text-decoration-line', 'underline');
  await page.goto('/');
  await submitLogin(page);
  await expect(page.getByText('Place your bets', { exact: true })).toBeVisible({ timeout: 20_000 });
  await page.getByRole('button', { name: 'Menu' }).click();
  await page.getByRole('navigation', { name: 'Menu' }).getByRole('button', { name: 'Home' }).click();
  await expect(page.getByRole('button', { name: 'Log out' })).toHaveCSS('text-decoration-line', 'underline');
});

test('with nothing to bet the line says Out of credits and the disabled circle offers no chip (L1-18)', async ({ page }) => {
  await stubApi(page, { startCredits: 0 });
  await login(page); // waits for the line
  await expect(page.locator('#bal')).toHaveText('$0');
  await expect(page.locator('.msg')).toHaveText('Out of credits');
  await expect(page.getByRole('button', { name: 'Bet spot 1, $0', exact: true })).toBeDisabled();
});

test('Settings has only its own head: no global header, nothing dark over a light page (L1-12)', async ({ page }) => {
  await stubApi(page, { settings: { mode: 'light' } });
  await page.addInitScript(() => sessionStorage.setItem('bj.token', 'e2e-token'));
  await page.goto('/settings');
  await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Home' })).toHaveCount(0);
  await expect(page.locator('.bj-header')).toHaveCount(0);
  expect((await page.locator('.s-head').boundingBox()).y).toBe(0);
  const colours = await page.evaluate(() => { const i = document.createElement('i'); i.style.background = 'var(--bg)'; document.body.append(i); const bg = getComputedStyle(i).backgroundColor; i.remove(); return [getComputedStyle(document.querySelector('.settings-screen')).backgroundColor, bg]; });
  expect(colours[0]).toBe(colours[1]); // the page is the token background, with no navy bar above it
});

test('Settings: the column is 680 px with its gutters, a section header is 75 px, and a deep link scrolls its section into view (L1-21, L1-22)', async ({ page }) => {
  await stubApi(page);
  await page.addInitScript(() => sessionStorage.setItem('bj.token', 'e2e-token'));
  await page.goto('/settings#account');
  const { width } = page.viewportSize();
  await expect(page.locator('#sec-account-h')).toHaveAttribute('aria-expanded', 'true');
  expect((await page.locator('.s-body').boundingBox()).width).toBe(Math.min(680, width));
  expect((await page.locator('#sec-rules').boundingBox()).width).toBe(Math.min(648, width - 32));
  expect((await page.locator('#sec-rules-h').boundingBox()).height).toBeCloseTo(75, 0);
  // the deep link scrolled the page (the inner scroller) to the Account section: its header is in view, below the sticky head (scroll-margin 72 px) or as high as the page's end allows
  const scrolled = () => page.locator('.settings-screen').evaluate((el) => el.scrollTop);
  await expect.poll(scrolled).toBeGreaterThan(0);
  const inView = async (id) => { const box = await page.locator(id).boundingBox(); return box.y >= 0 && box.y + 68 <= page.viewportSize().height; };
  expect(await inView('#sec-account-h')).toBe(true);
});

test('Settings: opening a section below a long open one leaves its header on screen; one that is on screen does not move (Q3, #238)', async ({ page }) => {
  await stubApi(page);
  await page.addInitScript(() => sessionStorage.setItem('bj.token', 'e2e-token'));
  await page.goto('/settings#rules');
  const play = page.locator('#sec-play-h');
  await play.click(); // from the foot of Table rules, which closes above it
  await expect(play).toHaveAttribute('aria-expanded', 'true');
  const barEnd = await page.locator('.s-head').evaluate((el) => el.getBoundingClientRect().bottom);
  const top = async (id) => (await page.locator(id).boundingBox()).y;
  await expect.poll(() => top('#sec-play')).toBeGreaterThanOrEqual(barEnd);
  expect(await top('#sec-play')).toBeLessThan(barEnd + 30);

  const scrolled = () => page.locator('.settings-screen').evaluate((el) => el.scrollTop);
  await page.locator('.settings-screen').evaluate((el) => { el.scrollTop = 0; });
  await page.locator('#sec-rules-h').click();
  await expect(page.locator('#sec-rules-h')).toHaveAttribute('aria-expanded', 'true');
  expect(await scrolled()).toBe(0);
});

// L1 (#238). The document is locked (index.css), but code (focus, scrollIntoView) still moves it once anything makes it taller than the window: the page's top bar is then
// gone and no scroll brings it back. So it must have no room to move at all, which covers every such call on the page.
async function pageStays(page, where) {
  const moved = await page.evaluate(() => {
    const doc = document.scrollingElement;
    const at = doc.scrollTop;
    doc.scrollTop = 9999;
    const room = doc.scrollTop;
    doc.scrollTop = at;
    return { at, room, bar: document.querySelector('.s-head, .top')?.getBoundingClientRect().top };
  });
  expect(moved, where).toEqual({ at: 0, room: 0, bar: 0 });
}

test('the top bar of Settings and Analytics stays on every way in, and nothing in them can move the page (L1, #238)', async ({ page }) => {
  await stubApi(page);
  await login(page);
  const opened = async (id, where) => {
    await expect(page.locator(`#sec-${id}-h`)).toHaveAttribute('aria-expanded', 'true');
    await expect(page.locator(`#sec-${id}-b :is(button, input, select)`).first()).toBeVisible();
    await expect(page.locator(`#sec-${id}-h`)).toBeInViewport({ ratio: 1 });
    await pageStays(page, where);
  };
  const menu = async (item) => { await key(page, 'Menu').click(); await page.getByRole('navigation', { name: 'Menu' }).getByRole('button', { name: item, exact: true }).click(); };

  await key(page, 'Table rules').click();
  await page.getByRole('link', { name: 'Change rules' }).click();
  await opened('rules', 'Table rules > Change rules');
  for (const id of ['play', 'chips', 'look', 'sound', 'account']) { await page.locator(`#sec-${id}-h`).click(); await opened(id, `Settings, ${id} by a tap`); }

  // a Save without the password centres its field; the later one by keyboard brings the header into view
  await page.locator('input[name="userName"]').fill('renamed');
  await page.locator('#sec-play-h').click();
  await key(page, 'Save changes').click();
  await expect(page.locator('input[name="identityPassword"]')).toBeFocused();
  await pageStays(page, 'a Save held for the password');
  await key(page, 'Discard').focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#sec-account-h')).toBeFocused();
  await pageStays(page, 'Discard by keyboard');

  await page.locator('#sec-play-h').click();
  await page.getByRole('link', { name: 'Strategy settings' }).click();
  await opened('strategy', 'the Strategy settings link');
  for (const [name, id] of [['Strategy', 'strategy'], ['Simulator', 'simulator']]) {
    await key(page, 'Settings').click();
    await page.getByRole('link', { name, exact: true }).click();
    await opened(id, `the ${name} link`);
  }
  await key(page, 'Table').click();
  await menu('Strategy');
  await opened('strategy', 'Menu > Strategy');
  await key(page, 'New strategy').click();
  await expect(page.locator('[data-cell="h5v2"]')).toBeVisible();
  await page.locator('[data-cell="h5v2"]').focus();
  for (let i = 0; i < 15; i++) await page.keyboard.press('ArrowDown');
  await pageStays(page, 'the chart, by arrow keys');
  await page.locator('#sec-simulator-h').click();
  await opened('simulator', 'Simulator opened below Strategy');

  for (const [path, ids] of [['/settings', ['rules', 'play', 'account']], ['/stats', ['overview', 'history', 'strategy', 'simulator']]]) {
    for (const id of ids) {
      await page.goto('about:blank');
      await page.goto(`${path}#${id}`);
      await expect(page.locator(`#sec-${id}-h`)).toBeInViewport({ ratio: 1 });
      await expect(page.locator(`#sec-${id}-b`)).not.toBeEmpty();
      await pageStays(page, `${path}#${id}`);
    }
  }
});

// L3 (#238). The bar lies inside the scroller's scroll-padding, so a plain focus() on a button in it scrolled the page.
test('closing a dialog or the menu of the top bar leaves the page where it was, with the focus back on the bar (L3, #238)', async ({ page }) => {
  await stubApi(page);
  await page.addInitScript(() => sessionStorage.setItem('bj.token', 'e2e-token'));
  const scroller = page.locator('.settings-screen');
  const menu = key(page, 'Menu');
  // a raw click: locator.click() scrolls first, and for a button on the bar that moves the page by itself
  const tap = async (locator) => { const box = await locator.boundingBox(); await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2); };
  const pick = async (item) => { await tap(menu); await tap(page.getByRole('navigation', { name: 'Menu' }).getByRole('button', { name: item, exact: true })); };
  const down = async () => { await scroller.evaluate((el) => { el.scrollTop = 700; }); await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBe(700); };
  const stayed = async (opener, where) => {
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(opener).toBeFocused();
    expect(await scroller.evaluate((el) => el.scrollTop), where).toBe(700);
  };
  for (const path of ['/settings#rules', '/stats#strategy']) {
    await page.goto('about:blank');
    await page.goto(path);
    await expect(page.locator('.sec-b:not([hidden]) [role="radiogroup"]').first()).toBeVisible();
    await down();
    await pick('Table rules');
    await page.getByRole('dialog', { name: 'Table rules' }).getByRole('button', { name: 'Close' }).click();
    await stayed(menu, `${path}: the rules sheet`);
    await down();
    await pick('Log out');
    await key(page, 'Stay logged in').click();
    await stayed(menu, `${path}: Stay logged in`);
    await down();
    await tap(menu);
    await expect(menu).toHaveAttribute('aria-expanded', 'true');
    await page.keyboard.press('Escape');
    await stayed(menu, `${path}: Escape from the menu`);
  }
  await page.goto('/settings#rules');
  await page.locator('[data-rule]:not([aria-checked="true"]):not([aria-disabled="true"])').first().click();
  await down();
  await tap(key(page, 'Table'));
  await key(page, 'Keep editing').click();
  await stayed(key(page, 'Table'), 'Table > Keep editing');
});

test('closing a dialog opened by keyboard from a control in the page gives the focus back to it, on screen and not covered (L3, #238)', async ({ page }) => {
  await stubApi(page, { settings: { ...VEGAS, playTimeout: 250 } });
  await page.addInitScript(() => sessionStorage.setItem('bj.token', 'e2e-token'));
  const back = async (opener, close, away) => {
    await opener.focus();
    if (away) { await page.locator('.settings-screen').evaluate((el) => { el.scrollTop = 0; }); await expect(opener).not.toBeInViewport(); } // focused, then scrolled off with the wheel
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog')).toBeVisible();
    if (close) await key(page, close).click(); else await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(opener).toBeFocused();
    await expect(opener).toBeInViewport({ ratio: 1 });
    expect(await opener.evaluate((el) => { const r = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); })).toBe(true);
  };
  await page.goto('/settings#account');
  await back(key(page, 'Log out'), 'Stay logged in');
  await back(key(page, 'Delete profile'), 'Keep my profile');
  await back(key(page, 'Delete profile'));
  await page.goto('/stats#strategy');
  await key(page, 'New strategy').click();
  await back(page.locator('[data-cell="h16v10"]'));
  await page.keyboard.press('Enter'); // a change, so that Reset chart asks
  await page.getByRole('dialog').getByRole('radio', { name: 'Stand', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('[data-cell="h16v10"]')).toBeInViewport({ ratio: 1 });
  await back(key(page, 'Reset chart'), 'Keep my changes');
  await back(key(page, 'Reset chart'), 'Keep my changes', true);
});

test('the table has no room to move either: betting, the rules sheet, a hand with tips and odds, the results (L1, #238)', async ({ page }) => {
  await stubApi(page, { settings: { ...VEGAS, playTimeout: 250, strategyHelp: 'coach', showOdds: true, handSpots: 3 } });
  await seedRandom(page, 183);
  await login(page);
  await pageStays(page, 'betting');
  await key(page, 'Table rules').click();
  await expect(page.getByRole('dialog', { name: 'Table rules' }).getByRole('button', { name: 'Close' })).toBeFocused();
  await pageStays(page, 'the rules sheet');
  await page.keyboard.press('Escape');
  await placeBet(page);
  await key(page, 'Deal').click();
  await expect(key(page, 'Why this move')).toBeVisible({ timeout: 15_000 });
  await key(page, 'Why this move').click();
  await expect(page.getByRole('note')).toBeFocused();
  await pageStays(page, 'a hand, with the why open');
  await page.keyboard.press('Escape');
  await page.keyboard.press('s');
  await expect(key(page, 'Next hand')).toBeFocused({ timeout: 30_000 });
  await pageStays(page, 'the results');
});

test('a refused opening bet voids the round; its cards are not put back, so the next deal draws different ones (L1-27, by design)', async ({ page }) => {
  await stubApi(page);
  await seedRandom(page, 183);
  await login(page);
  let refuse = true;
  // the refusal arrives once the first cards are face up (as it can in life: a slow answer), so there is a voided round to compare with
  await page.route('**/api/ledger/bet', async (route) => {
    if (!refuse || route.request().method() !== 'POST') return route.fallback();
    await page.waitForFunction(() => window.__seen.length >= 2, null, { timeout: 15_000 });
    return route.fulfill({ status: 400, contentType: 'application/json', headers: CORS, body: '{"message":"Not enough credit"}' });
  });
  // the names of the cards on the felt, in the order they first show (a refusal clears the table, so this is the only way to see the voided round's cards)
  await page.evaluate(() => {
    window.__seen = [];
    new MutationObserver(() => { for (const el of document.querySelectorAll('img.fly-front')) { const name = el.getAttribute('alt'); if (name && !window.__seen.includes(name)) window.__seen.push(name); } })
      .observe(document.body, { subtree: true, childList: true, attributes: true });
  });
  await placeBet(page, 25);
  await key(page, 'Deal').click();
  await expect(page.locator('.msg .notice')).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('.discard')).not.toHaveClass(/empty/); // the voided round's cards are in the discard pile
  const voided = await page.evaluate(() => window.__seen);
  expect(voided.length).toBeGreaterThanOrEqual(2);
  refuse = false;
  await page.evaluate(() => { window.__seen = []; });
  await placeBet(page, 25);
  await key(page, 'Deal').click();
  await expect.poll(() => page.evaluate(() => window.__seen.length), { timeout: 20_000 }).toBeGreaterThanOrEqual(voided.length);
  expect((await page.evaluate(() => window.__seen)).slice(0, voided.length), 'not the same cards again').not.toEqual(voided);
});
