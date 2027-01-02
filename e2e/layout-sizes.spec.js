import { test, expect, stubApi, seedRandom, login, placeBet, sampleRounds, VEGAS } from './fixtures';

// Layout at nine sizes (#168), the plain round also at six more (EXTRA, #238). At each size: a round (bet, offers + insurance, your move, results, next hand), a split round, the six Settings
// sections and the three Analytics sections (#15), and the strategy editor with its pickers (#3). The rounds run twice: Strategy help off (the tip line is 0 px) and Coach (#3: it keeps one height at every step), the latter also at 1024x600.
// After every step the page is audited, and a violation fails the test with every offender listed:
//   - no sideways scroll; - nothing outside the viewport, cut by an overflow ancestor, or with its text cut in its own box;
//   - no overlap between table pieces (or between controls on Settings); - top bar and dock heights per DESIGN section 4; - tap targets >= 44 px high.
//   - the balance change badge (step 4 of the round audits with it on show; every other step waits for it to fade), and an overlap is judged on what a scroller shows of a piece (the rack's off-screen chips).
// Chromium project only (the sizes are set here, not by Playwright projects). Reduced motion keeps every step still when it is measured.
// Seeds: picked for the order of shoe builds before the deal (CLAUDE.md "E2E seeds"; how to re-pick is the comment at the bottom).
const SEEDS = { insurance: 18128, pair: 1522024, play: 1149 }; // 9 vs ace (insurance offered) / 8,8 vs 6 / 10,9 vs 6
const SIZES = [[320, 568], [375, 667], [414, 760], [568, 320], [844, 390], [412, 915], [768, 1024], [1024, 768], [1920, 1080]];
const SECTIONS = { rules: /^Table rules/, play: /^Gameplay/, chips: /^Chips/, look: /^Appearance/, sound: /^Sound/, account: /^Account/ };
// 1024x600 (a short desktop window) is inside the 521-620 px band where the felt print gives up its room to the tip line.
const HELPED = [...SIZES, [1024, 600]];
// Sizes only the plain round runs at (#238): a tablet-ish portrait (the two-line insurance verdict), two landscape sizes between the phone and the desktop dock, and
// two large phones held sideways (900 px or wider, yet a phone's height).
const EXTRA = [[600, 800], [640, 360], [740, 360], [899, 700], [915, 412], [956, 440]];
const RUNS = [['off', SIZES], ['coach', HELPED]];
// Show odds (#15): the figures under the keys, or in the tip line where the keys have no room. The split rounds and the three spots run with
// them, help off and Coach; the three spots also with Check, for its miss line.
const ODDS_RUNS = [['off', SIZES, true], ['coach', HELPED, true]];
const title = (help, odds) => `${help === 'off' ? '' : `, ${help === 'coach' ? 'Coach' : 'Check'}`}${odds ? ', odds' : ''}`;
// The longest words, put into the line as it stands (strategy.spec.js has the words' own list). Coach's are its longest during a hand, both
// offers' answers (a turn names only the move: no spot or hand number, #252), with the label after the "i". Post Round Tips ("check") writes after a round only.
const LONGEST = {
  check: 'A win! Even so, from count +10, stand on soft 19 against an ace if no surrender.',
  coach: 'No even money · No surrender',
};
const LABEL = 'Nearly even odds'; // surrender is in the words, so it can't also be one you can't make
// Known, accepted findings. Each is matched by its kind, its sizes and the text of the offender; keep this list minimal, one line of reason each.
// A waiver that matches nothing in a run is not an error (the finding may be fixed); delete it then.
const WAIVERS = [
  { name: 'rack-edge-chip', kind: 'clipped', match: /\.rack/, reason: 'the chip rack scrolls sideways and fades its edge chip with a mask, so one chip is cut by design' },
  { name: 'rack-scroller-box', kind: 'text', match: /rack-wrap/, reason: 'the same masked rack scroller: its content is a few px wider or taller than its box because it scrolls' },
  { name: 'neighbour-pill-scrolled-568x320', kind: 'clipped', sizes: ['568x320'], match: /span\.pill\.num "\d+" .* cut by section\.seats\.scroll/, reason: 'four or more hands scroll the seats row, and the total pill of a neighbouring hand is cut by its masked edge: a hand scrolled partly out by design' },
  // The single-spot split results (step 10) at 568x320: a LOSE tag (y 237.6) ends 2.4 px past the felt over the dock; it is the same at 426a58c, not caused by multi-hand.
  { name: 'split-lose-tag-clipped-568x320', kind: 'clipped', sizes: ['568x320'], match: /span\.tag\.lose "LOSE" \[[\d.]+,237\.6,.* cut by div\.felt/, reason: 'split results at 568x320: the LOSE tag ends 2.4 px below the felt (pre-existing)' },
  { name: 'split-lose-tag-dock-568x320', kind: 'overlap', sizes: ['568x320'], match: /span\.tag\.lose "LOSE" \[[\d.]+,237\.6,.* x footer\.dock/, reason: 'split results at 568x320: the LOSE tag overlaps the dock by 2.4 px (pre-existing)' },
];
const helpOf = new WeakMap(); // page -> the Strategy help its test signed in with
test.describe.configure({ mode: 'parallel' }); // 66 rounds: one worker alone takes about 11 min, past the leg's 14 min limit on CI

// DESIGN section 4: top bar and dock heights per mode, and the two dock rows on a phone (rack / keys).
function expected(w, h) {
  if (h <= 520) return { mode: 'landscape phone', top: 40, dock: 64 };
  if (w >= 900) return h <= 740 ? { mode: 'desktop short', top: 46, dock: 84 } : { mode: 'desktop', top: 52, dock: 92 };
  if (h <= 740) return { mode: 'short phone', top: 44, dock: 126, rows: [52, 46] };
  return { mode: w >= 600 ? 'tablet (phone metrics)' : 'phone', top: 48, dock: 134, rows: [54, 50] };
}

// Runs in the page. kind 'table' (no page scroll: all four edges) or 'settings' (an inner scroller: horizontal only). Returns plain violation lists.
function auditInPage({ kind }) {
  const INT = 'button,a[href],input,select,textarea,summary,[role=button],[role=radio],[role=switch],[role=checkbox],[role=tab],[role=option],[role=menuitem],[role=slider]';
  const PIECES = '.top,.bal,.delta,.count,.msg,.verdict,.pill,.spot,.side-spot,.dock,.rack-wrap,.shoe,.discard,.hand .card,.player-hand .card,.dealer-hand .card,.tag,.tip-line,.tip-text';
  const EXEMPT_CLIP = '.shoe,.discard,.cut-rest'; // meant to sit partly off the felt
  const SKIP = '.flight-layer,.riffle,.shuffle,[class*=shuffle]';
  const vis = (e) => { const r = e.getBoundingClientRect(); const c = getComputedStyle(e); return r.width > 0 && r.height > 0 && c.visibility !== 'hidden' && c.display !== 'none' && +c.opacity > 0.01; };
  const desc = (e) => { const cls = typeof e.className === 'string' ? e.className.trim().split(/\s+/).slice(0, 3).join('.') : ''; const t = (e.getAttribute('aria-label') || e.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 24); return `${e.tagName.toLowerCase()}${e.id ? '#' + e.id : ''}${cls ? '.' + cls : ''}${t ? ` "${t}"` : ''}`; };
  const R = (e) => { const r = e.getBoundingClientRect(); return JSON.stringify([Math.round(r.x * 10) / 10, Math.round(r.y * 10) / 10, Math.round(r.width * 10) / 10, Math.round(r.height * 10) / 10]); };
  const root = document.documentElement;
  const out = { hscroll: root.scrollWidth > innerWidth || document.body.scrollWidth > innerWidth ? `page ${root.scrollWidth}/${document.body.scrollWidth} wide in ${innerWidth}` : '', clipped: [], overlaps: [], taps: [], text: [], strict: [] };
  const modal = document.querySelector('[aria-modal="true"]');
  const behind = (e) => !!modal && !modal.contains(e); // under an open dialog's overlay: not what the player can see or tap
  const all = [...new Set([...document.querySelectorAll(INT + ',' + PIECES + ',.print-hit,.print')])].filter((e) => vis(e) && !e.closest(SKIP) && !e.closest('[hidden]') && !behind(e));
  const tol = 1;
  // clipped: outside the viewport, or cut by an overflow ancestor
  for (const e of all) {
    if (e.matches(EXEMPT_CLIP)) continue;
    const r = e.getBoundingClientRect();
    const fixed = (() => { for (let p = e; p; p = p.parentElement) if (getComputedStyle(p).position === 'fixed') return true; return false; })();
    const inScroller = (() => { for (let p = e.parentElement; p; p = p.parentElement) { const c = getComputedStyle(p); if (/auto|scroll/.test(kind === 'settings' ? c.overflowX : c.overflowX + c.overflowY) && p.scrollWidth > p.clientWidth + 1) return true; } return false; })();
    if (!inScroller) {
      const bad = [];
      if (r.left < -tol) bad.push(`left ${Math.round(r.left)}`);
      if (r.right > innerWidth + tol) bad.push(`right ${Math.round(r.right)} > ${innerWidth}`);
      if (kind === 'table') { if (r.top < -tol) bad.push(`top ${Math.round(r.top)}`); if (r.bottom > innerHeight + tol) bad.push(`bottom ${Math.round(r.bottom)} > ${innerHeight}`); }
      if (bad.length) out.clipped.push(`${desc(e)} ${R(e)} outside viewport: ${bad.join(', ')}`);
    }
    if (fixed) continue;
    for (let p = e.parentElement; p && p !== root; p = p.parentElement) {
      const c = getComputedStyle(p); const cx = c.overflowX !== 'visible', cy = c.overflowY !== 'visible' && kind === 'table';
      if (!cx && !cy) continue;
      const pr = p.getBoundingClientRect();
      const ox = cx ? Math.max(0, Math.min(r.right, pr.right) - Math.max(r.left, pr.left)) / r.width : 1, oy = cy ? Math.max(0, Math.min(r.bottom, pr.bottom) - Math.max(r.top, pr.top)) / r.height : 1;
      const frac = ox * oy;
      if (frac > 0 && frac < 1 - tol / Math.max(r.width, r.height)) { out.clipped.push(`${desc(e)} ${R(e)} cut by ${desc(p).split(' "')[0]} ${R(p)}: ${Math.round(frac * 100)}% visible`); break; }
    }
  }
  // text or content cut inside its own overflow:hidden box
  for (const e of all) { const c = getComputedStyle(e); if ((c.overflowX === 'hidden' || c.overflowY === 'hidden' || c.overflowX === 'clip') && !e.matches('.felt,.dock,.top,.stage-in,.main-area,.settings-screen')) { if (e.scrollWidth > e.clientWidth + 1 || e.scrollHeight > e.clientHeight + 1) out.text.push(`${desc(e)} ${R(e)} content ${e.scrollWidth}x${e.scrollHeight} in box ${e.clientWidth}x${e.clientHeight}`); } }
  // overlaps between things that must not overlap
  const ok = (a, b) => {
    if (a.contains(b) || b.contains(a)) return true;
    if (a.matches('.card') && b.matches('.card')) return true; // a fan
    if (a.matches('.print,.print-hit') || b.matches('.print,.print-hit')) return true; // cards, the message and the verdict lie over the felt print
    if (a.matches('.stack') || b.matches('.stack')) return true;
    if (kind === 'settings') { const fx = (e) => { for (let p = e; p; p = p.parentElement) { const s = getComputedStyle(p).position; if (s === 'fixed' || s === 'sticky') return true; } return false; }; if (fx(a) !== fx(b)) return true; }
    return false;
  };
  const subjects = kind === 'settings' ? all.filter((e) => e.matches(INT)) : all.filter((e) => !e.matches('.print,.print-hit'));
  // What a player can see of a piece: its box cut to the scrollers it sits in (the chip rack's off-screen chips and a scrolled-away hand lie under their neighbours in the box, not on screen).
  // A settings page scrolls as a whole, so it does not cut; a box that scrolls inside it does (#252: the history rounds under the button below the box).
  const visibleBox = (e) => { let { left, top, right, bottom } = e.getBoundingClientRect(); for (let p = e.parentElement; p && p !== root; p = p.parentElement) { const c = getComputedStyle(p); if (!/auto|scroll/.test(c.overflowX + c.overflowY)) continue; const pr = p.getBoundingClientRect(); if (/auto|scroll/.test(c.overflowX)) { left = Math.max(left, pr.left); right = Math.min(right, pr.right); } if (/auto|scroll/.test(c.overflowY) && (kind === 'table' || !p.matches('.settings-screen'))) { top = Math.max(top, pr.top); bottom = Math.min(bottom, pr.bottom); } } return { left, top, right, bottom }; };
  const shown = new Set();
  for (let i = 0; i < subjects.length; i++) for (let j = i + 1; j < subjects.length; j++) {
    const a = subjects[i], b = subjects[j]; if (ok(a, b)) continue;
    const ra = visibleBox(a), rb = visibleBox(b);
    const w = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left), h = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top);
    if (w > 1.5 && h > 1.5) { const k = desc(a) + '|' + desc(b); if (shown.has(k)) continue; shown.add(k); out.overlaps.push(`${desc(a)} ${R(a)} x ${desc(b)} ${R(b)} by ${Math.round(w * 10) / 10}x${Math.round(h * 10) / 10}`); }
  }
  // tap targets: height >= 44 (a checkbox or radio is its label row; the "i" and Coach's "why" count their ::before)
  const tapSet = new Set([...document.querySelectorAll(INT + ',.hint-i')].filter((e) => vis(e) || e.matches('.hint-i')));
  for (const e of tapSet) {
    if (e.closest(SKIP) || e.closest('[hidden]') || behind(e)) continue;
    if (e.matches('input[type=checkbox],input[type=radio]') && e.closest('label') && !vis(e)) continue;
    const t = e.matches('input[type=checkbox],input[type=radio]') ? (e.closest('label') ?? e) : e;
    const r = t.getBoundingClientRect(); let h = r.height;
    if (e.matches('.hint-i,.why')) h = Math.max(h, parseFloat(getComputedStyle(e, '::before').height) || 0);
    if (!(r.width > 0)) continue;
    if (h < 44 - 0.5) out.taps.push(`${desc(e)} ${Math.round(h * 10) / 10} px high (${Math.round(r.width)} wide)`);
  }
  // the overlap rule above tolerates 1.5 px; these two do not: a verdict (two lines for an insurance result) is 8 px clear of the first card (DESIGN section 4 "Middle"), and no total pill touches the shoe's box
  const verdict = document.querySelector('.msg .verdict'), cardTops = [...document.querySelectorAll('.seats .card')].filter(vis).map((e) => e.getBoundingClientRect().top);
  if (kind === 'table' && verdict && cardTops.length) { const gap = Math.min(...cardTops) - Math.max(verdict.getBoundingClientRect().bottom, document.querySelector('.msg').getBoundingClientRect().bottom); if (gap < 8) out.strict.push(`verdict ${Math.round(gap * 10) / 10} px above the first card (at least 8)`); }
  const shoe = document.querySelector('.shoe')?.getBoundingClientRect();
  if (kind === 'table' && shoe) for (const pill of document.querySelectorAll('.dealer-hand .pill')) { const p = pill.getBoundingClientRect(); const w = Math.min(shoe.right, p.right) - Math.max(shoe.left, p.left), h = Math.min(shoe.bottom, p.bottom) - Math.max(shoe.top, p.top); if (w > 0 && h > 0) out.strict.push(`${desc(pill)} overlaps the shoe box by ${Math.round(w * 10) / 10}x${Math.round(h * 10) / 10}`); }
  // the named stops under a slider read apart (#250: "Very fastFast" at 320 px)
  const stops = [...document.querySelectorAll('.stops span')].filter(vis).map((e) => [e.textContent, e.getBoundingClientRect()]);
  stops.slice(1).forEach(([name, b], i) => { const [before, a] = stops[i]; if (b.left - a.right < 4 && b.top < a.bottom) out.strict.push(`"${before}" and "${name}" are ${Math.round((b.left - a.right) * 10) / 10} px apart (at least 4)`); });
  // the result tags of neighbouring hands read apart (#238): a long word may spill past its own hand
  const tags = kind === 'table' ? [...document.querySelectorAll('.seats .seat')].map((e) => [...e.querySelectorAll('.tag')].filter(vis)) : [];
  tags.slice(1).forEach((own, i) => { for (const a of tags[i]) for (const b of own) { const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect(); if (rb.left - ra.right < 4 && rb.top < ra.bottom && ra.top < rb.bottom) out.strict.push(`${desc(a)} and ${desc(b)} are ${Math.round((rb.left - ra.right) * 10) / 10} px apart (at least 4)`); } });
  const q = (s) => { const e = document.querySelector(s); return e && vis(e) ? Math.round(e.getBoundingClientRect().height * 10) / 10 : null; };
  // Show odds (#15): nothing in a dock key leaves it, and no word of the tip line lies on anything else or leaves the screen
  out.spill = 0;
  if (kind === 'table') {
    const over = (a, b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1.5 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1.5;
    for (const key of document.querySelectorAll('.dock .key.odds')) {
      const k = key.getBoundingClientRect();
      for (const part of [...key.children].filter((e) => !e.matches('kbd,.bar') && vis(e))) {
        const p = part.getBoundingClientRect();
        if (p.top < k.top - tol || p.bottom > k.bottom + tol || p.left < k.left - tol || p.right > k.right + tol) out.strict.push(`${desc(part)} ${R(part)} leaves its key ${desc(key)} ${R(key)}`);
      }
    }
    const line = document.querySelector('.tip-line.odds');
    if (line) {
      const box = line.getBoundingClientRect();
      const others = [...document.querySelectorAll('.card,.pill,.tag,.spot,.side-spot,.verdict,.msg,.key,.rc,.top')].filter((e) => vis(e) && !e.closest(SKIP) && !line.contains(e));
      const texts = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
      for (let node = texts.nextNode(); node; node = texts.nextNode()) {
        const parent = node.parentElement;
        if (!node.textContent.trim() || !vis(parent) || parent.closest('.why-pop,.sr-only')) continue;
        const range = document.createRange(); range.selectNodeContents(node);
        for (const r of range.getClientRects()) {
          out.spill = Math.max(out.spill, box.top - r.top, r.bottom - box.bottom);
          if (r.left < -tol || r.right > innerWidth + tol || r.top < -tol || r.bottom > innerHeight + tol) out.strict.push(`tip words "${node.textContent}" outside the screen`);
          for (const e of others) if (over(r, e.getBoundingClientRect())) out.strict.push(`tip words "${node.textContent}" [${Math.round(r.top)}..${Math.round(r.bottom)}] lie on ${desc(e)} ${R(e)}`);
        }
      }
    }
  }
  const bust = document.querySelector('.tip-line .tip-bust'), tipBox = document.querySelector('.tip-line .tip-tip');
  if (kind === 'table' && bust && tipBox && vis(bust) && getComputedStyle(bust).position === 'absolute') {
    const b = bust.getBoundingClientRect();
    for (const part of [tipBox, ...tipBox.children].filter((e) => vis(e) && !e.matches('.sr-only'))) {
      const p = part.getBoundingClientRect();
      if (Math.min(p.right, b.right) - Math.max(p.left, b.left) > 1.5 && Math.min(p.bottom, b.bottom) - Math.max(p.top, b.top) > 1.5) out.strict.push(`${desc(part)} ${R(part)} runs under the bust chance ${R(bust)}`);
    }
  }
  out.heights = { top: q('.top'), dock: q('.dock'), tip: document.querySelector('.tip-line')?.getBoundingClientRect().height, rows: [...document.querySelectorAll('.dock-row')].filter(vis).map((e) => Math.round(e.getBoundingClientRect().height * 10) / 10) };
  return out;
}

// Where a key shows its figure (#15, #252) it is part of its name ("Stand 44% to win", "Surrender $5 back"), so a move key is matched with or without one.
const MOVES = /^(Double|Split|Surrender|Triple|Stand|Hit)$/;
const btn = (page, name) => page.getByRole('button', MOVES.test(name) ? { name: new RegExp(`^${name}( ?(about )?\\d+% ?to win| ?\\$[\\d,.]+ ?back)?$`) } : { name, exact: true });
const waived = (kind, size, text) => WAIVERS.some((w) => w.kind === kind && (!w.sizes || w.sizes.includes(size)) && w.match.test(text));

// Settles the page, audits it, and fails the test (softly, so every step is reported) with the offenders listed.
async function audit(page, size, step, kind = 'table', badge = false) {
  await page.evaluate(() => document.fonts.ready);
  await page.mouse.move(2, 2); // no hover state on a key
  if (badge) await expect(page.locator('.bal .delta')).toBeVisible(); // the balance change badge is on show (#238): audited with the rest
  else await expect(page.locator('.bal .delta')).toHaveCount(0, { timeout: 10_000 });
  await expect(page.locator('.flight-layer > *')).toHaveCount(0, { timeout: 10_000 });
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  const a = await page.evaluate(auditInPage, { kind });
  const [w, h] = size.split('x').map(Number);
  const ex = expected(w, h);
  const help = helpOf.get(page) ?? 'off';
  const bad = [];
  if (a.spill > 1) test.info().annotations.push({ type: 'tip words past the line box', description: `${size}, ${step}: ${Math.round(a.spill * 10) / 10} px` });
  if (a.hscroll) bad.push(['hscroll', a.hscroll]);
  for (const [k, list] of [['clipped', a.clipped], ['text', a.text], ['overlap', a.overlaps], ['tap', a.taps], ['strict', a.strict]]) for (const t of list) bad.push([k, t]);
  if (kind === 'table') {
    const tip = help === 'off' ? 0 : h <= 520 ? 24 : 28;
    if (a.heights.tip !== tip) bad.push(['height', `tip line ${a.heights.tip} px (${tip} with help ${help})`]);
    if (a.heights.top !== ex.top) bad.push(['height', `top bar ${a.heights.top} px (DESIGN ${ex.top}, ${ex.mode})`]);
    if (a.heights.dock !== ex.dock) bad.push(['height', `dock ${a.heights.dock} px (DESIGN ${ex.dock}, ${ex.mode})`]);
    if (ex.rows && a.heights.rows.length === 2 && !step.includes('offers') && a.heights.rows.join() !== ex.rows.join()) bad.push(['height', `dock rows ${a.heights.rows.join('/')} px (DESIGN ${ex.rows.join('/')})`]);
  }
  for (const [k, t] of bad) if (waived(k, size, t)) test.info().annotations.push({ type: 'waived', description: `${size}, ${step}, ${k}: ${t}` });
  const offenders = bad.filter(([k, t]) => !waived(k, size, t)).map(([k, t]) => `${k}: ${t}`);
  expect.soft(offenders, `${size}, ${step}: ${offenders.length} layout violation(s)\n  ${offenders.join('\n  ')}\n`).toEqual([]);
}

async function start(page, seed, help, settings = {}, stub = {}) {
  helpOf.set(page, settings.showOdds ? `${help}+odds` : help);
  await stubApi(page, { startCredits: 5000, settings: { ...VEGAS, playTimeout: 250, strategyHelp: help, ...settings }, ...stub });
  await seedRandom(page, typeof seed === 'number' ? seed : SEEDS[seed]);
  await login(page);
}
const hitReady = (page) => expect(btn(page, 'Hit')).toBeEnabled({ timeout: 20_000 });
// Every key the player may press on this turn has its figure (Split's comes last).
const figuresIn = (page, odds) => (odds ? expect(page.locator('.dock .key.odds:not([aria-disabled]) small', { hasNotText: /\S/ })).toHaveCount(0) : null);
const nextReady = (page) => expect(btn(page, 'Next hand')).toBeEnabled({ timeout: 25_000 });

for (const [help, sizes, odds, thin] of [...RUNS, ...ODDS_RUNS, ['off', EXTRA, false, true]]) for (const [w, h] of sizes) {
  const size = `${w}x${h}`;
  test.describe(`layout at ${size}${title(help, odds)} (#168)`, () => {
    test.skip(({ isMobile }) => isMobile, 'the chromium project sets the sizes'); // (the phone project does not match this file; a guard only)
    test.use({ viewport: { width: w, height: h }, reducedMotion: 'reduce', hasTouch: w < 900 });

    if (!odds) test('round: bet, offers, insurance, play, results, next hand', async ({ page }) => {
      await start(page, 'insurance', help);
      await audit(page, size, '1 betting (empty)');
      await placeBet(page, 50);
      await audit(page, size, '2 betting (chip in the circle)');
      await btn(page, 'Deal').click();
      const offers = page.getByRole('group', { name: 'Offers' });
      await expect(offers.getByRole('button', { name: /^Insurance/ })).toBeEnabled({ timeout: 20_000 });
      await audit(page, size, '3 offers');
      await offers.getByRole('button', { name: /^Insurance/ }).click();
      await hitReady(page);
      await audit(page, size, '4 your move (insurance taken, balance badge on show)', 'table', true);
      if (help === 'coach') { // the why bubble, over the felt, stays on the screen
        await btn(page, 'Why this move').click(); // the "i"
        const box = await page.getByRole('note').boundingBox();
        expect(box.x >= 0 && box.y >= 0 && box.x + box.width <= w && box.y + box.height <= h, JSON.stringify(box)).toBe(true);
        await page.keyboard.press('Escape');
      }
      await btn(page, 'Stand').click();
      await nextReady(page);
      await audit(page, size, '5 results');
      await btn(page, 'Next hand').click();
      await expect(page.getByText('Place your bets', { exact: true })).toBeVisible();
      await audit(page, size, '6 next hand (betting)');
    });

    // Early surrender with insurance (#238): the only offers with three figures, one of them under No thanks as "Play on".
    if (odds) test('offers: insurance and early surrender', async ({ page }) => {
      await start(page, 'insurance', help, { showOdds: true, surrender: 'early' });
      await placeBet(page);
      await btn(page, 'Deal').click();
      const offers = page.getByRole('group', { name: 'Offers' });
      await expect(offers.getByRole('button', { name: /^No thanks/ }).locator('small')).toHaveText(/^Play on \d+% to win$/, { timeout: 20_000 });
      await expect(offers.getByRole('button', { name: /^Surrender/ })).toBeEnabled();
      await audit(page, size, '3 offers, insurance and early surrender');
    });

    if (!thin) test('split round: split, double, results', async ({ page }) => {
      await start(page, 'pair', help, { showOdds: !!odds });
      await placeBet(page, 25);
      await btn(page, 'Deal').click();
      await hitReady(page);
      await expect(btn(page, 'Split')).toBeEnabled();
      await figuresIn(page, odds);
      await audit(page, size, '7 pair, your move');
      await btn(page, 'Split').click();
      await expect(page.locator('.player-hand')).toHaveCount(2);
      await hitReady(page);
      await figuresIn(page, odds);
      await audit(page, size, '8 split (two hands)');
      if (await btn(page, 'Double').isEnabled()) {
        await btn(page, 'Double').click();
        await expect(page.locator('.side-spot').first()).toBeVisible({ timeout: 10_000 });
        await audit(page, size, '9 split, first hand doubled (side stake)');
      }
      for (let i = 0; i < 8; i++) { // Stand until every hand is done
        await expect(btn(page, 'Stand').or(btn(page, 'Next hand'))).toBeEnabled({ timeout: 25_000 });
        if (await btn(page, 'Next hand').count()) break;
        await btn(page, 'Stand').click();
      }
      await nextReady(page);
      await audit(page, size, '10 split results');
    });

    if (help === 'off' && !odds && !thin) test('settings: the six sections in turn', async ({ page }) => {
      await start(page, 'play', help);
      await btn(page, 'Settings').click();
      await expect(page.getByRole('heading', { name: 'Settings', level: 1 })).toBeVisible();
      await audit(page, size, 'S0 settings (all closed)', 'settings');
      for (const [id, name] of Object.entries(SECTIONS)) {
        const head = page.getByRole('button', { name });
        await head.click();
        await expect(head).toHaveAttribute('aria-expanded', 'true');
        await audit(page, size, `S ${id}`, 'settings');
      }
    });
  });
}

// The audit only sees the page's own sideways scroll; Analytics also has its own scroller and the tables' scrollers (#15).
async function noSideways(page, size, step) {
  const wide = await page.evaluate(() => [...document.querySelectorAll('.settings-screen, .viz-scroll, .sec-b, .dlg')]
    .filter((e) => e.clientWidth > 0 && e.scrollWidth > e.clientWidth + 1).map((e) => `${e.className} ${e.scrollWidth} in ${e.clientWidth}`));
  expect.soft(wide, `${size}, ${step}: sideways scroll`).toEqual([]);
  // a headline figure stays inside its tile (.net does not wrap, and the audit does not look at tiles)
  const spilling = await page.evaluate(() => [...document.querySelectorAll('.tile dd')]
    .filter((e) => e.clientWidth > 0 && e.scrollWidth > e.clientWidth + 1).map((e) => `${e.textContent} needs ${e.scrollWidth} px of ${e.clientWidth}`));
  expect.soft(spilling, `${size}, ${step}: figures spilling out of their tile`).toEqual([]);
  // nor does an amount break inside its number (#238); a net may, after a comma
  const broken = await page.evaluate(() => [...document.querySelectorAll('.tile dd')].map((e) => e.firstChild).filter((n) => n?.nodeType === Node.TEXT_NODE && /^\D?[\d,.]+$/.test(n.textContent))
    .filter((n) => { const range = document.createRange(); range.selectNodeContents(n); return new Set([...range.getClientRects()].map((r) => r.top)).size > 1; }).map((n) => n.textContent));
  expect.soft(broken, `${size}, ${step}: amounts broken over two lines`).toEqual([]);
}

// Analytics (#15), with stored rounds that stress it: seven figure amounts, a twelve hand round, 14 rounds (Load more). Every size, rounds tip line off.
for (const [w, h] of SIZES) {
  const size = `${w}x${h}`;
  test.describe(`analytics at ${size} (#15)`, () => {
    test.skip(({ isMobile }) => isMobile, 'the chromium project sets the sizes');
    test.use({ viewport: { width: w, height: h }, reducedMotion: 'reduce', hasTouch: w < 900 });

    test('the three sections, their charts, tables and an open round', async ({ page, hasTouch }) => {
      await start(page, 'play', 'off', {}, { rounds: sampleRounds(14) });
      await btn(page, 'Menu').click();
      await page.getByRole('navigation', { name: 'Menu' }).getByRole('button', { name: 'Analytics' }).click();
      await expect(page.getByRole('heading', { name: 'Analytics', level: 1 })).toBeVisible();
      const step = async (name) => { await audit(page, size, name, 'settings'); await noSideways(page, size, name); };
      const openSection = async (name) => {
        const head = page.getByRole('button', { name: new RegExp(`^${name}`) });
        await head.click();
        await expect(head).toHaveAttribute('aria-expanded', 'true');
      };
      const tables = async () => { for (const summary of await page.locator('.viz-table summary').all()) await summary.click(); };
      // Read the chart at both ends: the tooltip stays on the screen.
      const tooltips = async (title) => {
        const plot = page.getByRole('slider', { name: title });
        await plot.scrollIntoViewIfNeeded();
        const { width, height } = await plot.boundingBox();
        for (const x of [1, width - 1]) {
          await plot[hasTouch ? 'tap' : 'hover']({ position: { x, y: height / 2 } });
          const tip = page.locator('.ln-plot .viz-tip');
          await expect(tip).toBeVisible();
          const box = await tip.boundingBox();
          expect.soft(box.x >= 0 && box.x + box.width <= w, `${size}, ${title} tooltip at ${x}: ${JSON.stringify(box)}`).toBe(true);
        }
      };

      await step('A0 closed, filters');
      await openSection('Overview');
      await expect(page.locator('.tiles')).toHaveCount(2); // the four first figures, then the further ones (#252)
      for (const list of await page.locator('.tiles').all()) await expect(list).toBeVisible();
      await step('A1 overview');
      await tooltips('Net by day');
      const bar = page.locator('.bars li').last();
      await bar[hasTouch ? 'tap' : 'hover']();
      const barTip = await bar.locator('.viz-tip').boundingBox();
      expect.soft(barTip.x >= 0 && barTip.x + barTip.width <= w, `${size}, bar tooltip: ${JSON.stringify(barTip)}`).toBe(true);
      await tables();
      await step('A2 overview, tables open');

      await openSection('History');
      await expect(page.locator('.rnd')).toHaveCount(10);
      await step('A3 history');
      await page.locator('.rnd-h').nth(1).click(); // three spots, twelve hands
      await expect(page.locator('.rnd-hand')).toHaveCount(12);
      await step('A4 history, a round open');
      await page.getByRole('button', { name: 'Load more' }).click();
      await expect(page.locator('.rnd')).toHaveCount(14);
      await step('A5 history, all loaded');

      await openSection('Strategy');
      await expect(page.locator('.misses li').first()).toBeVisible();
      await step('A6 strategy');
      await tooltips('Accuracy by day');
      await tables();
      await step('A7 strategy, table open');
    });
  });
}

// A balance near 100,000,000 (#252): in pounds, at the sizes where it used to run into the count and cut off Rebet, with a large win or loss beside it.
// Auto deal is on and paused, so the betting dock has its sixth key, Resume.
const RICH = 99_999_999.5;
function moneyFits() {
  const bad = [];
  const shown = (e) => { const r = e.getBoundingClientRect(); return r.width > 1 && r.height > 1 && getComputedStyle(e).visibility !== 'hidden'; };
  // the boxes of an element's words, not of the element: a figure that spills out of its cell is measured where it is drawn
  const words = (e) => { const range = document.createRange(); range.selectNodeContents(e); return [...range.getClientRects()].filter((r) => r.width > 0); };
  const over = (a, b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5;
  const inside = (r, box) => r.left >= box.left - 1 && r.right <= box.right + 1 && r.top >= box.top - 1 && r.bottom <= box.bottom + 1;
  const screen = { left: 0, top: 0, right: innerWidth, bottom: innerHeight };

  // the top bar: menu, wordmark, balance (its figure, and the label or badge beside it), count, Settings
  const bar = ['.menu-btn', '.top-wm', '#bal', '.bal-lbl', '.count', '.top-r .icon-btn'].flatMap((s) => [...document.querySelectorAll(s)].filter(shown)
    .filter((e) => !(e.matches('.bal-lbl') && +getComputedStyle(e).opacity === 0))
    .map((e) => ({ s, rects: s === '#bal' || s === '.bal-lbl' ? words(e) : [e.getBoundingClientRect()] })));
  for (let i = 0; i < bar.length; i++) {
    if (!bar[i].rects.every((r) => inside(r, screen))) bad.push(`${bar[i].s} leaves the screen`);
    for (let j = i + 1; j < bar.length; j++) {
      if (bar[i].s === '#bal' && bar[j].s === '.bal-lbl') continue; // stacked on a phone, where the two fonts' boxes touch: the audit above covers the .bal box
      if (bar[i].rects.some((a) => bar[j].rects.some((b) => over(a, b)))) bad.push(`${bar[i].s} lies on ${bar[j].s}`);
    }
  }

  // the dock: every key's words inside the key, the keys apart, and the result's figures clear of the keys
  const keys = [...document.querySelectorAll('.dock .key')].filter(shown);
  for (const key of keys) {
    const box = key.getBoundingClientRect(), name = key.textContent.trim();
    if (!inside(box, screen)) bad.push(`key ${name} leaves the screen`);
    if (key.scrollWidth > key.clientWidth + 1) bad.push(`key ${name} holds ${key.scrollWidth} px in ${key.clientWidth}`);
    const texts = document.createTreeWalker(key, NodeFilter.SHOW_TEXT);
    for (let node = texts.nextNode(); node; node = texts.nextNode()) {
      const parent = node.parentElement;
      if (!node.textContent.trim() || !shown(parent) || parent.closest('kbd, .sr-only')) continue;
      const range = document.createRange(); range.selectNodeContents(node);
      if (![...range.getClientRects()].every((r) => inside(r, box))) bad.push(`"${node.textContent}" is cut by its key`);
    }
  }
  const figures = [...document.querySelectorAll('.summary small, .summary b')].filter(shown).map((e) => ({ name: e.textContent, side: e.parentElement.className, rects: words(e) }));
  for (let i = 0; i < figures.length; i++) {
    const { name, rects } = figures[i];
    if (!rects.every((r) => inside(r, screen))) bad.push(`"${name}" leaves the screen`);
    if (keys.some((k) => rects.some((r) => over(r, k.getBoundingClientRect())))) bad.push(`"${name}" lies under a key`);
    // the net's column against the balance's (a label and its own figure are stacked, and their fonts' boxes touch)
    for (let j = i + 1; j < figures.length; j++) if (figures[j].side !== figures[i].side && rects.some((a) => figures[j].rects.some((b) => over(a, b)))) bad.push(`"${name}" lies on "${figures[j].name}"`);
  }
  return { bad, keys: keys.map((k) => k.textContent.trim()), figures: figures.map((f) => f.name) };
}
for (const [w, h] of [[320, 568], [360, 740], [375, 667], [390, 844], [568, 320], [1024, 768]]) { // 390: a common phone width where a long balance once met the count
  const size = `${w}x${h}`;
  test.describe(`a balance near 100,000,000 at ${size} (#252)`, () => {
    test.skip(({ isMobile }) => isMobile, 'the chromium project sets the sizes');
    test.use({ viewport: { width: w, height: h }, reducedMotion: 'reduce', hasTouch: w < 900 });

    test('nothing overlaps or is cut: betting, the result, and the rebet', async ({ page }) => {
      const settings = { currency: 'GBP', showCardCount: true, autoDeal: true, resetInitialBet: true };
      await start(page, 'play', 'off', settings, { startCredits: RICH });
      const check = async (step, key) => {
        await audit(page, size, step);
        const found = await page.evaluate(moneyFits);
        expect.soft(found.bad, `${size}, ${step}`).toEqual([]);
        expect(found.keys, `${size}, ${step}: keys`).toContain(key);
        return found;
      };
      await expect(page.locator('#bal')).toHaveText('£99,999,999.50');
      await btn(page, 'Pause auto deal').click();
      await check('B1 betting, the whole balance', 'Rebet');
      await page.getByRole('button', { name: '£100,000 chip', exact: true }).click();
      await page.getByRole('button', { name: /^Bet spot 1,/ }).click();
      await btn(page, 'Deal').click();
      await btn(page, 'Stand').click({ timeout: 20_000 });
      await nextReady(page);
      const result = await check('B2 results', 'Next hand');
      expect(result.figures.join(' ')).toMatch(/[+-]£100,000 .*£(99,899,999|100,099,999)\.50/);
      await btn(page, 'Next hand').click();
      await expect(page.getByRole('button', { name: /^Bet spot 1, £100,000\./ })).toBeVisible(); // the automatic rebet
      await check('B3 the rebet is down', 'Rebet');
    });
  });
}

// The strategy editor (#3) at its fullest: 20 strategies with 40-character names, the longest of them active with the largest bet ramp the
// API takes, its chart saying Hit everywhere (so standing on the seeded 16 is a Check miss that names it). A changed cell beats the standard
// count figures (#252), so its count rules are the standard ones each moved by one: the player's own, marked in the editor.
const MINE = Array.from({ length: 20 }, (_, i) => ({
  id: `00000000-0000-4000-8000-0000000000${String(i + 10)}`,
  name: `${String(i + 10)} ${i % 2 ? 'Six decks, dealer hits soft 17, counted' : 'W'.repeat(37)}`.slice(0, 40),
  chart: 'H'.repeat(340), deviations: true, betRamp: '99999:999,999,999,999,999',
  countRules: 'insg4I,h16v10g2S,h15v10g5S,p10v5g6P,p10v6g5P,h10v10g5D,h12v3g3S,h12v2g4S,h11vAg2D,h9v2g2D,h10vAg5D,h9v7g4D,h16v9g6S,h13v2b0H,h12v4b1H,h12v5b-1H,h12v6b0H,h13v3b-1H,h14v10g4R,h15v10g1R,h15v9g3R,h15vAg2R',
}));
for (const [w, h] of SIZES) {
  const size = `${w}x${h}`;
  test.describe(`strategy editor at ${size} (#3)`, () => {
    test.skip(({ isMobile }) => isMobile, 'the chromium project sets the sizes');
    test.use({ viewport: { width: w, height: h }, reducedMotion: 'reduce', hasTouch: w < 900 });

    test('a long name on the tip line, both pickers, the list, the editor and its dialogs', async ({ page }) => {
      await start(page, 'play', 'check', { strategyId: MINE[0].id }, { strategies: MINE });
      await placeBet(page);
      await btn(page, 'Deal').click();
      await hitReady(page);
      await btn(page, 'Stand').click();
      await nextReady(page);
      await expect(page.locator('.tip-line .tip-text')).toContainText(/(next time|count [+-]?\d+)[:,]? hit /i, { timeout: 20_000 }); // the miss, by the long strategy's chart
      await audit(page, size, 'E1 the line after a miss by a long strategy');
      await page.locator('.tip-line .tip-text').evaluate((el, to) => { el.innerHTML = `<span class="tip-row tip-said">${to}</span>`; }, LONGEST.check);
      await audit(page, size, 'E1b the longest line after a round');

      const step = async (name) => { await audit(page, size, name, 'settings'); await noSideways(page, size, name); };
      await btn(page, 'Menu').click();
      await page.getByRole('navigation', { name: 'Menu' }).getByRole('button', { name: 'Strategy' }).click();
      await expect(page.locator('[data-pick-strategy]')).toHaveCount(22);
      await step('E2 /stats, the picker with 22 strategies');
      await page.getByRole('radiogroup', { name: 'Strategy help' }).getByRole('radio', { name: 'Coach' }).click();
      await step('E2b the picker with the save bar'); // a draft until the bar saves it (#256)
      await btn(page, 'Save changes').click();
      await btn(page, 'Table').click();
      await btn(page, 'Next hand').click();
      // the ramp asks for $99,899,001: the line suggests the balance instead (#250). Then the widest line it could write, put in as it stands.
      await placeBet(page); // the next bet takes the round's line away
      await expect(page.locator('.tip-line .tip-text')).toContainText(/Session [+-]?\$[\d,]+ · \d won, \d lost.*Suggested bet \$[45],\d{3}/); // one round settled: the session, then the bet (#252)
      await page.locator('.tip-line .tip-text').evaluate((el) => {
        el.innerHTML = '<span class="tip-row">Session -$100,000 · 99 won, 99 lost · 100% correct<span class="tip-long"> moves</span></span><span class="tip-row">Suggested bet $99,899,001 per spot</span>';
      });
      helpOf.set(page, 'coach');
      await audit(page, size, 'E3 the largest suggested bet');

      await btn(page, 'Menu').click();
      await page.getByRole('navigation', { name: 'Menu' }).getByRole('button', { name: 'Analytics' }).click();
      await page.getByRole('button', { name: /^Strategy/ }).click();
      await expect(page.locator('.ed-list li')).toHaveCount(20);
      await step('E4 the list of 20');
      await page.locator('.ed-list button').first().click();
      await expect(page.locator('[data-cell="h5v2"]')).toBeVisible();
      // A short name in the field while the editor is audited: a text field scrolls its own long value, which the audit would count as cut text.
      await page.getByLabel('Name', { exact: true }).fill('Mine');
      await step('E5 the editor, hard hands');
      // The builder (#252): every cell holds its letter and count marks; the longest tool line is whole; the reset question fits the screen.
      const wide = () => page.locator('.cc').evaluateAll((list) => list.filter((el) => el.scrollWidth > el.clientWidth || el.scrollHeight > el.clientHeight).map((el) => el.dataset.cell));
      await expect(page.locator('[data-cell="h16v10"]')).toHaveAttribute('data-count', /\+2/);
      expect.soft(await wide(), `${size}: cells cutting their letter or mark`).toEqual([]);
      const tool = (name) => page.getByRole('radiogroup', { name: 'Tapping a cell' }).getByRole('radio', { name, exact: true });
      const part = (name) => page.getByRole('radiogroup', { name: 'Chart' }).getByRole('radio', { name });
      await part(/^Pairs/).click(); // the split tools, the longest names, are on this part only
      await tool('Split if you can double after, else hit').click();
      expect.soft(await page.locator('.ed-tools p').evaluate((el) => el.scrollWidth - el.clientWidth), `${size}: the line over the tools is cut`).toBeLessThanOrEqual(0);
      await page.locator('[data-cell="p8v10"]').click();
      await step('E5b painting a move');
      await tool('Open cell').click();
      await btn(page, 'Reset chart').click();
      const reset = await page.getByRole('dialog').boundingBox();
      expect.soft(reset.x >= 0 && reset.y >= 0 && reset.x + reset.width <= w && reset.y + reset.height <= h, `${size}, reset question: ${JSON.stringify(reset)}`).toBe(true);
      await step('E5c the reset question');
      await btn(page, 'Keep my changes').click();
      // The chart's tools are sticky inside the chart: while it is only just coming on screen they pass under the save bar (#256), as any content
      // does under a bottom bar. Audit with the chart on screen, where the tools stick above the bar.
      const chartOnScreen = () => page.locator('.ed .chart').evaluate((el) => el.scrollIntoView({ block: 'center' }));
      await part(/^Soft/).click();
      await chartOnScreen();
      await step('E6 soft hands');
      await part(/^Pairs/).click();
      await page.getByLabel('Unit', { exact: true }).fill('0');
      await page.getByLabel('Name', { exact: true }).fill('');
      await chartOnScreen();
      await step('E7 pairs, with both field errors');

      await page.locator('[data-cell="pAvA"]').click();
      const dialog = page.getByRole('dialog');
      const onScreen = async (name) => {
        const box = await dialog.boundingBox();
        expect.soft(box.x >= 0 && box.y >= 0 && box.x + box.width <= w && box.y + box.height <= h, `${size}, ${name}: ${JSON.stringify(box)}`).toBe(true);
        await step(name);
      };
      await expect(dialog.getByRole('radio')).toHaveCount(9);
      await onScreen('E8 the cell picker');
      await dialog.getByRole('button', { name: 'Cancel' }).click(); // reachable, scrolled to if need be
      await expect(dialog).toHaveCount(0);
      await page.getByLabel('Name', { exact: true }).fill(MINE[0].name);
      await btn(page, 'Delete').click();
      await onScreen('E9 delete, a 40-character name');
    });
  });
}

// The simulator (#3) at its fullest: a saved run with a 60-character name with no space, a 40-character strategy and figures larger than
// any run reaches, against basic strategy, with the player's own result under it.
const WIDE = Object.fromEntries(Object.entries({ rounds: 100000, dealt: 100000, hands: 2400000, net: -999999999.99, staked: 300000000000, wins: 1000000, losses: 1200000,
  pushes: 200000, blackjacks: 100000, drawdown: 999999999.99, brokeAt: 99999, ev: -12345678.99, ci: 12345678.99, sd: 123456789.99 }));
const WIDE_RUN = {
  id: '00000000-0000-4000-8000-000000000099', name: 'W'.repeat(60), pinned: true, createdAt: '2026-12-18T10:00:00Z',
  params: { v: 1, rules: VEGAS, spots: 3, rounds: 100000, bankroll: 999999999.99, bet: 999999.99, seed: 4294967295, strategy: { name: 'W'.repeat(40), chart: 'S'.repeat(340), deviations: false, betRamp: null } },
  summary: { v: 1, ...WIDE, basic: WIDE, cells: Array(10).fill(['pAvA', 'surrender', 'surrender', 2400000, 12.34]), step: 500, series: Array.from({ length: 200 }, (_, i) => (i % 2 ? 999999999 : -999999999)) },
};
for (const [w, h] of SIZES) {
  const size = `${w}x${h}`;
  test.describe(`simulator at ${size} (#3)`, () => {
    test.skip(({ isMobile }) => isMobile, 'the chromium project sets the sizes');
    test.use({ viewport: { width: w, height: h }, reducedMotion: 'reduce', hasTouch: w < 900 });

    test('the form, a run under way, its results, a saved run open, renaming and the delete dialog', async ({ page }) => {
      await start(page, 'play', 'off', {}, { simRuns: [WIDE_RUN], rounds: sampleRounds(8) });
      await btn(page, 'Menu').click();
      await page.getByRole('navigation', { name: 'Menu' }).getByRole('button', { name: 'Analytics' }).click();
      await page.getByRole('button', { name: /^Simulator/ }).click();
      await expect(page.locator('.runs > li')).toHaveCount(1);
      const step = async (name) => { await audit(page, size, name, 'settings'); await noSideways(page, size, name); };
      await step('M0 the form and a saved run');

      // the run is held where it starts: the message that would set the worker going is not sent
      await page.evaluate(() => { window.post = Worker.prototype.postMessage; Worker.prototype.postMessage = () => {}; });
      await btn(page, 'Run').click();
      await expect(page.locator('#sim-progress')).toBeVisible();
      await step('M1 a run under way');
      await page.evaluate(() => { Worker.prototype.postMessage = window.post; });
      await btn(page, 'Cancel').click();
      await btn(page, 'Run').click();
      await expect(page.locator('.sim-res .figs')).toBeVisible();
      // a text field scrolls its own long value, which the audit counts as cut: the default name is one
      await page.getByLabel('Run name').fill('Mine');
      await step('M2 results');

      await page.locator('.runs button[aria-expanded]').click();
      await expect(page.locator('.run-open .sim-play')).toBeVisible();
      await step('M3 the saved run open');
      await page.locator('.run-open .viz-table summary').click();
      await step('M4 the saved run, its table open');
      await page.getByRole('button', { name: /^Rename / }).click();
      await page.getByLabel('New name').fill('Mine');
      await step('M5 renaming');
      await btn(page, 'Cancel rename').click();

      await page.getByRole('button', { name: /^Delete / }).click();
      const box = await page.getByRole('dialog').boundingBox();
      expect.soft(box.x >= 0 && box.y >= 0 && box.x + box.width <= w && box.y + box.height <= h, `${size}, delete dialog: ${JSON.stringify(box)}`).toBe(true);
      await step('M6 delete, a 60-character name');
    });
  });
}

// Betting strategies, count rules and the further Overview figures (#252) at their fullest: 20 saved plans with 40-character names and the
// largest numbers the API takes, the longest of them chosen, three count rules in a cell, and seven-figure amounts in the history.
const PLANS = Array.from({ length: 20 }, (_, i) => ({
  id: `00000000-0000-4000-8000-0000000001${String(i + 10)}`,
  name: `${String(i + 10)} ${i % 2 ? 'Six decks, dealer hits soft 17, counted' : 'W'.repeat(37)}`.slice(0, 40),
  unit: 99999, maxBet: 1000000, steps: Array(10).fill(999).join(), onWin: 'next', onLoss: 'next', atEnd: 'stay', count: '999,999,999,999,999',
}));
const COUNTED = { id: '00000000-0000-4000-8000-000000000210', name: 'Counted', chart: 'S'.repeat(340), deviations: true, betRamp: null, countRules: 'h16v10g-20H,h16v10g1S,h16v10b-20R,insg3I' };
for (const [w, h] of SIZES) {
  const size = `${w}x${h}`;
  test.describe(`betting, count rules and Overview at ${size} (#252)`, () => {
    test.skip(({ isMobile }) => isMobile, 'the chromium project sets the sizes');
    test.use({ viewport: { width: w, height: h }, reducedMotion: 'reduce', hasTouch: w < 900 });

    test('both pickers, the list, the editor and its delete, the count rules of a cell and of insurance, Overview, a compared run', async ({ page }) => {
      await start(page, 'play', 'off', { bettingId: PLANS[0].id }, { bettingStrategies: PLANS, strategies: [COUNTED], rounds: sampleRounds(8) });
      const step = async (name) => { await audit(page, size, name, 'settings'); await noSideways(page, size, name); };
      const dialog = page.getByRole('dialog');
      const onScreen = async (name) => {
        const box = await dialog.boundingBox();
        expect.soft(box.x >= 0 && box.y >= 0 && box.x + box.width <= w && box.y + box.height <= h, `${size}, ${name}: ${JSON.stringify(box)}`).toBe(true);
        await step(name);
      };

      await btn(page, 'Menu').click();
      await page.getByRole('navigation', { name: 'Menu' }).getByRole('button', { name: 'Strategy' }).click();
      await expect(page.locator('[data-pick-betting]')).toHaveCount(26); // Match, five presets, 20 saved
      await step('B1 /stats, the betting picker with 20 saved');
      await expect(page.locator('[data-betting]')).toHaveCount(20);
      await step('B2 the list of 20');
      await page.locator('[data-betting] button').first().click();
      const form = page.getByRole('group', { name: 'Betting strategy editor' });
      // text fields scroll their own long values, which the audit counts as cut
      await form.getByLabel('Name', { exact: true }).fill('Mine');
      await form.getByLabel(/^Bet steps/).fill('1,2');
      await step('B3 the betting editor, betting by the count');
      await form.getByLabel('Unit', { exact: true }).fill('0');
      await form.getByLabel('Maximum bet per spot').fill('0');
      await form.getByLabel(/^Bet steps/).fill('x');
      await form.getByLabel('Name', { exact: true }).fill('');
      await step('B4 the betting editor, every field wrong');
      await form.getByLabel('Name', { exact: true }).fill(PLANS[0].name);
      await form.getByRole('button', { name: 'Delete' }).click();
      await onScreen('B5 delete a betting strategy, a 40-character name');
      await btn(page, 'Keep it').click();
      await form.getByLabel('Name', { exact: true }).fill('Mine'); // the long name scrolls in its field again

      await page.getByRole('button', { name: 'Edit Counted' }).click();
      await page.locator('[data-cell="h16v10"]').click();
      await onScreen('B6 a cell with three count rules');
      await dialog.getByRole('button', { name: /^Change rule/ }).first().click();
      await onScreen('B7 the count rule form');
      await dialog.getByRole('combobox', { name: 'Count' }).selectOption('1');
      await dialog.getByRole('button', { name: 'Save rule' }).click();
      await expect(dialog.getByRole('alert')).toBeVisible();
      await onScreen('B8 the count rule form, refused');
      await dialog.getByRole('button', { name: 'Cancel rule' }).click();
      await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
      await page.getByRole('button', { name: 'Insurance rule' }).click();
      await onScreen('B9 the insurance rule');
      await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
      // the insurance line low on the screen: the chart tools above it are then whole, not half way under the page head as the sheet's close leaves them
      await page.getByRole('button', { name: 'Insurance rule' }).evaluate((el) => el.scrollIntoView({ block: 'end' }));
      await step('B10 the editor with its insurance line');

      await page.getByRole('button', { name: /^Overview/ }).click();
      await expect(page.locator('.tile', { hasText: 'What mistakes cost' })).toBeVisible();
      await expect(page.locator('.tile', { hasText: 'Best dealer card' })).toBeVisible();
      await step('B11 Overview with every figure');

      await page.getByRole('button', { name: /^Simulator/ }).click();
      await expect(page.getByLabel('Betting strategy')).toHaveValue(PLANS[0].id);
      await step('B12 the simulator form with a betting strategy');
      await btn(page, 'Run').click();
      await expect(page.locator('.sim-res .figs')).toBeVisible({ timeout: 45_000 });
      await page.getByLabel('Run name').fill('Mine');
      await step('B13 the run beside a flat bet');
    });
  });
}

// The cut above must hide only what a scroller hides: two controls that lie on each other in view are still reported, one scrolled out of its box is not.
test('the audit still sees an overlap inside a box that scrolls on a settings page (#252)', async ({ page, isMobile }) => {
  test.skip(isMobile, 'once is enough');
  const button = (name, top) => `<button style="position:absolute;left:0;top:${top}px;width:100px;height:44px">${name}</button>`;
  await page.setContent(`<div class="settings-screen" style="height:300px;overflow-y:auto">
    <div style="position:relative;height:100px;overflow-y:auto">${button('one', 0)}${button('two', 20)}${button('hidden', 200)}</div>
    ${button('below', 200)}</div>`);
  const { overlaps } = await page.evaluate(auditInPage, { kind: 'settings' });
  expect(overlaps).toHaveLength(1);
  expect(overlaps[0]).toMatch(/"one".* x .*"two"/);
});

// One spot split into three on a phone held sideways (#238): the result tags have only the circle's width. Seed 11892: 8,8 vs 4, then a third 8.
for (const [w, h] of [[640, 360], [844, 390], [956, 440]]) {
  test.describe(`one spot, three hands at ${w}x${h} (#238)`, () => {
    test.skip(({ isMobile }) => isMobile, 'the chromium project sets the sizes');
    test.use({ viewport: { width: w, height: h }, reducedMotion: 'reduce', hasTouch: w < 900 });

    test('the results are whole', async ({ page }) => {
      await start(page, 11892, 'off');
      await placeBet(page, 25);
      await btn(page, 'Deal').click();
      for (const hands of [2, 3]) {
        await expect(btn(page, 'Split')).toBeEnabled({ timeout: 20_000 });
        await btn(page, 'Split').click();
        await expect(page.locator('.player-hand')).toHaveCount(hands);
      }
      for (let i = 0; i < 3; i++) { await hitReady(page); await btn(page, 'Stand').click(); }
      await nextReady(page);
      await audit(page, `${w}x${h}`, 'three hands, results');
    });
  });
}

// Three betting spots (#59), at every size above: three circles, the offers, a split on spot 1 (four hands) and the results.
// Seed 8956: see multihand.spec.js.
for (const [help, sizes, odds] of [...RUNS, ['off', [[360, 740], [740, 360], [915, 412]]], ...ODDS_RUNS, ['check', HELPED, true]]) for (const [w, h] of sizes) {
  const size = `${w}x${h}`;
  test.describe(`three spots at ${size}${title(help, odds)} (#59)`, () => {
    test.skip(({ isMobile }) => isMobile, 'the chromium project sets the sizes');
    test.use({ viewport: { width: w, height: h }, reducedMotion: 'reduce', hasTouch: w < 900 });

    test('betting, offers, a split and the results', async ({ page }) => {
      // Triple is on too: with odds, six figures, the most the line and the keys can hold.
      await start(page, 8956, help, { handSpots: 3, showOdds: !!odds, tripleDown: true });
      await audit(page, size, 'M1 three empty circles');
      await btn(page, '$25 chip').click();
      for (const n of [1, 2, 3]) await page.getByRole('button', { name: new RegExp(`^Bet spot ${n},`) }).click();
      await audit(page, size, 'M2 three bets');
      await btn(page, 'Deal').click();
      const offers = page.getByRole('group', { name: 'Offers' });
      for (const n of [1, 2, 3]) {
        await expect(page.locator('.msg')).toHaveText(`Spot ${n}: Insurance?`, { timeout: 20_000 }); // the number is for screen readers only
        await expect(page.locator('.seat').nth(n - 1)).toHaveClass(/\bactive\b/);
        await expect(offers.getByRole('button', { name: /^No thanks/ })).toBeEnabled({ timeout: 20_000 });
        if (n === 2) { await audit(page, size, 'M3 offers on spot 2'); await offers.getByRole('button', { name: /^Insurance/ }).click(); }
        else await offers.getByRole('button', { name: /^No thanks/ }).click();
      }
      await hitReady(page);
      await figuresIn(page, odds);
      await audit(page, size, 'M4 three spots, your move');
      if (odds && help === 'coach') { // the longest words beside all the figures (Post Round Tips has none on a turn: M6 has them)
        const words = page.locator('.tip-line .tip-text');
        const was = await words.textContent();
        // Coach's label sits after the "i": the longest one is added there for the audit, then taken away
        await words.evaluate((el, { text, label }) => {
          el.textContent = text;
          el.parentElement.toggleAttribute('data-short', text.length <= 14); // as TipLine would for these words
          if (label) el.parentElement.insertAdjacentHTML('beforeend', `<span class="tip-label blocked" data-audit>${label}</span>`);
        }, { text: LONGEST[help], label: LABEL });
        await audit(page, size, 'M4 with the longest tip words');
        await words.evaluate((el, to) => { el.textContent = to; el.parentElement.toggleAttribute('data-short', to.length <= 14); el.parentElement.querySelector('[data-audit]')?.remove(); }, was);
      }
      await btn(page, 'Split').click();
      await expect(page.locator('.player-hand')).toHaveCount(4);
      await hitReady(page);
      await figuresIn(page, odds);
      await audit(page, size, 'M5 four hands');
      for (let i = 0; i < 8; i++) {
        await expect(btn(page, 'Stand').or(btn(page, 'Next hand'))).toBeEnabled({ timeout: 25_000 });
        if (await btn(page, 'Next hand').count()) break;
        if (help === 'check') await expect(page.locator('.tip-line .tip-text')).toHaveText(''); // nothing during a hand
        await btn(page, 'Stand').click();
      }
      await nextReady(page);
      await audit(page, size, 'M6 results');
      for (const [kind, word] of odds ? [] : [['bj', 'BLACKJACK'], ['surrender', 'SURRENDER'], ['even', 'EVEN MONEY']]) { // the longest results, whole at every hand (#238); even money is never beside an insurance tag
        await page.locator('.seat .amt > .tag:first-child').evaluateAll((tags, [k, t]) => { for (const tag of tags) if (k !== 'even' || !tag.nextSibling) { tag.className = `tag ${k}`; tag.textContent = t; } }, [kind, word]);
        await audit(page, size, `M6 results, ${word}`);
      }
      if (help !== 'off') { // the round's own line, then the longest there is
        const words = page.locator('.tip-line .tip-text');
        await expect(words).not.toHaveText('');
        await words.evaluate((el, to) => { el.textContent = to; }, LONGEST.check);
        await audit(page, size, 'M6 results with the longest line');
      }
    });
  });
}

// #256 C8: three results that used to leave the felt, each from a real deal of three spots and none with a waiver.
async function dealThree(page, seed, answers = []) {
  await start(page, seed, 'off', { handSpots: 3 });
  await btn(page, '$25 chip').click();
  for (const n of [1, 2, 3]) await page.getByRole('button', { name: new RegExp(`^Bet spot ${n},`) }).click();
  await btn(page, 'Deal').click();
  for (const [i, answer] of answers.entries()) {
    await expect(page.locator('.msg')).toHaveText(new RegExp(`^Spot ${i + 1}: `), { timeout: 20_000 });
    await page.getByRole('group', { name: 'Offers' }).getByRole('button', { name: answer }).click();
  }
}
async function standAll(page) {
  for (let i = 0; i < 8; i++) {
    await expect(btn(page, 'Stand').or(btn(page, 'Next hand'))).toBeEnabled({ timeout: 25_000 });
    if (await btn(page, 'Next hand').count()) break;
    await btn(page, 'Stand').click();
  }
  await nextReady(page);
}
// Every result, whole on the felt (the words' own box, so a tag cut by the felt's edge is named). In a row that scrolls, the later hands are out by design.
const offFelt = (page) => page.evaluate(() => {
  const felt = document.querySelector('.felt').getBoundingClientRect();
  const of = document.querySelector('.seats.scroll') ? '.seat:first-child .amt > .tag' : '.seat .amt > .tag';
  return [...document.querySelectorAll(of)].map((tag) => [tag.textContent, tag.getBoundingClientRect()])
    .filter(([, r]) => r.left < Math.max(0, felt.left) - 1 || r.right > Math.min(innerWidth, felt.right) + 1 || r.bottom > felt.bottom + 1)
    .map(([text, r]) => `${text} at ${Math.round(r.left)}..${Math.round(r.right)}, bottom ${Math.round(r.bottom)} (felt ${Math.round(felt.left)}..${Math.round(felt.right)}, ${Math.round(felt.bottom)})`);
});
const phone = ([w, h]) => ({ viewport: { width: w, height: h }, reducedMotion: 'reduce', hasTouch: w < 900 });
const NO = /^No thanks/;

for (const [hands, sizes] of [[3, [[640, 360], [667, 375]]], [4, [[812, 375], [844, 390]]]]) for (const [w, h] of sizes) {
  test.describe(`an insured first hand of ${hands} at ${w}x${h} (#256 C8)`, () => {
    test.skip(({ isMobile }) => isMobile, 'the chromium project sets the sizes');
    test.use(phone([w, h]));
    test('both its results are whole, without a waiver', async ({ page }) => {
      await dealThree(page, 8956, [/^Insurance/, NO, NO]);
      await hitReady(page);
      if (hands === 4) await btn(page, 'Split').click();
      await expect(page.locator('.player-hand')).toHaveCount(hands);
      await standAll(page);
      await expect(page.locator('.seat').first().locator('.amt > .tag')).toHaveCount(2); // the result and the insurance's
      expect(await offFelt(page)).toEqual([]);
      await audit(page, `${w}x${h}`, `insured, ${hands} hands, results`);
    });
  });
}

test.describe('an insured first hand of 3, the phone turned sideways at the results (#256 C8)', () => {
  test.skip(({ isMobile }) => isMobile, 'the chromium project sets the sizes');
  test.use(phone([360, 640]));
  test('keeps both its results on the felt', async ({ page }) => {
    await dealThree(page, 8956, [/^Insurance/, NO, NO]);
    await standAll(page);
    await page.setViewportSize({ width: 640, height: 360 });
    await expect(page.locator('.seat').first().locator('.amt > .tag')).toHaveCount(2);
    await audit(page, '640x360', 'turned sideways at the results'); // first: it waits for the layout to settle
    expect(await offFelt(page)).toEqual([]);
  });
});

test.describe('the first BLACKJACK of four hands at 900x700 (#256 C8)', () => {
  test.skip(({ isMobile }) => isMobile, 'the chromium project sets the sizes');
  test.use(phone([900, 700]));
  test('is whole, without a waiver', async ({ page }) => {
    await dealThree(page, 743);
    await expect(btn(page, 'Split')).toBeEnabled({ timeout: 20_000 }); // spot 1 is paid at once: spot 2 plays first
    await btn(page, 'Split').click();
    await expect(page.locator('.player-hand')).toHaveCount(4);
    await standAll(page);
    await expect(page.locator('.seat').first().locator('.amt > .tag')).toHaveText('BLACKJACK');
    expect(await offFelt(page)).toEqual([]);
    await audit(page, '900x700', 'first blackjack of four hands, results');
  });
});

// #260 L30: a resize in height alone measures again whether the results go under the cards. At these two heights the stage keeps its width (checked),
// so nothing else would: the words are swapped in the page (the row only measures on a render or a stage resize), then only the height changes.
test.describe('three hands, the window resized in height alone at the results (#260 L30)', () => {
  test.skip(({ isMobile }) => isMobile, 'the chromium project sets the sizes');
  test.use(phone([700, 400]));
  test('puts the results under the cards, and takes them back', async ({ page }) => {
    await dealThree(page, 8956, [NO, NO, NO]);
    await standAll(page);
    const row = page.locator('.seats');
    const tag = page.locator('.seat').first().locator('.amt > .tag');
    const width = () => page.locator('.stage-in').evaluate((el) => el.clientWidth);
    const was = { width: await width(), words: await tag.textContent() };
    await expect(row).not.toHaveClass(/\bunder\b/);
    await tag.evaluate((el) => { el.className = 'tag surrender'; el.textContent = 'A RESULT FAR TOO LONG TO SIT LEFT OF ITS CIRCLE'; }); // a long word spills left
    await page.setViewportSize({ width: 700, height: 460 });
    await expect(row).toHaveClass(/\bunder\b/);
    expect(await width()).toBe(was.width);
    expect(await offFelt(page)).toEqual([]);
    await tag.evaluate((el, words) => { el.textContent = words; }, was.words);
    await page.setViewportSize({ width: 700, height: 400 });
    await expect(row).not.toHaveClass(/\bunder\b/);
    expect(await width()).toBe(was.width);
  });
});

test.describe('EVEN MONEY at 568x320 (#256 C8)', () => {
  test.skip(({ isMobile }) => isMobile, 'the chromium project sets the sizes');
  test.use(phone([568, 320]));

  // #260 L28: the full audit too, which used to find the first hand's "Blackjack!" total pill on spot 2's bet circle.
  test('the real result is whole inside the felt, and the whole screen passes', async ({ page }) => {
    await dealThree(page, 397, [/^Even money/, NO, NO]);
    await standAll(page);
    await expect(page.locator('.seat').first().locator('.amt > .tag')).toHaveText('EVEN MONEY');
    expect(await offFelt(page)).toEqual([]);
    await audit(page, '568x320', 'a natural on the first hand of three, results');
  });

  test('and the whole screen passes with those words on a first hand, without a waiver', async ({ page }) => {
    await dealThree(page, 8956, [NO, NO, NO]);
    await standAll(page);
    await page.locator('.seat').first().locator('.amt > .tag').evaluate((tag) => { tag.className = 'tag even'; tag.textContent = 'EVEN MONEY'; });
    await page.setViewportSize({ width: 567, height: 320 }); // the row measures again on a stage width change only
    await page.setViewportSize({ width: 568, height: 320 });
    expect(await offFelt(page)).toEqual([]);
    await audit(page, '568x320', 'even money on a first hand of three, results');
  });
});

// Re-picking a seed (a change to when shoes are built, or to the deck count, breaks the card assertions first): replay what the page does before
// the deal with mulberry32 as seedRandom does (4 router-key numbers, then createShoe(6, true) for the settings load and again for the game start)
// and take the first seed whose second shoe starts with the wanted ranks (T = a ten): insurance '9 A 7 6', pair '8 6 8 T 3 5', play 'T 9 6 T'.
