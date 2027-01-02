import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { screen, fireEvent, act, within, cleanup } from "@testing-library/react";
import { renderUI } from "./testUtils";
import { scrolls } from "./setup";
import App from "../App";
import Stats from "../pages/Stats/Stats";
import { setCurrency } from "../utils/money";
import { initialGameState } from "../utils/gameReducer";
import { netOf, insuranceNet } from "../utils/stats";
import { playRound } from "../utils/_tests_/stackedShoe";

// Analytics (#15): the real page, playerEngine and api.js; only fetch is fake.
let requests; // { path, params }
let server; // what each endpoint answers: a body, or a function of the params (may return a promise)

const reply = (body) => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => body, text: async () => JSON.stringify(body) });
const fail = () => Promise.reject(new TypeError("Failed to fetch"));
const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };

const stats = (patch) => ({
  rounds: 1234, hands: 10, wins: 4, losses: 5, pushes: 1, blackjacks: 2, stake: 100, net: 125, decisions: 100, misses: 8,
  daily: [{ date: "2026-12-16", rounds: 1, net: -5, decisions: 4, misses: 1 }, { date: "2026-12-17", rounds: 1, net: 20, decisions: 0, misses: 0 }, { date: "2026-12-18", rounds: 1, net: 10, decisions: 3, misses: 0 }],
  ...patch,
});
const hand = (patch) => ({ spot: 0, cards: ["10♠", "6♥"], stake: 10, result: "Lose", d: [{ a: "stand", want: "hit", cell: "h16v10" }], ...patch });
const row = (id, patch) => ({
  id, createdAt: "2026-12-18T10:00:00Z", shoeId: "shoe-a", preset: "Vegas", spots: 1, hands: 1, stake: 10, payout: 0,
  detail: { decks: 6, dealer: { cards: ["10♦", "9♣"], total: 19 }, hands: [hand()] },
  ...patch,
});
const page = (items, nextBefore = null) => ({ items, nextBefore });

beforeEach(() => {
  setCurrency("USD");
  requests = [];
  server = { list: page([row(1)]), stats: stats() };
  vi.stubGlobal("fetch", vi.fn(async (url) => {
    const { pathname, searchParams } = new URL(url, "http://api.test");
    const path = pathname.replace(/^.*\/player\/me/, "");
    const params = Object.fromEntries(searchParams);
    requests.push({ path, params });
    const answer = server[path === "/rounds" ? "list" : "stats"];
    return reply(await (typeof answer === "function" ? answer(params) : answer));
  }));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const flush = () => act(async () => { for (let i = 0; i < 80; i++) await Promise.resolve(); });
const head = (name) => screen.getByRole("button", { name: new RegExp(`^${name}`) });
const open = async (name) => { fireEvent.click(head(name)); await flush(); };
const choose = async (label, value) => { fireEvent.change(screen.getByLabelText(label), { target: { value } }); await flush(); };
const body = (id) => document.getElementById(`sec-${id}`);
const paths = () => [...new Set(requests.map((r) => r.path))].sort();
let KEY; // a new sign-in for each test: getSessionStart keeps what it found
let signIns = 0;
beforeEach(() => { signIns += 1; KEY = `sign-in-${signIns}`; });
const START = "2026-12-18T09:00:00.1234567Z"; // the server's text, passed back as it is
// A round of this sign-in; `row` alone is an earlier sign-in's or another device's.
const mine = (id, patch) => row(id, { shoeId: `${KEY}:1`, createdAt: START, ...patch });
// The history lookup of the Session range: the only request with neither a `from` nor a page of 50.
const lookups = () => requests.filter((r) => r.path === "/rounds" && r.params.limit === "100" && !r.params.from);
const view = async (options = {}) => {
  const result = renderUI(<Stats />, { path: "/stats", ...options, player: { getShoeKey: () => KEY, ...options.player } });
  await flush();
  return result;
};
const EMPTY = "Play a few rounds to see your stats";

describe("/stats", () => {
  it("asks a visitor to log in, with the sign-out notice, and fetches nothing", async () => {
    await view({ player: { player: null, notice: "Please sign in with your new password." } });
    expect(screen.getByText("Please log in to see your stats.")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toBe("Please sign in with your new password.");
    expect(screen.getByRole("link", { name: "Log in" }).getAttribute("href")).toBe("/login");
    expect(screen.getByRole("link", { name: "Home" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Analytics" })).toBeNull();
    expect(requests).toEqual([]);
  });

  it("has the Settings button in its head, as the table does", async () => {
    await view();
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    expect(screen.getByTestId("location").textContent).toBe("/settings");
  });

  it("opens Strategy from the menu again after it was closed, though the address already names it", async () => {
    await view({ path: "/stats#strategy" });
    for (let i = 0; i < 2; i++) {
      expect(head("Strategy").getAttribute("aria-expanded")).toBe("true");
      await open("Strategy"); // closes it
      expect(head("Strategy").getAttribute("aria-expanded")).toBe("false");
      fireEvent.click(screen.getByRole("button", { name: "Menu" }));
      fireEvent.click(within(screen.getByRole("navigation", { name: "Menu" })).getByRole("button", { name: "Strategy" }));
      await flush();
    }
  });

  it("arrives with the three sections closed, fetches nothing, and Table goes back to the game", async () => {
    await view();
    expect(screen.getByRole("heading", { level: 1, name: "Analytics" })).toBeTruthy();
    for (const name of ["Overview", "History", "Strategy"]) expect(head(name).getAttribute("aria-expanded")).toBe("false");
    expect(requests).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Table" }));
    expect(screen.getByTestId("location").textContent).toBe("/game");
  });

  it.each([
    ["overview", ["/rounds/stats"]],
    ["history", ["/rounds"]],
    ["strategy", ["/rounds", "/rounds/stats"]],
  ])("the deep link #%s opens and scrolls to that section, and only it fetches", async (id, fetched) => {
    await view({ path: `/stats#${id}` });
    expect(document.querySelectorAll('.sec-h[aria-expanded="true"]')).toHaveLength(1);
    expect(body(id).querySelector(".sec-h").getAttribute("aria-expanded")).toBe("true");
    expect(scrolls.map((s) => s.el)).toEqual([body(id)]);
    expect(paths()).toEqual(fetched);
  });

  it("opens nothing for an unknown #section", async () => {
    await view({ path: "/stats#nothing" });
    expect(document.querySelectorAll('.sec-h[aria-expanded="true"]')).toHaveLength(0);
    expect(requests).toEqual([]);
  });

  it("keeps one section open, and fetches again when a section is reopened", async () => {
    await view();
    await open("History");
    await open("Overview");
    expect(head("History").getAttribute("aria-expanded")).toBe("false");
    expect(body("history").querySelector(".rnd")).toBeNull(); // unmounted
    await open("Overview");
    await open("History");
    expect(requests.map((r) => r.path)).toEqual(["/rounds", "/rounds/stats", "/rounds"]);
  });

  it("is a lazy route of the app", async () => {
    renderUI(<App />, { path: "/stats" });
    expect(await screen.findByRole("heading", { level: 1, name: "Analytics" }, { timeout: 14000 })).toBeTruthy();
  }, 15000);
});

describe.each([
  ["Overview", "stats", () => stats({ rounds: 0, daily: [] }), "Net by day"],
  ["History", "list", () => page([]), "1 round"],
  ["Strategy", "stats", () => stats({ rounds: 0, daily: [] }), "Most missed"],
])("%s's states", (name, endpoint, empty, loaded) => {
  const shown = () => screen.getByText(loaded, { selector: "span, h3" });

  it("loading, then data", async () => {
    const answer = deferred();
    const data = server[endpoint];
    server[endpoint] = () => answer.promise;
    await view();
    await open(name);
    expect(within(body(name.toLowerCase())).getByRole("status").textContent).toBe("Loading your stats...");
    await act(async () => { answer.resolve(data); });
    await flush();
    expect(within(body(name.toLowerCase())).queryByRole("status")).toBeNull();
    expect(shown()).toBeTruthy();
  });

  it("empty", async () => {
    server[endpoint] = empty();
    await view();
    await open(name);
    expect(screen.getByText(EMPTY)).toBeTruthy();
  });

  it("an error, and Try again loads it", async () => {
    const data = server[endpoint];
    server[endpoint] = fail;
    await view();
    await open(name);
    expect(screen.getByRole("alert").textContent).toBe("Couldn't load your stats.");
    server[endpoint] = data;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await flush();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(shown()).toBeTruthy();
  });

  it("Try again keeps the keyboard's place in the section, loading, failed again and loaded (#238)", async () => {
    const data = server[endpoint];
    server[endpoint] = fail;
    await view();
    await open(name);
    const again = () => { const button = screen.getByRole("button", { name: "Try again" }); button.focus(); fireEvent.click(button); };
    const kept = () => document.activeElement !== document.body && body(name.toLowerCase()).contains(document.activeElement);
    again();
    expect(within(body(name.toLowerCase())).getByRole("status").textContent).toBe("Loading your stats...");
    expect(kept(), "loading").toBe(true);
    await flush();
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(kept(), "failed again").toBe(true);
    server[endpoint] = data;
    again();
    await flush();
    expect(shown()).toBeTruthy();
    expect(kept(), "loaded").toBe(true);
  });

  it("the range and rules filters reach every one of its requests", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-18T12:00:00.000Z"));
    if (endpoint === "list") server.list = page([mine(1)]);
    else server.list = (params) => page([mine(1, params.from ? {} : { detail: undefined })]);
    await view();
    await open(name);
    const all = (key, value) => requests.filter((r) => !lookups().includes(r)).every((r) => r.params[key] === value);
    const filtered = async (label, value) => { requests = []; await choose(label, value); expect(requests.length).toBeGreaterThan(0); };

    expect(all("from", undefined) && all("preset", undefined)).toBe(true);
    for (const [range, from] of [["7", "2026-12-11T12:00:00.000Z"], ["30", "2026-11-18T12:00:00.000Z"], ["session", START]]) {
      await filtered("Range", range);
      expect(all("from", from), range).toBe(true);
    }
    await filtered("Rules", "Atlantic City");
    expect(all("preset", "Atlantic City") && all("from", START)).toBe(true);
    await filtered("Range", "all");
    expect(all("from", undefined)).toBe(true);
    await filtered("Rules", "");
    expect(all("preset", undefined)).toBe(true);
  });
});

describe("filters", () => {
  it("offer the four ranges and every rule preset", async () => {
    await view();
    const options = (label) => [...screen.getByLabelText(label).options].map((o) => o.textContent);
    expect(options("Range")).toEqual(["Session", "7 days", "30 days", "All"]);
    expect(options("Rules")).toEqual(["All", "Vegas", "Atlantic City", "Europe", "Australia", "Singapore", "Custom"]);
  });

  it("Custom asks every section for the Custom rounds alone, by that name (#256 D6)", async () => {
    await view();
    await choose("Rules", "Custom");
    for (const section of ["Overview", "History", "Strategy"]) {
      requests = [];
      await open(section);
      expect(requests.length).toBeGreaterThan(0);
      expect(requests.map((r) => r.params.preset)).toEqual(requests.map(() => "Custom"));
    }
  });

  it("drop the answer that arrives late, after they changed", async () => {
    const slow = deferred();
    server.list = (params) => (params.preset ? page([row(2, { preset: "Europe" })]) : slow.promise);
    await view();
    await open("History");
    await choose("Rules", "Europe");
    await act(async () => { slow.resolve(page([row(1), row(0)])); });
    await flush();
    expect(screen.getByText("1 round")).toBeTruthy();
    expect(screen.queryByText("2 rounds")).toBeNull();
  });

  it("drop a late failure as well", async () => {
    let reject;
    server.list = (params) => (params.preset ? page([row(2)]) : new Promise((_, r) => { reject = r; }));
    await view();
    await open("History");
    await choose("Rules", "Europe");
    await act(async () => { reject(new TypeError("Failed to fetch")); });
    await flush();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("1 round")).toBeTruthy();
  });

  it("stop paging for a section that was closed before the answer came", async () => {
    const slow = deferred();
    server.list = () => slow.promise.then(() => page([mine(5)], 5));
    await view();
    await choose("Range", "session");
    await open("Overview"); // Session: the line is by round, so the rounds are paged
    await open("Overview");
    await act(async () => { slow.resolve(); });
    await flush();
    expect(requests.filter((r) => r.path === "/rounds")).toHaveLength(1); // no more pages, and no rounds asked for after the lookup
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("Overview", () => {
  const show = async () => { await view(); await open("Overview"); return within(body("overview")); };
  const tile = (label) => [...body("overview").querySelectorAll(".tile")].find((t) => t.querySelector("dt").textContent === label).querySelector("dd").textContent;

  it("shows net, rounds, hands, accuracy and the rates of hands, labelled as such", async () => {
    const section = await show();
    expect([tile("Net"), tile("Rounds"), tile("Hands"), tile("Accuracy")]).toEqual(["+$125", "1,234", "10", "92%"]);
    expect(section.getByText("Win and loss rates count each hand, so a split counts twice.")).toBeTruthy();
    expect(section.getByText("A blackjack also counts as won or pushed.")).toBeTruthy();
    expect([...body("overview").querySelectorAll(".bars li")].map((li) => [li.firstChild.textContent, li.querySelector("b").textContent, li.querySelector(".viz-tip").textContent])).toEqual([
      ["Won", "40%", "4 of 10 hands"], ["Pushed", "10%", "1 of 10 hands"], ["Lost", "50%", "5 of 10 hands"], ["Blackjacks", "20%", "2 of 10 hands"],
    ]);
    expect(section.getByText("Outcome rates (share of hands)")).toBeTruthy();
  });

  it("writes the outcome rates' counts with commas, like the tile above them (#238)", async () => {
    server.stats = stats({ hands: 1290, wins: 454 });
    await show();
    expect(tile("Hands")).toBe("1,290");
    expect(body("overview").querySelector(".bars .viz-tip").textContent).toBe("454 of 1,290 hands");
  });

  it("says how long history is kept and which round is not recorded, once (#238, #252)", async () => {
    const section = await show();
    expect(section.getAllByText("History is kept for 365 days. A single round split into more than 12 hands is not recorded.")).toHaveLength(1);
  });

  it("draws net by day from the stats, fetching no rounds", async () => {
    const section = await show();
    const line = section.getByRole("slider", { name: "Net by day" });
    expect(line.getAttribute("aria-valuemax")).toBe("3");
    expect(line.getAttribute("aria-valuetext")).toMatch(/: \+\$25$/);
    expect(paths()).toEqual(["/rounds/stats"]);
  });

  it("shows a dash for accuracy with nothing graded", async () => {
    server.stats = stats({ decisions: 0, misses: 0 });
    await show();
    expect(tile("Accuracy")).toBe("—");
  });

  it("draws Session's line by round, oldest first, from the rounds of this sign-in", async () => {
    server.list = page([mine(2, { stake: 10, payout: 0 }), mine(1, { stake: 10, payout: 25 })]);
    await view();
    await choose("Range", "session");
    await open("Overview");
    const line = screen.getByRole("slider", { name: "Net by round" });
    expect(line.getAttribute("aria-valuetext")).toBe("Round 2: +$5");
    expect(requests.find((r) => r.params.from && r.path === "/rounds").params).toEqual({ from: START, limit: "100" });
    expect([...body("overview").querySelectorAll(".viz-scroll tbody th")].map((c) => c.textContent)).toContain("Round 2");
  });

  it("says the line is of the last 1,000 rounds when there are more", async () => {
    server.list = () => page([mine(1)], 1);
    await view();
    await choose("Range", "session");
    await open("Overview");
    expect(screen.getByRole("slider", { name: "Net by round (last 1,000 rounds)" })).toBeTruthy();
    expect(lookups()).toHaveLength(10); // the lookup stops at 10 pages too
    expect(requests.filter((r) => r.path === "/rounds")).toHaveLength(20);
  });
});

describe("the Session range", () => {
  // The API's `from` over stored rounds, newest first.
  const serve = (rounds) => (params) => page(rounds.filter((r) => !params.from || r.createdAt >= params.from));
  const session = async () => { await view(); await choose("Range", "session"); };
  const shown = () => [...document.querySelectorAll(".rnd-cards")].length;
  const earlier = row(1, { shoeId: "earlier:1", createdAt: "2026-12-18T08:00:00.0000000Z" });

  it("shows this sign-in's rounds and no earlier one's, however fast the device clock runs", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2027-06-01T00:00:00.000Z"));
    server.list = serve([mine(3, { createdAt: "2026-12-18T09:05:00.0000000Z" }), mine(2), earlier]);
    await session();
    await open("History");
    expect(shown()).toBe(2);
    expect(requests.map((r) => r.params)).toEqual([{ limit: "100" }, { from: START, limit: "10" }]);
  });

  it("is empty in every section before this sign-in's first round, which the next load shows", async () => {
    server.list = serve([earlier]);
    await session();
    for (const name of ["Overview", "History", "Strategy"]) {
      await open(name);
      expect(screen.getByText(EMPTY), name).toBeTruthy();
    }
    expect(paths()).toEqual(["/rounds"]); // nothing else was asked for: no all-time figures
    expect(screen.getByRole("radio", { name: "Basic strategy" })).toBeTruthy();
    server.list = serve([mine(2), earlier]);
    await open("History");
    expect(shown()).toBe(1);
  });

  it("starts at the oldest of them, past another device's rounds in between, on every page asked", async () => {
    const other = (id) => row(id, { shoeId: null });
    const pages = {
      undefined: page([mine(9, { createdAt: "2026-12-18T11:00:00Z" }), other(8)], 8),
      8: page([other(7), mine(6), other(5)], 5),
      5: page([other(4)], 4),
      4: page([]), // the end of the history: the lookup goes on to it, not stopping at a page with none of its rounds
    };
    server.list = (params) => (params.from ? page([mine(9)], params.before ? null : 9) : pages[params.before]);
    await session();
    await open("History");
    fireEvent.click(screen.getByRole("button", { name: "Load more" }));
    await flush();
    expect(lookups().map((r) => r.params.before)).toEqual([undefined, "8", "5", "4"]);
    expect(requests.filter((r) => r.params.from).map((r) => r.params)).toEqual([{ from: START, limit: "10" }, { from: START, limit: "10", before: "9" }]);
  });

  it("a failed lookup is the section's error, and Try again loads it", async () => {
    server.list = fail;
    await session();
    await open("Overview");
    expect(screen.getByRole("alert").textContent).toBe("Couldn't load your stats.");
    server.list = page([mine(1)]);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await flush();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("slider", { name: "Net by round" })).toBeTruthy();
  });
});

describe("History", () => {
  const show = async () => { await view(); await open("History"); };
  const groups = () => [...document.querySelectorAll(".shoe-grp")];
  const summary = (group) => [...group.querySelectorAll(".shoe-sum > span")].map((s) => s.textContent);
  const rounds = (group = document) => [...group.querySelectorAll(".rnd-h")];
  const more = () => screen.queryByRole("button", { name: "Load more" });

  it("groups rounds by shoe, newest first, with the time, rounds, net, rules and decks", async () => {
    server.list = page([
      row(4, { shoeId: "b", stake: 10, payout: 25, preset: "Europe", detail: { decks: 1, dealer: { cards: [] }, hands: [] } }),
      row(3, { stake: 10, payout: 0, createdAt: "2026-12-17T08:30:00Z" }),
      row(2, { stake: 10, payout: 10, preset: "Atlantic City" }),
      row(1, { stake: 10, payout: 20 }),
    ]);
    await show();
    expect(requests[0].params).toEqual({ limit: "10" });
    expect(groups()).toHaveLength(2);
    expect(summary(groups()[0])).toEqual(["1 round", "+$15", "Europe", "1 deck"]);
    expect(summary(groups()[1])).toEqual(["3 rounds", "$0", "Vegas, Atlantic City", "6 decks"]);
    expect(groups()[1].querySelector("h3").textContent).toContain("17");
    expect(more()).toBeNull();
  });

  it("ends with the note about what history keeps, also after Load more, and not when there are no rounds (#238, #252)", async () => {
    server.list = page([row(2), row(1)], 1);
    await show();
    const note = () => screen.queryAllByText("History is kept for 365 days. A single round split into more than 12 hands is not recorded.");
    expect(note()).toHaveLength(1);
    expect(note()[0].className).toBe("note");
    fireEvent.click(more());
    await flush();
    expect(note()).toHaveLength(1);
    cleanup();
    server.list = page([]);
    await show();
    expect(note()).toHaveLength(0);
  });

  it("shows a round as its cards, a tag per hand and the net, and opens to each hand's choices", async () => {
    server.list = page([row(1, {
      stake: 20, payout: 20,
      detail: { decks: 6, dealer: { cards: ["10♦", "7♣"] }, hands: [hand({ cards: ["8♠", "10♥"], result: "Win", d: [{ a: "split", want: "split" }, { a: "stand", want: "stand" }] }), hand({ cards: ["8♦", "6♣"], d: [] })] },
    })]);
    await show();
    const [button] = rounds();
    expect(button.querySelector(".rnd-cards").textContent).toBe("8♠ 10♥ · 8♦ 6♣ vs 10♦ 7♣");
    expect([...button.querySelectorAll(".tag")].map((t) => [t.className, t.textContent])).toEqual([["tag win", "Win"], ["tag lose", "Lose"]]);
    expect(button.querySelector(".net").textContent).toBe("$0");
    const panel = document.getElementById(button.getAttribute("aria-controls"));
    expect([button.getAttribute("aria-expanded"), panel.hidden, panel.textContent]).toEqual(["false", true, ""]);

    fireEvent.click(button);
    expect([button.getAttribute("aria-expanded"), panel.hidden]).toEqual(["true", false]);
    expect([...panel.querySelectorAll("b")].map((b) => b.textContent)).toEqual(["Hand 1: 8♠ 10♥", "Hand 2: 8♦ 6♣"]);
    expect([...panel.querySelectorAll("li")].map((li) => li.textContent)).toEqual(["✓ Split", "✓ Stand"]);
    expect(within(panel).getByText("No decisions")).toBeTruthy();
    fireEvent.click(button);
    expect(panel.hidden).toBe(true);
  });

  it("numbers the hands across spots with no spot label, and tags a surrender", async () => {
    server.list = page([row(1, { spots: 3, detail: { hands: [hand({ spot: 0 }), hand({ spot: 1 }), hand({ spot: 2, result: "Surrendered" })] } })]);
    await show();
    fireEvent.click(rounds()[0]);
    expect([...document.querySelectorAll(".rnd-hand b")].map((b) => b.textContent)).toEqual(["Hand 1: 10♠ 6♥", "Hand 2: 10♠ 6♥", "Hand 3: 10♠ 6♥"]);
    expect(document.querySelector(".rnd-h .tag.surrender").textContent).toBe("Surrender");
    expect([...document.querySelectorAll(".rnd-hand li")].map((li) => li.textContent)).toEqual(Array(3).fill("Stand — wanted Hit"));
  });

  it("tags a refused hand and no other odd result", async () => {
    server.list = page([row(1, { detail: { hands: [hand({ result: "refused" }), hand({ result: "constructor" })] } })]);
    await show();
    expect([...document.querySelectorAll(".tag")].map((t) => [t.className, t.textContent])).toEqual([["tag refused", "Refused"]]);
  });

  it("renders a missing or odd detail as text, never as markup", async () => {
    server.list = page([
      row(3, { detail: undefined, preset: null }),
      row(2, { detail: { decks: "lots", dealer: { cards: ["<img src=x onerror=alert(1)>"] }, hands: [{ cards: [{ a: 1 }], result: {}, d: [{ a: "<b>x</b>", want: null }] }] } }),
    ]);
    await show();
    fireEvent.click(rounds()[1]);
    expect(rounds()[0].querySelector(".rnd-cards").textContent).toBe(" vs ");
    expect(rounds()[1].querySelector(".rnd-cards").textContent).toBe(" vs <img src=x onerror=alert(1)>");
    expect(body("history").querySelector("img")).toBeNull();
    expect(document.querySelector(".rnd-hand li").textContent).toBe("<b>x</b> — wanted ");
    expect(summary(groups()[0])).toEqual(["2 rounds", "-$20", "Vegas"]);
  });

  it("marks the oldest shoe so far while more rounds exist, and Load more adds the older ones", async () => {
    const next = deferred();
    server.list = (params) => (params.before ? next.promise : page([row(5, { shoeId: "b" }), row(4)], 4));
    await show();
    const soFar = () => groups().map((g) => summary(g).includes("so far (more of this shoe may follow)"));
    expect(soFar()).toEqual([false, true]);
    requests = [];
    fireEvent.click(more());
    expect(more().getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(more()); // one request at a time
    await flush();
    expect(requests.map((r) => r.params)).toEqual([{ limit: "10", before: "4" }]);
    await act(async () => { next.resolve(page([row(3), row(2, { shoeId: "c" })])); });
    await flush();
    expect(groups().map((g) => rounds(g).length)).toEqual([1, 2, 1]);
    expect(soFar()).toEqual([false, false, false]);
    expect(more()).toBeNull();
  });

  it("keeps what it has when Load more fails, says so, and tries again on the next press", async () => {
    server.list = (params) => (params.before ? fail() : page([row(5)], 5));
    await show();
    fireEvent.click(more());
    await flush();
    expect(screen.getByRole("alert").textContent).toBe("Couldn't load more rounds.");
    expect(more().getAttribute("aria-disabled")).toBe("false");
    expect(rounds()).toHaveLength(1);
    server.list = page([row(4)], 4);
    fireEvent.click(more());
    await flush();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(rounds()).toHaveLength(2);
    expect(more()).toBeTruthy();
  });
});

describe("History with no limit (#252)", () => {
  const show = async () => { await view(); await open("History"); };
  const box = () => screen.getByRole("region", { name: "Round history" });
  const more = () => screen.queryByRole("button", { name: "Load more" });
  const ids = () => [...document.querySelectorAll(".rnd-h")].map((b) => Number(b.dataset.round));
  const shown = () => box().nextElementSibling;
  const load = async () => { fireEvent.click(more()); await flush(); };
  // `total` stored rounds, newest (highest id) first, seven to a shoe, paged by id as the API does.
  const serve = (total) => ({ before, limit }) => {
    const top = before ? Number(before) - 1 : total;
    const items = Array.from({ length: Math.min(Number(limit), top) }, (_, i) => row(top - i, { shoeId: `shoe-${Math.ceil((top - i) / 7)}` }));
    return page(items, top > items.length ? items.at(-1).id : null);
  };
  const refuse = (status) => { server.refusal = status; };
  const paged = (total) => {
    server.list = serve(total);
    const fetched = globalThis.fetch;
    vi.stubGlobal("fetch", vi.fn((url, options) => (server.refusal && url.includes("before=")
      ? Promise.resolve({ ok: false, status: server.refusal, headers: { get: () => "30" }, text: async () => JSON.stringify({ message: "Slow down" }) })
      : fetched(url, options))));
  };

  it("is a labelled region that takes focus, so the arrows can scroll it", async () => {
    await show();
    expect([box().tabIndex, box().className]).toEqual([0, "rnd-box"]);
    expect(box().querySelectorAll(".rnd")).toHaveLength(1);
  });

  it("reaches every one of 1,120 stored rounds, 10 at a time, each shoe in one group", { timeout: 60_000 }, async () => {
    server.list = serve(1120);
    await show();
    expect(shown().textContent).toBe("10 rounds loaded");
    expect(shown().getAttribute("aria-live")).toBe("polite");
    // not by role: asking that 111 times over a thousand rows takes longer than the test's limit
    const next = () => [...document.querySelectorAll(".rnd-box button:not(.rnd-h)")].find((b) => b.textContent === "Load more");
    for (let loads = 0; next(); loads++) {
      expect(loads).toBeLessThan(120);
      fireEvent.click(next());
      await flush();
    }
    expect(more()).toBeNull();
    expect(ids()).toEqual(Array.from({ length: 1120 }, (_, i) => 1120 - i));
    expect(shown().textContent).toBe("All 1120 rounds loaded");
    expect(document.querySelectorAll(".shoe-grp")).toHaveLength(160); // no shoe split in two by a page boundary
    expect([...document.querySelectorAll(".shoe-sum > span:first-child")].every((s) => s.textContent === "7 rounds")).toBe(true);
    expect(screen.queryByText("so far (more of this shoe may follow)")).toBeNull();
    expect(requests.map((r) => r.params.before)).toEqual([undefined, ...Array.from({ length: 111 }, (_, i) => String(1111 - 10 * i))]);
  });

  it("moves the focus to the first round added while Load more still has it, also when the button goes", async () => {
    server.list = serve(25);
    await show();
    act(() => more().focus());
    await load();
    expect(document.activeElement.dataset.round).toBe("15");
    act(() => more().focus());
    await load();
    expect([more(), document.activeElement.dataset.round]).toEqual([null, "5"]);
  });

  it("leaves the focus where the player took it while the page was on its way", async () => {
    const next = deferred();
    server.list = (params) => (params.before ? next.promise : page([row(5)], 5));
    await show();
    act(() => more().focus());
    fireEvent.click(more());
    act(() => head("History").focus());
    await act(async () => { next.resolve(page([row(4)])); });
    await flush();
    expect(ids()).toEqual([5, 4]);
    expect(document.activeElement).toBe(head("History"));
  });

  it("keeps the focus in the box when the last page turns out to be empty", async () => {
    server.list = (params) => (params.before ? page([]) : page([row(5)], 5));
    await show();
    act(() => more().focus());
    await load();
    expect([more(), document.activeElement, ids()]).toEqual([null, box(), [5]]);
    expect(shown().textContent).toBe("1 round loaded");
  });

  it.each([
    [429, "Couldn't load more rounds. Too many requests: wait a minute, then try again."],
    [500, "Couldn't load more rounds."],
  ])("keeps the rows after a %i, says so, holds the focus on the button and loads on the next press", async (status, message) => {
    paged(120);
    await show();
    const before = ids();
    refuse(status);
    act(() => more().focus());
    await load();
    expect(screen.getByRole("alert").textContent).toBe(message);
    expect(box().contains(screen.getByRole("alert"))).toBe(true);
    expect(ids()).toEqual(before);
    expect(shown().textContent).toBe("10 rounds loaded");
    expect([document.activeElement, more().getAttribute("aria-disabled")]).toEqual([more(), "false"]);
    refuse(null);
    await load();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(ids()).toHaveLength(20);
    expect(document.activeElement.dataset.round).toBe("110");
  });
});

describe("Strategy", () => {
  const show = async (options) => { const result = await view(options); await open("Strategy"); return result; };
  const radio = (name) => within(body("strategy")).getByRole("radio", { name });

  it("picks the active strategy, saved as the Settings choice is", async () => {
    const result = await show();
    expect(radio("Basic strategy").getAttribute("aria-checked")).toBe("true");
    expect(radio("Basic + deviations").getAttribute("aria-checked")).toBe("false");
    fireEvent.click(radio("Basic + deviations"));
    await flush();
    expect(radio("Basic + deviations").getAttribute("aria-checked")).toBe("true");
    expect(result.gameActions.changeSettings).not.toHaveBeenCalled(); // a draft until the bar saves it (#256)
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await flush();
    expect(result.gameActions.changeSettings.mock.calls).toEqual([[{ strategyId: "basic-dev" }]]);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(requests).toHaveLength(2); // no refetch: the history was graded when it was played
  });

  it("says when the save fails, until the next pick", async () => {
    const changeSettings = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue();
    await show({ actions: { changeSettings } });
    fireEvent.click(radio("Basic + deviations"));
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await flush();
    expect(document.querySelector(".s-note.error").textContent).toBe("Couldn't save your strategy settings to your account. They apply here until you reload.");
    fireEvent.click(radio("Basic strategy"));
    await flush();
    expect(document.querySelector(".s-note")).toBeNull();
  });

  it("keeps the picker when the history fails", async () => {
    server.stats = fail;
    await show({ game: { settings: { ...initialGameState.settings, strategyId: "basic-dev" } } });
    expect(radio("Basic + deviations").getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("alert").textContent).toBe("Couldn't load your stats.");
  });

  it("draws accuracy by day, leaving out a day with nothing graded", async () => {
    await show();
    const line = screen.getByRole("slider", { name: "Accuracy by day" });
    expect(line.getAttribute("aria-valuemax")).toBe("1");
    expect([...body("strategy").querySelectorAll(".viz-scroll td")].map((c) => c.textContent)).toEqual(["75%", "100%"]);
  });

  it("says the figure beside Accuracy by day is the last day's; the money chart's head is as it was (#256 D7)", async () => {
    server.stats = stats({ daily: [{ date: "2026-12-17", rounds: 1, net: 5, decisions: 100, misses: 0 }, { date: "2026-12-18", rounds: 1, net: 10, decisions: 100, misses: 13 }] });
    await show();
    const head = (chart) => [...screen.getByRole("slider", { name: chart }).closest("figure").querySelectorAll("figcaption > *")].map((e) => e.textContent);
    expect(head("Accuracy by day")).toEqual(["Accuracy by day · last day", "87%"]);
    await open("Overview");
    expect(head("Net by day")).toEqual(["Net by day", "+$15"]); // the running net, not one day's
  });

  it("says when nothing is graded and nothing was missed", async () => {
    server.stats = stats({ daily: [{ date: "2026-12-18", rounds: 1, net: 0, decisions: 0, misses: 0 }] });
    server.list = page([row(1, { detail: { hands: [] } })]);
    await show();
    expect(screen.getByText("No graded decisions yet")).toBeTruthy();
    expect(screen.getByText("No misses")).toBeTruthy();
    expect(screen.queryByRole("slider")).toBeNull();
    expect(screen.getByRole("heading", { name: "Most missed" })).toBeTruthy();
  });

  it("lists the most missed hands of the rounds in the range", async () => {
    server.list = page([row(2), row(1)]);
    await show();
    expect([...body("strategy").querySelectorAll(".misses li")].map((li) => li.textContent)).toEqual(["Hard 16 vs 10 · stood 2× · wanted Hit"]);
    expect(requests.find((r) => r.path === "/rounds").params).toEqual({ limit: "100" });
  });

  it("says the misses are of the last 1,000 rounds when there are more", async () => {
    server.list = () => page([row(1)], 1);
    await show();
    expect(screen.getByRole("heading", { name: "Most missed (last 1,000 rounds)" })).toBeTruthy();
    expect(body("strategy").querySelector(".misses li").textContent).toBe("Hard 16 vs 10 · stood 10× · wanted Hit");
  });
});

// Round 1 (#250): a round with insurance says what the insurance cost or paid. The rows are what real reducer rounds store: the settle
// event's summary as the detail, the stakes the server accepted and the payout as the row's figures.
describe("History and insurance money", () => {
  const stored = (id, options) => {
    const round = playRound(options);
    const settle = round.ledger.find((e) => e.kind === "settle");
    return row(id, { stake: round.accepted, payout: settle.amount, detail: settle.round.detail });
  };
  // 10,7 (17) against an ace: a hole card of K is a dealer blackjack, 6 makes a soft 17 the dealer stands on
  const insured = (hole, more) => ({ cards: ["10", "A", "7", hole], rules: { insurance: true }, offers: ["take_insurance"], ...more });
  const two = (hole, offers) => ({ cards: ["10", "9", "A", "7", "9", hole], bets: [10, 20], rules: { insurance: true }, offers });
  const show = async (items) => {
    server.list = page(items);
    await view();
    await open("History");
    return [...document.querySelectorAll(".rnd-h")].map((r) => [r.querySelector(".net").textContent, r.querySelector(".rnd-ins")?.textContent]);
  };

  it.each([
    ["paid", insured("K"), "$0", "Insurance won $10"], // hand -10, insurance +10
    ["lost", insured("6"), "-$5", "Insurance lost $5"], // 17 against 17 pushes: the whole net is the insurance
    ["declined", insured("K", { offers: [] }), "-$10", undefined],
    ["an odd stake, lost", insured("6", { bet: 5 }), "-$2.50", "Insurance lost $2.50"],
    ["paid on both spots", two("K", ["take_insurance", "take_insurance"]), "$0", "Insurance won $30"],
    ["lost on both spots", two("6", ["take_insurance", "take_insurance"]), undefined, "Insurance lost $15"],
    ["taken on one spot of two", two("K", ["decline_offers", "take_insurance"]), "-$10", "Insurance won $20"],
  ])("%s", async (_, options, net, label) => {
    const item = stored(1, options);
    const [[shownNet, shownLabel]] = await show([item]);
    expect(shownLabel).toBe(label);
    if (net !== undefined) expect(shownNet).toBe(net);
    // the row's net is the hands' own result plus the insurance it names
    const hands = item.detail.hands.reduce((sum, h) => sum + h.payout - h.stake - (h.payout && h.insurance && label?.includes("won") ? 3 * h.insurance : 0), 0);
    const insurance = label ? Number(label.split("$")[1]) * (label.includes("won") ? 1 : -1) : 0;
    expect(netOf(item)).toBe(hands + insurance);
  });

  it("says nothing for an old round stored before insurance was kept, or for even money", async () => {
    const evenMoney = stored(2, { cards: ["A", "A", "K", "Q"], rules: { insurance: true }, offers: ["even_money"] });
    expect(evenMoney.payout).toBe(20);
    expect(await show([evenMoney, row(1)])).toEqual([["+$10", undefined], ["-$10", undefined]]);
  });

  it("a dealer 21 with three cards is not a blackjack, and odd stored stakes count for nothing", async () => {
    const hands = [hand({ insurance: 5 }), hand({ insurance: -3 }), hand({ insurance: "lots" }), null];
    expect(insuranceNet({ dealer: { cards: ["A♠", "5♦", "5♣"], total: 21 }, hands })).toBe(-5);
    expect(insuranceNet(undefined) === 0).toBe(true); // -0: the row's `!== 0` hides it
  });
});

// A Custom round's misses are priced only under today's own Custom rules; where today's are a preset's, the list says why it has no costs (#260 L33).
describe("Most missed with the Custom filter (#260 L33)", () => {
  const LINE = "Costs for Custom rounds show only while your table rules are Custom.";
  const shown = async (filter, rules) => {
    cleanup();
    await view({ path: "/stats#strategy", game: { settings: { ...initialGameState.settings, ...rules } } });
    if (filter) await choose("Rules", filter);
    expect(body("strategy").querySelector(".misses li")).not.toBeNull();
    return within(body("strategy")).queryByText(LINE) !== null;
  };

  it("says so under the list only while today's table rules are a preset's", async () => {
    expect(await shown("Custom")).toBe(true); // the default table is Vegas
    expect(await shown("Custom", { blackjackPayout: "6:5" })).toBe(false);
  });

  it.each([null, "Vegas", "Europe"])("says nothing with the Rules filter at %s", async (filter) => {
    expect(await shown(filter)).toBe(false);
    expect(await shown(filter, { blackjackPayout: "6:5" })).toBe(false);
  });
});
