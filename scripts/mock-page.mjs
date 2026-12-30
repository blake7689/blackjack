// What the mock scripts (mock-rounds.mjs, mock-faults.mjs) run in the page: chosen cards, and a look at the table. (#238)
// Seeds Math.random, and (`stacked`) steers it: a shoe is built in one go (two Fisher-Yates passes over the decks, then the cut card's place), so with the
// first pass followed, the second can be made to put the ranks in sessionStorage "mock.next" on top and the cut card first, which means a new shoe every round.
export function inPage({ seed, decks, stacked }) {
  let a = seed + 7919 * Number(sessionStorage.getItem("mock.loads") ?? 0);
  sessionStorage.setItem("mock.loads", Number(sessionStorage.getItem("mock.loads") ?? 0) + 1);
  const random = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const RANKS = ["2", "3", "4", "5", "6", "7", "8", "9", "10", "jack", "queen", "king", "ace"];
  const size = decks * 52;
  let calls = 0;
  let order;
  let target;
  const swap = (i, j) => { [order[i], order[j]] = [order[j], order[i]]; };
  Math.random = () => {
    if (!stacked) return random();
    if (calls === 0) {
      order = Array.from({ length: size }, (_, i) => i);
      queueMicrotask(() => { calls = 0; });
    }
    const n = calls++ % (2 * size - 1);
    if (n === 0) order = order.map((_, i) => i);
    if (n < size - 1) { // the first pass: random, followed
      const r = random();
      swap(size - 1 - n, Math.floor(r * (size - n)));
      return r;
    }
    if (n === 2 * size - 2) return -2.99; // the cut card on top
    if (n === size - 1) {
      const wanted = JSON.parse(sessionStorage.getItem("mock.next") ?? "[]");
      const left = [...order];
      target = wanted.map((rank) => left.splice(left.findIndex((card) => RANKS[card % 13] === rank), 1)[0]).concat(left);
    }
    const i = size - 1 - (n - (size - 1));
    const j = order.indexOf(target[i]);
    swap(i, j);
    return (j + 0.5) / (i + 1);
  };

  const all = (selector, root = document) => [...root.querySelectorAll(selector)];
  const number = (text) => { const found = /(-?)\+?[$]([\d,]+(?:\.\d+)?)/.exec(text ?? ""); return found && Number(`${found[1]}${found[2].replaceAll(",", "")}`); };
  const cards = (root) => all(".fan-slot", root).map((slot) => /cards\/(.+)_of_/.exec(slot.querySelector("img.fly-front")?.src ?? "")?.[1] ?? null);
  // Everything a player can see, read at one moment. `at`: what the page waits for, null while it is busy.
  window.mockLook = () => {
    const dock = document.querySelector(".dock-in");
    if (!dock) return { at: null };
    const face = dock.dataset.face;
    const keys = all("button.key", dock).map((b) => ({ label: b.querySelector("span")?.textContent, name: b.getAttribute("aria-label"), off: b.getAttribute("aria-disabled") === "true",
      rec: b.hasAttribute("aria-describedby"), win: /(\d+)%/.exec(b.querySelector("small")?.textContent ?? "")?.[1] }));
    const on = (label) => keys.some((k) => k.label === label && !k.off);
    const busy = !!document.querySelector(".board.busy");
    const note = dock.querySelector(".dock-note")?.textContent;
    const at = busy ? null : face === "betting" ? (note || dock.querySelector(".rack-wrap:not(.off)") ? "bet" : null) : face === "offers" ? (on("No thanks") ? "offers" : null)
      : face === "results" ? "results" : on("Stand") ? "play" : null;
    const msg = document.querySelector(".msg");
    return {
      at, keys, note,
      balance: number(document.querySelector("#bal")?.textContent),
      count: all(".count b").map((b) => Number(b.textContent)),
      rows: all(".tip-text .tip-row").map((r) => r.textContent), tip: document.querySelector(".tip-text")?.textContent ?? "", label: document.querySelector(".tip-label")?.textContent,
      seats: all(".seat").map((s) => ({ cards: cards(s), active: s.classList.contains("active"), bet: number(s.querySelector("button.spot").getAttribute("aria-label")), tag: s.querySelector(".amt .tag")?.textContent })),
      dealer: cards(document.querySelector(".dealer-area") ?? document.createElement("i")),
      verdict: msg?.querySelector(".verdict b")?.textContent, notice: msg?.querySelector(".notice")?.textContent,
      net: number(dock.querySelector(".s-l b")?.textContent), summary: dock.querySelector(".s-l small")?.textContent, shownBalance: number(dock.querySelector(".s-r b")?.textContent),
      cut: !!document.querySelector(".cut-rest.out"), circles: !!document.querySelector("button.spot:not(:disabled)"), paused: keys.some((k) => k.label === "Resume"),
    };
  };
}
