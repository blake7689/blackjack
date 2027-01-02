import { existsSync } from 'node:fs';
import { chromium } from '@playwright/test';
import { test, expect, stubApi, seedRandom, login, placeBet } from './fixtures';

// #260: a page the browser brings back from its back/forward cache still holds the player it had. If the tab has signed in again since, or a later
// page of it has changed the kept payouts, it reloads (utils/restoredPage.js). Chromium only, with the cache turned back on: Playwright starts the browser with it off.
// CI installs only the headless shell, which never restores (BackForwardCacheDisabledForDelegate): restoredPage.test.js covers the logic there.
test.skip(!existsSync(chromium.executablePath()), 'needs the full Chromium build (npx playwright install chromium); the headless shell has no back/forward cache');
test.use({ channel: 'chromium', launchOptions: { ignoreDefaultArgs: ['--disable-back-forward-cache'] } });

const btn = (page, name) => page.getByRole('button', { name, exact: true });

// Sits at the table and marks this document, so a reload shows; `restores` counts the times any document of the tab came back from the cache.
async function sitAtTable(page) {
  const api = await stubApi(page);
  await seedRandom(page, 183); // 14 against a 6: the hand waits for the player
  await page.addInitScript(() => addEventListener('pageshow', (e) => {
    if (e.persisted) sessionStorage.setItem('e2e.restores', String(Number(sessionStorage.getItem('e2e.restores') ?? 0) + 1));
  }));
  const dialogs = [];
  page.on('dialog', (d) => { dialogs.push(d.type()); d.accept(); });
  await login(page);
  await page.evaluate(() => { window.firstDocument = true; });
  return { api, dialogs, depth: await page.evaluate(() => history.length) };
}
// A value, never a throw: expect.poll does not retry a callback that throws (a reload destroys the context mid-read).
const read = (page) => page.evaluate(() => ({ restores: Number(sessionStorage.getItem('e2e.restores')), first: !!window.firstDocument })).catch(() => null);

test('Back to a page left with another sign-in since reloads it, past its own "Leave site?" warning (#260)', async ({ page }) => {
  const { api, dialogs, depth } = await sitAtTable(page);
  await placeBet(page);
  await btn(page, 'Deal').click();
  await expect(btn(page, 'Hit')).toBeEnabled(); // a hand in play: this page warns about being closed

  // a full navigation: the first document goes into the cache; in the second the player logs out and in again
  await page.goto('/settings');
  expect(dialogs).toEqual(['beforeunload']); // leaving the hand asked once
  await btn(page, 'Menu').click();
  await page.getByRole('navigation', { name: 'Menu' }).getByRole('button', { name: 'Log out' }).click();
  await page.getByRole('dialog', { name: 'Log out?' }).getByRole('button', { name: 'Log out' }).click();
  await page.getByRole('link', { name: 'Log in' }).click();
  await page.getByPlaceholder('Username or Email').fill('tester');
  await page.getByPlaceholder('Password').fill('not-a-real-password');
  await page.getByRole('button', { name: 'Log in', exact: true }).click();
  await expect(page).toHaveURL(/\/game$/);
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem('bj.token'))).toBe('e2e-token-2');

  const before = api.requests.length;
  await page.evaluate((d) => history.go(d - history.length), depth); // back to the first document
  await expect.poll(() => read(page)).toEqual({ restores: 1, first: false }); // restored from the cache, then loaded anew
  await expect(btn(page, '$10 chip')).toBeVisible(); // the reloaded page is a clean betting table
  await expect(btn(page, 'Hit')).toHaveCount(0);
  expect(dialogs).toEqual(['beforeunload']); // the reload asked nothing
  expect(api.requests.slice(before).filter((r) => !r.endpoint.startsWith('GET '))).toEqual([]);
});

test('Back to a page older than a payout a later page of the tab kept reloads it, and the payout is sent (#260)', async ({ page }) => {
  const { api, dialogs, depth } = await sitAtTable(page);
  const owed = () => page.evaluate(() => sessionStorage.getItem('bj.owed')).catch(() => '');

  // a later page of the tab, same sign-in, plays a hand whose settle gets no answer: the round is kept in the tab's storage
  await page.goto('/settings');
  let lost = true;
  await page.route('**/ledger/settle', (route) => (lost ? undefined : route.fallback()));
  await btn(page, 'Table').click();
  await placeBet(page);
  await btn(page, 'Deal').click();
  await page.getByRole('button', { name: /^Surrender/ }).click(); // pays half back whatever the cards
  await expect.poll(owed).toContain('"settle"');
  const kept = Object.values(JSON.parse(await owed()))[0].find((job) => job.kind === 'settle');
  expect(kept.amount).toBe(5);

  lost = false;
  await page.evaluate((d) => history.go(d - history.length), depth); // back to the first document, which knows nothing of that round
  await expect.poll(() => read(page)).toEqual({ restores: 1, first: false }); // restored from the cache, then loaded anew
  await expect.poll(() => api.settles.map((s) => [s.requestId, s.payout])).toEqual([[kept.requestId, kept.amount]]);
  await expect.poll(owed).toBeNull();
  expect(dialogs).toEqual(['beforeunload']); // leaving the later page asked once; the reload asked nothing
});

test('Back to a page left with the same sign-in keeps it as it was (#260)', async ({ page }) => {
  const { api } = await sitAtTable(page);
  await page.goto('/settings');
  await expect(page.getByRole('button', { name: /^Gameplay/ })).toBeVisible();

  await page.goBack({ waitUntil: 'commit' }); // a restore from the cache has no load event
  await expect.poll(() => read(page)).toEqual({ restores: 1, first: true });
  await placeBet(page);
  await btn(page, 'Deal').click();
  await expect(btn(page, 'Hit')).toBeEnabled(); // it still plays, and its requests go out
  await expect.poll(() => api.bets.length).toBe(1);
  expect(await read(page)).toEqual({ restores: 1, first: true });
});
