import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { buildDeck } from "../cards";

// The card pictures loaded ahead (#260). jsdom fetches no image, so a fake Image stands for the network: a test answers each request itself.
const asked = []; // every request, in order
class FakeImage {
  set src(url) { this.url = url; asked.push(this); }
  get src() { return this.url; }
}
const open = () => asked.filter((img) => !img.answered);
const answer = (img, ok) => { img.answered = true; (ok ? img.onload : img.onerror)(); };
const drain = (ok) => { while (open().length) answer(open()[0], ok(open()[0].src)); };
const SUITS = ["hearts", "diamonds", "clubs", "spades"];
const RANKS = ["2", "3", "4", "5", "6", "7", "8", "9", "10", "jack", "queen", "king", "ace"];
const DECK = SUITS.flatMap((suit) => RANKS.map((rank) => `/cards/${rank}_of_${suit}.webp`));
const ONE = "/cards/king_of_hearts.webp";

let cards;
let listeners;
beforeEach(async () => {
  vi.useFakeTimers();
  asked.length = 0;
  vi.stubGlobal("Image", FakeImage);
  listeners = vi.spyOn(window, "addEventListener");
  vi.resetModules(); // the module keeps its state for the life of the page: each test is a new page
  cards = await import("../cardImages");
});
afterEach(() => {
  listeners.mock.calls.filter(([type]) => type === "online").forEach(([type, fn]) => window.removeEventListener(type, fn));
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe("names", () => {
  it("cardSrc is the card's file; cornerOf its corner: 10, J, Q, K and A, red for hearts and diamonds only", () => {
    expect(cards.cardSrc({ rank: "queen", suit: "spades" })).toBe("/cards/queen_of_spades.webp");
    const corner = (rank, suit) => cards.cornerOf({ rank, suit });
    expect(["2", "10", "jack", "queen", "king", "ace"].map((rank) => corner(rank, "clubs").rank)).toEqual(["2", "10", "J", "Q", "K", "A"]);
    expect(SUITS.map((suit) => [corner("5", suit).mark, corner("5", suit).className])).toEqual([["\u2665", "cf-idx red"], ["\u2666", "cf-idx red"], ["\u2663", "cf-idx"], ["\u2660", "cf-idx"]]);
  });

  it("every card of a deck has a corner", () => {
    for (const card of buildDeck()) expect(Object.values(cards.cornerOf(card)).every(Boolean), card.id).toBe(true);
  });
});

describe("preloadCards", () => {
  it("asks for all 52 pictures, never more than 4 at a time, and only once per page", () => {
    cards.preloadCards();
    cards.preloadCards();
    let most = open().length;
    expect(most).toBe(4);
    while (open().length) {
      answer(open()[0], true);
      most = Math.max(most, open().length);
    }
    expect(most).toBe(4);
    expect(asked.map((img) => img.src).sort()).toEqual([...DECK].sort());
    cards.preloadCards(); // a later visit to the table
    vi.runAllTimers();
    expect(asked).toHaveLength(52);
    expect(listeners.mock.calls.filter(([type]) => type === "online")).toHaveLength(1);
  });

  const tries = () => asked.filter((img) => img.src === ONE).length;
  const failOne = () => drain((src) => src !== ONE);

  it("tries a failed picture again after 1, 2, 4, 8, 16 and 30 s, then no more", () => {
    cards.preloadCards();
    failOne();
    [1, 2, 4, 8, 16, 30].forEach((seconds, i) => {
      vi.advanceTimersByTime(seconds * 1000 - 1);
      expect(tries(), `before the ${seconds} s wait is over`).toBe(i + 1);
      vi.advanceTimersByTime(1);
      expect(tries(), `after ${seconds} s`).toBe(i + 2);
      failOne();
    });
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(10 * 60_000);
    expect(tries()).toBe(7);
    expect(asked).toHaveLength(51 + 7); // the others were asked for once
  });

  it("once given up, asks again when the browser is back online, with the whole set of waits; online with nothing given up asks for nothing", () => {
    cards.preloadCards();
    window.dispatchEvent(new Event("online"));
    expect(asked).toHaveLength(4);
    failOne();
    for (let i = 0; i < 6; i++) { vi.runAllTimers(); failOne(); }
    window.dispatchEvent(new Event("online"));
    expect(tries()).toBe(8);
    failOne();
    vi.advanceTimersByTime(1000); // from the first wait again
    expect(tries()).toBe(9);
    drain(() => true);
    window.dispatchEvent(new Event("online"));
    vi.runAllTimers();
    expect(tries()).toBe(9);
  });

  it("a retry waits its turn: never a fifth request", () => {
    cards.preloadCards();
    answer(open()[0], false); // the fifth card takes its slot
    vi.advanceTimersByTime(1000); // the retry is due, and all four slots are busy
    expect(open()).toHaveLength(4);
    expect(asked).toHaveLength(5);
    let most = 0;
    while (open().length) {
      most = Math.max(most, open().length);
      answer(open()[0], true);
    }
    expect(most).toBe(4);
    expect(asked).toHaveLength(53);
  });

  // A card already on the table whose own request failed (FlyCard marks it data-lost).
  const onTable = (src, lost = true) => {
    const cf = document.body.appendChild(document.createElement("div"));
    cf.className = "cf";
    const img = cf.appendChild(document.createElement("img"));
    img.setAttribute("src", src);
    if (lost) img.setAttribute("data-lost", "");
    return img;
  };

  it("gives a lost card on the table its picture when a later try succeeds: the src is taken off and set again (WebKit ignores the same value)", () => {
    const [lost, other, fine] = [onTable(ONE), onTable("/cards/ace_of_spades.webp"), onTable(ONE, false)];
    const calls = [];
    for (const [img, who] of [[lost, "lost"], [other, "other"], [fine, "fine"]]) {
      const { setAttribute, removeAttribute } = img;
      img.setAttribute = (name, value) => { calls.push([who, "set", name, value]); setAttribute.call(img, name, value); };
      img.removeAttribute = (name) => { calls.push([who, "remove", name]); removeAttribute.call(img, name); };
    }
    cards.preloadCards();
    drain((src) => src !== ONE && src !== "/cards/ace_of_spades.webp");
    expect(calls).toEqual([]);
    vi.advanceTimersByTime(1000);
    drain((src) => src === ONE);
    expect(lost.hasAttribute("data-lost")).toBe(false);
    expect(lost.getAttribute("src")).toBe(ONE);
    expect(calls).toEqual([["lost", "remove", "src"], ["lost", "set", "src", ONE]]);
    expect(other.hasAttribute("data-lost")).toBe(true); // its picture is still missing
  });
});
