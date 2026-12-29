import { test, expect, stubApi, seedRandom, login, placeBet, VEGAS } from './fixtures';

// Sound & haptics (#86). Sound is "coming soon" (#252): off for everyone, a saved true included, so nothing may be made, fetched or played; the engine
// itself is covered by the unit tests of utils/sound.js. Vibration still works. Chromium makes no sound under test, so Web Audio and navigator.vibrate
// are replaced by recorders (installed before the app loads); any request for a file in public/sounds is recorded.
const watchSounds = (page) => {
  const seen = [];
  page.on('request', (r) => { const { pathname } = new URL(r.url()); if (pathname.startsWith('/sounds/')) seen.push(pathname); });
  return seen;
};
const section = (page, name) => page.getByRole('button', { name: new RegExp(`^${name}`) });

test('a saved "Sound on" plays and loads nothing, Sound and Volume cannot be changed, and Vibration still buzzes (#86, #252)', async ({ page }) => {
  const errors = [];
  const files = watchSounds(page);
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.addInitScript(() => {
    const log = { contexts: 0, buzzes: [] };
    window.__sound = log;
    window.AudioContext = class { constructor() { log.contexts++; } };
    Object.defineProperty(navigator, 'vibrate', { configurable: true, value: (pattern) => { log.buzzes.push(pattern); return true; } });
  });
  const api = await stubApi(page, { settings: { ...VEGAS, playTimeout: 250, soundOn: true, soundVolume: 70, hapticsOn: true } });
  await seedRandom(page, 183); // the smoke test's deal; standing at once loses
  await login(page);
  await placeBet(page);
  await page.getByRole('button', { name: 'Deal', exact: true }).click();
  await page.getByRole('button', { name: 'Stand', exact: true }).click({ timeout: 15_000 });
  await expect(page.getByRole('button', { name: 'Next hand' })).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('.summary')).toContainText('You lost');
  await expect.poll(() => page.evaluate(() => window.__sound.buzzes.length)).toBe(1); // the round's one buzz
  expect(await page.evaluate(() => window.__sound.contexts)).toBe(0); // no Web Audio at all, so nothing can play

  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await expect(section(page, 'Gameplay')).toContainText('Very fast'); // the loaded table shows: a save before it is refused
  await expect(section(page, 'Sound & haptics')).toContainText('Sound off · vibration on');
  await section(page, 'Sound & haptics').click();
  const sound = page.getByRole('switch', { name: /^Sound/ });
  const volume = page.getByRole('slider', { name: 'Volume' });
  await expect(page.locator('label.sw', { hasText: 'Sound' }).getByText('Coming soon')).toBeVisible();
  await expect(sound).toHaveAttribute('aria-disabled', 'true');
  await expect(sound).toHaveAccessibleDescription('Table sounds are coming soon');
  await expect(sound).not.toBeChecked();
  await expect(volume).toHaveAttribute('aria-disabled', 'true');
  await expect(volume).toHaveAccessibleDescription('Table sounds are coming soon');
  await sound.focus();
  await expect(sound).toBeFocused();
  await page.keyboard.press('Space');
  await page.locator('label.sw', { hasText: 'Sound' }).click({ force: true }); // aria-disabled counts as disabled to Playwright; a player can still tap it
  await expect(sound).not.toBeChecked();
  await volume.focus();
  await expect(volume).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('End');
  const box = await volume.boundingBox();
  await page.mouse.click(box.x + box.width - 2, box.y + box.height / 2);
  await expect(volume).toHaveValue('70');
  await expect(page.getByRole('region', { name: 'Unsaved changes', exact: true })).toHaveCount(0);

  await page.locator('label.sw', { hasText: 'Vibration' }).click();
  await expect(section(page, 'Sound & haptics')).toContainText('Sound off · vibration off');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect.poll(() => api.saves.length).toBe(1);
  expect(api.saves[0]).toMatchObject({ v: 5, soundOn: false, soundVolume: 70, hapticsOn: false }); // the saved true is not written back
  expect(files).toEqual([]);
  expect(errors).toEqual([]);
});

test('with Sound and Vibration off (the default) a hand makes no audio, no sound file request and no buzz (#86)', async ({ page }) => {
  const files = watchSounds(page);
  await page.addInitScript(() => {
    const log = { contexts: 0, buzzes: 0 };
    window.__sound = log;
    window.AudioContext = class { constructor() { log.contexts++; } };
    Object.defineProperty(navigator, 'vibrate', { configurable: true, value: () => { log.buzzes++; return true; } });
  });
  await stubApi(page);
  await seedRandom(page, 183);
  await login(page);
  await placeBet(page);
  await page.getByRole('button', { name: 'Deal', exact: true }).click();
  await page.getByRole('button', { name: 'Hit', exact: true }).click({ timeout: 15_000 });
  await page.getByRole('button', { name: 'Stand', exact: true }).click({ timeout: 15_000 });
  await expect(page.getByRole('button', { name: 'Next hand' })).toBeVisible({ timeout: 30_000 });
  expect(await page.evaluate(() => window.__sound)).toEqual({ contexts: 0, buzzes: 0 });
  expect(files).toEqual([]);
});
