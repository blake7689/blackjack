import { test, expect, stubApi, seedRandom, login, placeBet, sampleRounds, settleBody, VEGAS } from './fixtures';
import { expectNoSeriousA11y } from './a11y';

// Analytics (#15) at /stats, over the stubbed history API (e2e/fixtures.js).

const section = (page, name) => page.getByRole('button', { name: new RegExp(`^${name}`) });
const tile = (page, label) => page.locator('.tile', { has: page.locator('dt', { hasText: label }) }).locator('dd');

async function openAnalytics(page) {
  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  await page.getByRole('navigation', { name: 'Menu' }).getByRole('button', { name: 'Analytics' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Analytics' })).toBeVisible();
}

async function start(page, stub = {}) {
  const api = await stubApi(page, stub);
  await login(page);
  await openAnalytics(page);
  return api;
}

test('a played round is sent with its summary and shows in Overview, History and Strategy; Table goes back (#15)', async ({ page }) => {
  const api = await stubApi(page);
  await seedRandom(page, 183); // the smoke test's deal: 14 against a 6. Hit is a miss (basic stands), Stand on 19 is right
  await login(page);
  await placeBet(page);
  await page.getByRole('button', { name: 'Deal', exact: true }).click();
  await page.getByRole('button', { name: 'Hit', exact: true }).click({ timeout: 15_000 });
  await expect(page.getByRole('img', { name: '5 of hearts' })).toBeVisible();
  await page.getByRole('button', { name: 'Stand', exact: true }).click({ timeout: 15_000 });
  await expect(page.getByRole('button', { name: 'Next hand' })).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => api.settles.length).toBe(1);
  expect(api.settles).toEqual([settleBody(10)]);
  expect(api.settles[0].round).toMatchObject({ preset: 'Vegas', spots: 1, hands: 1, pushes: 1, decisions: 2, misses: 1 });
  expect(api.settles[0].round).not.toHaveProperty('shoeSeq');

  await openAnalytics(page);
  expect(api.history).toEqual([]); // closed sections fetch nothing
  await section(page, 'Overview').click();
  await expect(tile(page, 'Rounds')).toHaveText('1');
  await expect(tile(page, 'Net')).toHaveText('$0');
  await expect(tile(page, 'Accuracy')).toHaveText('50%');
  expect(api.history.map((r) => r.endpoint)).toEqual(['GET /player/me/rounds/stats']);

  await section(page, 'History').click();
  await expect(page.locator('.rnd-cards')).toHaveText(/^K♦ 4♣ 5♥ vs 6♣ J♥/);
  await expect(page.locator('.shoe-sum')).toContainText('6 decks');
  await page.locator('.rnd-h').click();
  await expect(page.locator('.rnd-hand li')).toHaveText(['Hit — wanted Stand', '✓ Stand']);

  await section(page, 'Strategy').click();
  await expect(page.locator('.misses li')).toHaveText(['Hard 14 vs 6 · hit 1× · wanted Stand · ≈ −19% of the bet each']);

  await page.getByLabel('Range').selectOption('session'); // found by this sign-in's shoeId, not by the device's clock
  await expect(page.locator('.misses li')).toHaveCount(1);
  expect(api.history.at(-1).from).toBeTruthy();

  await page.getByRole('button', { name: 'Table', exact: true }).click();
  await expect(page).toHaveURL(/\/game$/);
  await expect(page.getByRole('button', { name: 'Next hand' })).toBeVisible(); // the round is still there
});

test('History pages 10 rounds at a time, grouped by shoe, and Load more adds the rest (#15, #252)', async ({ page }) => {
  const api = await start(page, { rounds: sampleRounds(14) });
  await section(page, 'History').click();
  await expect(page.locator('.rnd')).toHaveCount(10);
  await expect(page.locator('.shoe-grp').first().locator('h3')).not.toBeEmpty();
  await expect(page.getByText('so far (more of this shoe may follow)')).toHaveCount(1);
  await page.getByRole('button', { name: 'Load more' }).click();
  await expect(page.locator('.rnd')).toHaveCount(14);
  await expect(page.getByRole('button', { name: 'Load more' })).toHaveCount(0);
  await expect(page.getByText('so far (more of this shoe may follow)')).toHaveCount(0);
  expect(api.history.map(({ limit, before }) => [limit, before])).toEqual([['10', undefined], ['10', '5']]);
});

// History has no limit (#252).
const many = (n) => sampleRounds(n).map((r, i) => ({ ...r, createdAt: new Date(Date.now() - i * 1000).toISOString() }));
const history = (page) => page.getByRole('region', { name: 'Round history' });

test('every one of 1,120 stored rounds can be reached with Load more, shoe by shoe (#252)', async ({ page }) => {
  test.slow(); // 112 pages of cards
  const api = await start(page, { rounds: many(1120) });
  await section(page, 'History').click();
  const rows = page.locator('.rnd');
  await expect(rows).toHaveCount(10);
  const more = page.getByRole('button', { name: 'Load more' });
  // clicked in the page: asking for the button by role 111 times over a thousand rows is slow
  for (let shown = 20; shown <= 1120; shown += 10) {
    await history(page).locator('button:not(.rnd-h)', { hasText: 'Load more' }).click();
    await expect(rows).toHaveCount(shown);
  }
  await expect(more).toHaveCount(0);
  await expect(page.getByText('All 1120 rounds loaded')).toBeVisible();
  await expect(page.locator('.shoe-grp')).toHaveCount(160); // seven to a shoe: none split in two by a page boundary
  expect(api.history.filter((r) => r.limit === '10')).toHaveLength(112);
  await history(page).evaluate((el) => { el.scrollTop = el.scrollHeight; });
  await expect(rows.last()).toBeInViewport();
});

test('History scrolls in its box and loads more from the keyboard alone, the focus going to the first round added (#252)', async ({ page }) => {
  await start(page, { rounds: many(25) });
  await section(page, 'History').click();
  const box = history(page);
  await expect(page.locator('.rnd')).toHaveCount(10);
  const { inner, outer, screen } = await box.evaluate((el) => ({ inner: el.scrollHeight, outer: el.clientHeight, screen: innerHeight }));
  expect(inner).toBeGreaterThan(outer);
  expect(outer).toBeLessThan(screen);

  await section(page, 'History').focus();
  await page.keyboard.press('Tab');
  await expect(box).toBeFocused();
  await page.keyboard.press('PageDown');
  await expect.poll(() => box.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);

  const rows = page.locator('.rnd-h');
  await rows.last().focus();
  await page.keyboard.press('Tab');
  const more = page.getByRole('button', { name: 'Load more' });
  await expect(more).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(rows).toHaveCount(20);
  await expect(rows.nth(10)).toBeFocused();
  await expect(rows.nth(10)).toBeInViewport({ ratio: 0.9 });
  await page.keyboard.press('Enter'); // and it opens like any other
  await expect(rows.nth(10)).toHaveAttribute('aria-expanded', 'true');
  await rows.last().focus();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await expect(rows).toHaveCount(25);
  await expect(rows.nth(20)).toBeFocused(); // though the button is gone
});

for (const [status, message] of [[429, "Couldn't load more rounds. Too many requests: wait a minute, then try again."], [503, "Couldn't load more rounds."]]) {
  test(`a Load more answered ${status} keeps the rows, says so in view, and works on the next try (#252)`, async ({ page }) => {
    await start(page, { rounds: many(120) });
    let refuse = true;
    await page.route('http://api.e2e.test/api/player/me/rounds?*', (route) => (refuse && route.request().url().includes('before=') && route.request().method() === 'GET'
      ? route.fulfill({ status, headers: { 'Access-Control-Allow-Origin': '*' }, contentType: 'application/json', body: JSON.stringify({ message: 'Slow down' }) })
      : route.fallback()));
    await section(page, 'History').click();
    const rows = page.locator('.rnd');
    await expect(rows).toHaveCount(10);
    const more = page.getByRole('button', { name: 'Load more' });
    await more.click();
    await expect(page.getByRole('alert')).toHaveText(message);
    await expect(page.getByRole('alert')).toBeInViewport({ ratio: 1 });
    await expect(rows).toHaveCount(10);
    refuse = false;
    await more.click(); // scrolls the box to it if the message pushed it down
    await expect(rows).toHaveCount(20);
    await expect(page.getByRole('alert')).toHaveCount(0);
  });
}

test('the rules and range filters scope the open section (#15)', async ({ page }) => {
  const rounds = sampleRounds(10);
  rounds.slice(6).forEach((r) => { r.createdAt = new Date(Date.now() - 40 * 86_400_000).toISOString(); });
  const api = await start(page, { rounds });
  await section(page, 'History').click();
  await expect(page.locator('.rnd')).toHaveCount(10);
  await page.getByLabel('Rules').selectOption('Europe');
  await expect(page.locator('.rnd')).toHaveCount(2);
  await page.getByLabel('Rules').selectOption('');
  await page.getByLabel('Range').selectOption('30');
  await expect(page.locator('.rnd')).toHaveCount(6);
  await page.getByLabel('Range').selectOption('session'); // no sample round is this sign-in's
  await expect(page.getByText('Play a few rounds to see your stats')).toBeVisible();
  expect(api.history.at(-1)).toEqual({ endpoint: 'GET /player/me/rounds', limit: '100' }); // only the lookup
});

test('a four-figure net stays inside its tile at 320 px (#15)', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  const [round] = sampleRounds(1);
  await start(page, { rounds: [{ ...round, stake: 10, payout: 1260 }] });
  await section(page, 'Overview').click();
  await expect(tile(page, 'Net')).toHaveText('+$1,250');
  const { needs, has } = await tile(page, 'Net').evaluate((el) => ({ needs: el.scrollWidth, has: el.clientWidth }));
  expect(needs, `the amount needs ${needs} px, the tile has ${has}`).toBeLessThanOrEqual(has);
});

// The editor's strategy chart reaches 12 px into its section's padding; that margin once leaked onto every `.chart`. jsdom loads no CSS.
test('charts stay inside their section\'s padding, and the strategy chart fits 320 px with no sideways scroll (#238)', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await start(page, { rounds: sampleRounds(8) });
  const charts = page.locator('figure.chart:visible');
  // How far each chart reaches past the content box of what holds it, in px.
  const inPadding = async (where, count) => {
    await expect(charts).toHaveCount(count);
    const over = await charts.evaluateAll((list) => list.map((chart) => {
      const parent = chart.parentElement;
      const [box, room, css] = [chart.getBoundingClientRect(), parent.getBoundingClientRect(), getComputedStyle(parent)];
      return Math.max(room.left + parseFloat(css.paddingLeft) - box.left, box.right - (room.right - parseFloat(css.paddingRight)));
    }));
    over.forEach((px, i) => expect(px, `${where}: chart ${i + 1} reaches ${px} px into the padding`).toBeLessThanOrEqual(0.5));
  };
  const sideways = () => page.evaluate(() => Math.max(...[document.documentElement, document.querySelector('.stats')].map((el) => el.scrollWidth - el.clientWidth)));

  await section(page, 'Overview').click();
  await inPadding('Overview', 2);
  await section(page, 'Strategy').click();
  await inPadding('Strategy', 1);
  await page.getByRole('button', { name: 'New strategy' }).click();
  const grid = page.getByRole('grid');
  const [chart, body] = [await grid.boundingBox(), await page.locator('#sec-strategy-b').boundingBox()];
  expect(chart.x).toBeGreaterThanOrEqual(body.x);
  expect(chart.x + chart.width).toBeLessThanOrEqual(body.x + body.width);
  expect(await sideways()).toBe(0);
  await section(page, 'Simulator').click();
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await expect(page.locator('.sim-res figure.chart')).toBeVisible();
  await inPadding('Simulator results', 1);
  expect(await sideways()).toBe(0);
});

test('a failed load says so, and Try again loads it (#15)', async ({ page }) => {
  await start(page, { rounds: sampleRounds(2), roundsFailures: 1 });
  await section(page, 'History').click();
  await expect(page.getByRole('alert')).toHaveText("Couldn't load your stats.");
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.locator('.rnd')).toHaveCount(2);
});

test('charts read by pointing or tapping and from the keyboard, and have a table view (#15)', async ({ page, hasTouch }) => {
  await start(page, { rounds: sampleRounds(8) });
  await section(page, 'Overview').click();
  const line = page.getByRole('slider', { name: 'Net by day' });
  const tip = page.locator('.ln-plot .viz-tip');
  await expect(tip).toHaveCount(0);
  await line[hasTouch ? 'tap' : 'hover']({ position: { x: 1, y: 40 } });
  await expect(tip).toContainText('Start');
  await line.focus();
  await page.keyboard.press('End');
  await expect(tip).not.toContainText('Start');
  await page.keyboard.press('Home');
  await expect(tip).toHaveText('$0 Start');
  await page.keyboard.press('Escape');
  await expect(tip).toHaveCount(0);

  const bar = page.locator('.bars li').first();
  await expect(bar.locator('.viz-tip')).toBeHidden();
  await bar[hasTouch ? 'tap' : 'hover']();
  await expect(bar.locator('.viz-tip')).toHaveText(/^\d+ of \d+ hands$/);

  const table = page.getByRole('region', { name: 'Net by day, as a table' });
  await expect(table).toBeHidden();
  await page.locator('.viz-table summary').first().click();
  await expect(table).toBeVisible();
  await expect(table.getByRole('row').nth(1)).toContainText('Start');
});

test('the strategy picker on /stats saves the setting (#15)', async ({ page }) => {
  const api = await start(page);
  await section(page, 'Strategy').click();
  const deviations = page.getByRole('radio', { name: 'Basic + deviations', exact: true }); // the betting choice is named after it (#252)
  await deviations.click();
  await expect(deviations).toBeChecked();
  expect(api.saves).toEqual([]); // a draft until the bar saves it (#256)
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect.poll(() => api.saves.at(-1)?.strategyId).toBe('basic-dev');
});

test('a deep link opens its section after a reload, and a visitor is asked to log in (#15)', async ({ page }) => {
  await stubApi(page, { rounds: sampleRounds(3), settings: { ...VEGAS, playTimeout: 250 } });
  await login(page);
  await page.goto('/stats#history');
  await expect(section(page, 'History')).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('.rnd')).toHaveCount(3);
  await expect(page).toHaveURL(/\/stats#history$/); // the restored session stays on the page

  await page.evaluate(() => sessionStorage.clear());
  await page.reload();
  await expect(page.getByText('Please log in to see your stats.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Log in' })).toBeVisible();
});

// The Simulator section (#3): the run happens in the real worker.
const figures = (run) => Promise.all([run.locator('.sim-tiles').innerText(), run.locator('.figs').innerText()]);

test('a simulated run is saved, opened, run again with the same figures, renamed, pinned and deleted, and no money moves (#3)', async ({ page }) => {
  const api = await start(page);
  await section(page, 'Simulator').click();
  await expect(page.getByText('No saved runs yet')).toBeVisible();
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await expect(page.locator('.sim-res .figs')).toBeVisible();
  const first = await figures(page.locator('.sim-res'));
  await page.getByRole('button', { name: 'Save run' }).click();
  await expect(page.getByRole('button', { name: 'Saved', exact: true })).toBeVisible();
  const name = 'Basic strategy · Vegas · 10 hours';
  expect(api.runPuts).toHaveLength(1);
  expect(api.runPuts[0].body).toMatchObject({ name, pinned: false, params: { rounds: 800 }, summary: { v: 1, dealt: 800 } });

  await page.reload(); // only the server has it now
  await section(page, 'Simulator').click();
  await page.getByRole('button', { name: `Open ${name}` }).click();
  const runs = page.locator('.sim-res');
  await expect(runs).toHaveCount(1);
  expect(await figures(runs)).toEqual(first);
  await page.getByRole('button', { name: 'Run again' }).click();
  await expect(runs).toHaveCount(2);
  expect(await figures(runs.first())).toEqual(first);
  await page.getByRole('button', { name: `Close ${name}` }).click();

  await page.getByRole('button', { name: `Rename ${name}` }).click();
  await page.getByLabel('New name').fill('Long session');
  await page.getByRole('button', { name: 'Save name' }).click();
  await page.getByRole('button', { name: 'Pin Long session' }).click();
  await expect(page.locator('.runs > li')).toContainText('Pinned');
  await page.getByRole('button', { name: 'Delete Long session' }).click();
  await page.getByRole('dialog', { name: 'Delete run?' }).getByRole('button', { name: 'Delete run' }).click();
  await expect(page.getByText('No saved runs yet')).toBeVisible();
  expect(api.runDeletes).toEqual([api.runPuts[0].id]);

  expect([api.bets, api.settles]).toEqual([[], []]);
  await page.getByRole('button', { name: 'Table', exact: true }).click();
  await expect(page.locator('#bal')).toHaveText('$1,000');
});

test('a run that goes broke says what its expected value covers, at 320 px too, and still says it when opened from the server (#238)', async ({ page }) => {
  const api = await start(page);
  await section(page, 'Simulator').click();
  await page.getByRole('textbox', { name: 'Bankroll' }).fill('50');
  await page.getByRole('textbox', { name: 'Seed' }).fill('7');
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  const results = page.locator('.sim-res');
  const note = results.getByText(/^This run went broke at round \d+\. Its expected value and SD cover the whole run; its other figures stop there\.$/);
  await expect(note).toBeVisible();
  const [, round] = /round (\d+)\./.exec(await note.textContent());
  await expect(page.getByRole('row', { name: /^Rounds/ }).getByRole('cell')).toHaveText(round); // the session stops where the note says
  await expect(page.getByRole('row', { name: /^Went broke/ }).getByRole('cell')).toHaveText(`Round ${round}`);
  await expect(results.getByText('Too short to tell strategies apart')).toBeVisible(); // 800 rounds, however early it broke

  await page.setViewportSize({ width: 320, height: 568 });
  await expect(note).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  const [inner, outer] = await Promise.all([note.boundingBox(), results.boundingBox()]);
  expect(inner.x + inner.width).toBeLessThanOrEqual(outer.x + outer.width + 0.5);
  await expectNoSeriousA11y(page, 'a broke simulator run');

  await page.getByRole('button', { name: 'Save run' }).click();
  await expect(page.getByRole('button', { name: 'Saved', exact: true })).toBeVisible();
  expect(api.runPuts[0].body.summary).toMatchObject({ evRounds: 800, rounds: Number(round), brokeAt: Number(round) });
  await page.reload(); // only the server has it now
  await section(page, 'Simulator').click();
  await page.getByRole('button', { name: /^Open / }).click();
  await expect(note).toBeVisible();
});

// Click Run and time it in the page until the results are up. `steps`: how many different progress values were on show.
const timeRun = (page) => page.evaluate(() => new Promise((resolve) => {
  const seen = new Set();
  const watch = new MutationObserver(() => {
    const bar = document.querySelector('#sim-progress');
    if (bar) seen.add(bar.value);
    else if (seen.size && document.querySelector('.sim-res')) { watch.disconnect(); resolve({ ms: Math.round(performance.now() - from), steps: seen.size }); }
  });
  watch.observe(document.body, { subtree: true, childList: true, attributes: true });
  const from = performance.now();
  document.querySelector('.sim-form button[type=submit]').click();
}));

test('800 rounds run under 1 s and 100,000 under 20 s in the worker, with progress and Cancel (#3)', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium', 'timed once, on one engine');
  await start(page);
  await section(page, 'Simulator').click();
  const rounds = page.getByRole('row', { name: /^Rounds/ }).getByRole('cell');
  const short = await timeRun(page);
  console.log(`SIM TIMING 800 rounds, basic strategy: ${short.ms} ms`);
  await expect(rounds).toHaveText(['800']);
  expect(short.ms).toBeLessThan(1000);

  await page.getByLabel('Strategy', { exact: true }).selectOption('basic-dev'); // compared with basic: two passes
  await page.getByLabel('Length').selectOption('100000');
  await page.getByRole('textbox', { name: 'Bankroll' }).fill('1000000000'); // never broke: all the rounds are played
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await expect(page.locator('#sim-progress')).toBeVisible();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.locator('#sim-progress')).toHaveCount(0);
  await expect(page.locator('.sim-res')).toHaveCount(0);

  const long = await timeRun(page);
  console.log(`SIM TIMING 100000 rounds, basic + deviations with the comparison: ${long.ms} ms, ${long.steps} progress values shown`);
  await expect(rounds).toHaveText(['100,000', '100,000']);
  expect(long.ms).toBeLessThan(20_000);
  expect(long.steps).toBeGreaterThan(5);
});

test('opening Simulator below a long open Strategy leaves its header on screen, under the page head (Q3, #238)', async ({ page }) => {
  await start(page);
  await section(page, 'Strategy').click();
  await expect(page.getByRole('radiogroup', { name: 'Strategy help' })).toBeVisible();
  const simulator = page.locator('#sec-simulator-h');
  await simulator.click();
  await expect(simulator).toHaveAttribute('aria-expanded', 'true');
  const barEnd = await page.locator('.s-head').evaluate((el) => el.getBoundingClientRect().bottom);
  await expect.poll(async () => (await simulator.boundingBox()).y).toBeGreaterThanOrEqual(barEnd);
});

// #256 D6: the API filters by the preset's name as stored (RoundService: r.Preset == preset), the fake API the same.
test('the Rules filter lists Custom and shows only those rounds (#256 D6)', async ({ page }) => {
  const rounds = sampleRounds(8).map((r, i) => (i % 3 === 0 ? { ...r, preset: 'Custom' } : r)); // three of the eight
  const api = await start(page, { rounds });
  await page.getByLabel('Rules').selectOption('Custom');
  await section(page, 'History').click();
  await expect(page.locator('.rnd')).toHaveCount(3);
  await section(page, 'Overview').click();
  await expect(tile(page, 'Rounds')).toHaveText('3');
  expect(api.history.map((r) => r.preset)).toEqual(api.history.map(() => 'Custom'));
  await page.getByLabel('Rules').selectOption('');
  await expect(tile(page, 'Rounds')).toHaveText('8');
});

// The words of `locator`, all on screen and inside the box that holds them, with nothing scrolling sideways.
async function expectWhole(locator) {
  await locator.scrollIntoViewIfNeeded();
  await expect(locator).toBeInViewport({ ratio: 1 });
  expect(await locator.evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    const host = el.closest('.tile, figure, .why-pop, .sec-b').getBoundingClientRect();
    const scroller = el.closest('.settings-screen');
    return {
      cut: [...range.getClientRects()].filter((r) => r.width && (r.left < Math.max(0, host.left) - 1 || r.right > Math.min(innerWidth, host.right) + 1)).length,
      sideways: document.documentElement.scrollWidth > innerWidth || (!!scroller && scroller.scrollWidth > scroller.clientWidth),
    };
  })).toEqual({ cut: 0, sideways: false });
}

// #256 D7: the approved words, on the two smallest phones.
for (const viewport of [{ width: 320, height: 568 }, { width: 375, height: 667 }]) {
  test.describe(`the new Analytics words at ${viewport.width}x${viewport.height} (#256 D7)`, () => {
    test.use({ viewport });

    test("the accuracy head, the $0 mistake cost and the simulator line's note are word for word and whole", async ({ page }) => {
      await start(page, { rounds: sampleRounds(8).map((r) => ({ ...r, mistakeCost: r.misses ? 0 : null })) });

      await section(page, 'Overview').click();
      const nothing = page.getByText("On the cards seen, your moves were worth about as much as the strategy's, or more.", { exact: true });
      await expectWhole(nothing);
      await expect(tile(page, 'What mistakes cost')).toContainText('$0');

      await section(page, 'Strategy').click();
      const head = page.locator('figure', { has: page.getByRole('slider', { name: 'Accuracy by day' }) }).locator('figcaption');
      await expect(head.locator('span')).toHaveText('Accuracy by day · last day');
      await expect(head.locator('b')).toHaveText(/^\d+%$/);
      await expectWhole(head);
      const [words, figure] = [await head.locator('span').boundingBox(), await head.locator('b').boundingBox()];
      expect(words.x + words.width <= figure.x || words.y + words.height <= figure.y, 'the figure lies on the words').toBe(true);

      await section(page, 'Simulator').click();
      await page.getByRole('button', { name: 'Run', exact: true }).click();
      const skips = page.getByText('The line skips some rounds, so a short dip may not show. Largest drawdown counts every round.', { exact: true });
      await expect(skips).toBeVisible({ timeout: 45_000 });
      await expectWhole(skips);
    });
  });
}
