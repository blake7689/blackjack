// blackjack#260: a settings save still waiting at Log out is sent first (L8), and one that fails after its page has gone is told in a dialog (L9).
// Real PlayerProvider, GameProvider, playerEngine, api.js and the two pages; only fetch is fake.
import { useLayoutEffect } from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, act, screen, fireEvent, within } from "@testing-library/react";
import { MemoryRouter, Routes, Route, useLocation, useNavigate } from "react-router-dom";
import Settings from "../pages/Settings";
import Stats from "../pages/Stats/Stats";
import { PlayerProvider } from "../providers/PlayerProvider";
import { GameProvider } from "../providers/GameProvider";
import { usePlayer } from "../hooks/usePlayer";
import { useGameState, useGameActions } from "../hooks/useGame";
import { useNavActions } from "../hooks/useNavActions";
import { useMounted } from "../hooks/useMounted";
import { GamePhases } from "../utils/constants/gamePhases";
import { UNLOADED_SAVE } from "../utils/ruleCatalog";
import { stackedShoe } from "../utils/_tests_/stackedShoe";

vi.setConfig({ testTimeout: 20_000 });

const shoes = vi.hoisted(() => ({ next: null }));
vi.mock("../utils/cards", async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, createShoe: (...args) => (shoes.next ? [...shoes.next] : actual.createShoe(...args)) };
});

const SETTINGS_FAILED = "Couldn't save your settings to your account. They apply here until you reload.";
const CHOICES_FAILED = "Couldn't save your strategy settings to your account. They apply here until you reload.";
const WAITING = " A settings change is still being saved and may not go through.";

const reply = (status, body) => ({ ok: status < 400, status, headers: { get: () => null }, json: async () => body, text: async () => JSON.stringify(body ?? {}) });
const fail = () => reply(500, { message: "Boom" });

let server; // the token is the account's name
async function fakeFetch(url, { method, headers, body }) {
  const path = new URL(url, "http://api.test").pathname.match(/\/(auth|player|ledger)\/.*$/)[0];
  const token = headers.Authorization?.slice("Bearer ".length);
  const key = `${method} ${path}`;
  const sent = body === undefined ? undefined : JSON.parse(body);
  server.sent.push({ key, token, body: sent });
  const gate = server.gates.find((g) => g.key === key && !g.taken);
  if (gate) { gate.taken = true; return gate.answer; }
  if (key === "POST /auth/login") return reply(200, { accessToken: sent.usernameOrEmail });
  if (!token) return reply(401, { message: "Unauthorized" });
  switch (key) {
    case "GET /player/me": return reply(200, { userName: token, email: `${token}@t.test`, firstName: "", lastName: "", credits: 1000 });
    case "GET /player/me/settings": return server.stored();
    case "GET /player/me/strategies":
    case "GET /player/me/betting-strategies": return reply(200, []);
    case "PUT /player/me": return reply(200, { userName: token, email: `${token}@t.test`, credits: 1000, ...sent });
    case "POST /ledger/bet": return reply(200, { credits: 990 });
    case "POST /ledger/settle": return reply(200, { credits: 1010 });
    default:
      if (key.startsWith("PUT ") || key.startsWith("PATCH ")) return reply(200, {});
      return reply(200, path.endsWith("stats") ? { rounds: 0, daily: [] } : { items: [], nextBefore: null });
  }
}
// The next request with this method and path waits for the returned answer.
const hold = (key) => {
  let resolve;
  server.gates.push({ key, answer: new Promise((r) => { resolve = r; }) });
  return async (res = reply(200, {})) => { await act(async () => { resolve(res); }); await flush(); };
};
const holdPut = (part) => {
  let resolve;
  const answer = new Promise((r) => { resolve = r; });
  vi.stubGlobal("fetch", (url, init) => (init.method === "PUT" && url.includes(part) ? answer : fakeFetch(url, init)));
  return async (res) => { await act(async () => { resolve(res); }); await flush(); };
};
const holdStrategyPut = () => holdPut("/strategies/");
const writes = () => server.sent.filter((r) => /^(PUT|PATCH) \/player\/me\/settings$/.test(r.key)).map((r) => [r.key.split(" ")[0], r.token, r.body]);

const flush = () => act(async () => { for (let i = 0; i < 80; i++) await Promise.resolve(); });
const tick = async (ms = 1000) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); await flush(); };
const unload = () => { const e = new Event("beforeunload", { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; };

function Nav() {
  const { logOut, confirm } = useNavActions();
  return <><button type="button" onClick={logOut}>Nav Log out</button>{confirm}</>;
}

async function setup({ at = "/game" } = {}) {
  const ctx = {};
  function Probe() {
    ctx.player = usePlayer();
    ctx.state = useGameState();
    ctx.actions = useGameActions();
    ctx.path = useLocation().pathname;
    ctx.navigate = useNavigate();
    return null;
  }
  render(<MemoryRouter initialEntries={["/login"]}><PlayerProvider><GameProvider><Probe /><Nav />
    <Routes><Route path="/settings" element={<Settings />} /><Route path="/stats" element={<Stats />} /><Route path="*" element={null} /></Routes>
  </GameProvider></PlayerProvider></MemoryRouter>);
  ctx.go = async (to) => { act(() => { ctx.navigate(to); }); await flush(); };
  ctx.signIn = async (name = "alice") => { await act(async () => { await ctx.player.login({ usernameOrEmail: name, password: "dummy" }); }); await flush(); };
  ctx.change = async (values) => { act(() => { ctx.actions.changeSettings(values).catch(() => {}); }); await flush(); };
  ctx.logOut = async () => { act(() => { ctx.actions.resetGame(); ctx.player.logout(); }); await flush(); }; // what useNavActions' Log out does
  await ctx.signIn();
  await ctx.go(at);
  return ctx;
}

const press = async (name, role = "button") => { fireEvent.click(screen.getByRole(role, { name })); await flush(); };
const dialog = (name) => screen.queryByRole("dialog", name && { name });
const words = () => document.getElementById(dialog("Log out?").getAttribute("aria-describedby")).textContent;
const inDialog = async (name) => { fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name })); await flush(); };

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", fakeFetch);
  sessionStorage.clear();
  shoes.next = null;
  server = { sent: [], gates: [], stored: () => reply(200, { v: 5 }) };
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("L8: a settings save waiting at Log out (#260)", () => {
  // One save on the wire, a second queued behind it.
  async function twoSaves(ctx) {
    const answer = hold("PATCH /player/me/settings");
    await ctx.change({ showTotals: false, vibrate: false });
    await ctx.change({ showTotals: true, showCardCount: true });
    expect(writes()).toHaveLength(1);
    return answer;
  }

  it("is named in the Log out question, and goes at once on Log out with that player's token, the waiting value winning", async () => {
    const ctx = await setup();
    const answer = await twoSaves(ctx);
    await press("Nav Log out");
    expect(words()).toContain(WAITING);
    await inDialog("Stay logged in");
    expect(writes()).toHaveLength(1); // nothing sent by asking

    const second = hold("PATCH /player/me/settings");
    await press("Nav Log out");
    await inDialog("Log out");
    expect([ctx.player.player, sessionStorage.getItem("bj.token"), ctx.path]).toEqual([null, null, "/"]); // the sign-out did not wait
    expect(writes().slice(1)).toEqual([["PATCH", "alice", { showTotals: true, showCardCount: true, vibrate: false }]]);
    expect(unload()).toBe(true); // unanswered: closing the tab would lose it
    await second();
    await answer();
    expect([writes().length, unload(), dialog()]).toEqual([2, false, null]);
  });

  it("is not named and nothing more goes when the only save is on the wire", async () => {
    const ctx = await setup();
    const answer = hold("PATCH /player/me/settings");
    await ctx.change({ showTotals: false });
    await press("Nav Log out");
    expect(words()).not.toContain("settings change");
    await inDialog("Log out");
    await answer();
    expect(writes()).toHaveLength(1);
  });

  it("goes nowhere with no token left", async () => {
    const ctx = await setup();
    const answer = await twoSaves(ctx);
    sessionStorage.removeItem("bj.token");
    await press("Nav Log out");
    await inDialog("Log out");
    await answer();
    expect(writes()).toHaveLength(1);
  });

  it("is not sent during a password change, not even once the change is over", async () => {
    const ctx = await setup();
    const answer = await twoSaves(ctx);
    const password = hold("PUT /player/me/password");
    act(() => { ctx.player.changePassword("dummy-old", "dummy-new"); });
    await flush();
    await press("Nav Log out");
    await inDialog("Log out");
    await password(reply(204, null));
    await answer();
    expect(writes()).toHaveLength(1);
  });

  it("does not send an old account's whole-object write, though the question names it", async () => {
    server.stored = () => reply(200, {});
    const ctx = await setup();
    const answer = hold("PUT /player/me/settings");
    await ctx.change({ showTotals: false });
    await ctx.change({ showCardCount: true });
    await press("Nav Log out");
    expect(words()).toContain(WAITING);
    await inDialog("Log out");
    await ctx.signIn("bob");
    await answer();
    expect(writes().map(([method, token]) => [method, token])).toEqual([["PUT", "alice"]]);
  });

  it("never goes with the next account's token, and its failure is not told to them", async () => {
    const ctx = await setup();
    const answer = await twoSaves(ctx);
    const second = hold("PATCH /player/me/settings");
    await press("Nav Log out");
    await inDialog("Log out");
    await ctx.signIn("bob");
    await answer(fail());
    await second(fail());
    await tick();
    expect(writes().map(([, token]) => token)).toEqual(["alice", "alice"]);
    expect(dialog()).toBeNull();
  });
});

const showSettings = () => press(/^Gameplay/);
const flipCount = () => press(/show the count/i, "switch");
const save = () => press("Save changes");

// A Settings save on the wire, its page left.
async function leftSettings({ leave = true } = {}) {
  const ctx = await setup({ at: "/settings" });
  const answer = hold("PATCH /player/me/settings");
  await showSettings();
  await flipCount();
  await save();
  expect(writes()).toHaveLength(1);
  if (leave) await ctx.go("/game");
  return { ctx, answer };
}
// The same from Analytics > Strategy.
async function leftStats({ leave = true } = {}) {
  const ctx = await setup({ at: "/stats#strategy" });
  const answer = hold("PATCH /player/me/settings");
  await press(/^Show odds/, "switch");
  await save();
  expect(writes()).toHaveLength(1);
  if (leave) await ctx.go("/game");
  return { ctx, answer };
}

describe.each([["Settings", leftSettings, SETTINGS_FAILED], ["Analytics", leftStats, CHOICES_FAILED]])("L9: a settings save failing after %s was left (#260)", (_, left, sentence) => {
  it("says so in a dialog with one button, Close", async () => {
    const { answer } = await left();
    await answer(fail());
    const shown = dialog(sentence);
    expect(shown).toBeTruthy();
    expect(within(shown).getAllByRole("button").map((b) => b.textContent)).toEqual(["Close"]);
    await inDialog("Close");
    expect(dialog()).toBeNull();
  });

  it("shows no dialog while the page is still there", async () => {
    const { answer } = await left({ leave: false });
    await answer(fail());
    expect(dialog()).toBeNull();
    expect(screen.getByText(sentence)).toBeTruthy(); // the page says it itself
  });

  it("shows no dialog when the save succeeds", async () => {
    const { answer } = await left();
    await answer();
    expect(dialog()).toBeNull();
  });

  it("waits for a hand in play, and shows once the round is over", async () => {
    const { ctx, answer } = await left();
    shoes.next = stackedShoe(["10", "10", "9", "6", "K"]);
    await act(async () => { ctx.actions.resetGame(GamePhases.PRE_DEAL); });
    act(() => ctx.actions.addBet(10));
    act(() => ctx.actions.deal());
    for (let i = 0; i < 50 && ctx.state.phase !== GamePhases.PLAYER_TURN; i++) await tick(100);
    expect(ctx.state.phase).toBe(GamePhases.PLAYER_TURN);
    await answer(fail());
    expect(dialog()).toBeNull();
    act(() => ctx.actions.stand(0));
    for (let i = 0; i < 50 && ctx.state.phase !== GamePhases.POST_ROUND; i++) await tick(500);
    expect(ctx.state.phase).toBe(GamePhases.POST_ROUND);
    expect(dialog(sentence)).toBeTruthy();
  });

  it("says nothing after a sign-out", async () => {
    const { ctx, answer } = await left();
    await ctx.logOut();
    await answer(fail());
    expect(dialog()).toBeNull();
  });

  it("says nothing to the next account", async () => {
    const { ctx, answer } = await left();
    await ctx.logOut();
    await ctx.signIn("bob");
    await answer(fail());
    expect(dialog()).toBeNull();
  });

  it("drops a dialog that is up when the player signs out", async () => {
    const { ctx, answer } = await left();
    await answer(fail());
    await ctx.logOut();
    await ctx.signIn("bob");
    expect(dialog()).toBeNull();
  });
});

const PROFILE_UNSAVED = "Your profile isn't saved yet.";
const typeIn = (name, value) => fireEvent.change(screen.getByRole("textbox", { name }), { target: { value } });
const closeOnly = (name) => within(dialog(name)).getAllByRole("button").map((b) => b.textContent);
const profileSends = () => server.sent.filter((r) => r.key === "PUT /player/me").length;

describe("L9: a profile save failing after Settings was left (#260)", () => {
  // Save with a profile field changed and, with `toggle`, a setting too; both requests held.
  async function saved({ field = ["First name", "Late"], toggle = false, leave = true } = {}) {
    const ctx = await setup({ at: "/settings" });
    const profile = hold("PUT /player/me");
    const settings = hold("PATCH /player/me/settings");
    if (toggle) { await showSettings(); await flipCount(); }
    await press(/^Account/);
    typeIn(...field);
    await save();
    if (leave) await ctx.go("/game");
    return { ctx, profile, settings };
  }

  it("says so in a dialog", async () => {
    const { profile } = await saved();
    await profile(fail());
    expect(closeOnly(PROFILE_UNSAVED)).toEqual(["Close"]);
  });

  it("adds the settings sentence when that failed too", async () => {
    const { profile, settings } = await saved({ toggle: true });
    await profile(fail());
    await settings(fail());
    expect(dialog(`${PROFILE_UNSAVED} ${SETTINGS_FAILED}`)).toBeTruthy();
  });

  it("names only the profile when the settings saved", async () => {
    const { profile, settings } = await saved({ toggle: true });
    await profile(fail());
    await settings();
    expect(dialog(PROFILE_UNSAVED)).toBeTruthy();
  });

  it("shows no dialog while the page is still there, or when the profile saved", async () => {
    const { profile } = await saved({ leave: false });
    await profile(fail());
    expect([dialog(), screen.queryByText(PROFILE_UNSAVED) !== null]).toEqual([null, true]);
  });

  it("shows no dialog when the profile saved after the page was left", async () => {
    const { profile } = await saved();
    await profile(reply(200, { userName: "alice", email: "alice@t.test", firstName: "Late", lastName: "", credits: 1000 }));
    expect(dialog()).toBeNull();
  });

  it("says nothing to the next account", async () => {
    const { ctx, profile } = await saved();
    await ctx.logOut();
    await ctx.signIn("bob");
    await profile(fail());
    expect(dialog()).toBeNull();
  });

  describe.each([["a username without the password", ["Username", "alice2"]], ["an invalid email", ["Email", "nope"]]])("with only %s, never sent", (_, field) => {
    it("shows no dialog when the settings saved", async () => {
      const { settings } = await saved({ field, toggle: true });
      await settings();
      expect([profileSends(), writes().length, dialog()]).toEqual([0, 1, null]);
    });

    it("names only the settings when they failed", async () => {
      const { settings } = await saved({ field, toggle: true });
      await settings(fail());
      expect(dialog(SETTINGS_FAILED)).toBeTruthy();
    });
  });

  it("a later save with nothing to tell leaves an earlier one's dialog up", async () => {
    const { ctx, profile, settings } = await saved();
    await ctx.go("/settings");
    await showSettings();
    await flipCount();
    await press(/^Account/);
    typeIn("Username", "alice2");
    await save();
    await ctx.go("/game");
    await profile(fail());
    await settings();
    expect(dialog(PROFILE_UNSAVED)).toBeTruthy();
  });
});

const KINDS = [
  ["strategy", "New strategy", "/strategies/", "Strategy editor"],
  ["betting strategy", "New betting strategy", "/betting-strategies/", "Betting strategy editor"],
];
const nameDraft = (editor, value) => fireEvent.change(within(screen.getByRole("group", { name: editor })).getByLabelText("Name"), { target: { value } });

describe.each(KINDS)("L9: a %s save failing after Analytics was left (#260)", (noun, create, url, editor) => {
  const sentence = `Your ${noun} isn't saved yet.`;
  // An untouched new draft, saved.
  async function saved() {
    const answer = holdPut(url);
    const ctx = await setup({ at: "/stats#strategy" });
    await press(create);
    await save();
    return { ctx, answer };
  }

  it("an untouched new draft, left at once: the dialog names the editor", async () => {
    const { ctx, answer } = await saved();
    await ctx.go("/game");
    await answer(fail());
    expect(closeOnly(sentence)).toEqual(["Close"]);
  });

  it("shows no dialog when it saved", async () => {
    const { ctx, answer } = await saved();
    await ctx.go("/game");
    await answer(reply(200, {}));
    expect(dialog()).toBeNull();
  });

  it("an edited draft left with Discard and leave: the dialog names the editor", async () => {
    const answer = holdPut(url);
    const ctx = await setup({ at: "/stats#strategy" });
    await press(create);
    nameDraft(editor, "Mine");
    await save();
    await press("Table");
    await inDialog("Discard and leave");
    expect(ctx.path).toBe("/game");
    await answer(fail());
    expect(dialog(sentence)).toBeTruthy();
  });
});

describe("L9: a draft that cannot be sent, on Analytics (#260)", () => {
  async function saved() {
    const ctx = await setup({ at: "/stats#strategy" });
    const choices = hold("PATCH /player/me/settings");
    await press("New strategy");
    nameDraft("Strategy editor", "");
    await press(/^Show odds/, "switch");
    await save();
    await ctx.go("/game");
    expect(server.sent.filter((r) => r.key.includes("/strategies/"))).toEqual([]);
    return choices;
  }

  it("is left out when the choices failed: only their sentence", async () => {
    const choices = await saved();
    await choices(fail());
    expect(dialog(CHOICES_FAILED)).toBeTruthy();
  });

  it("shows no dialog when the choices saved", async () => {
    const choices = await saved();
    await choices();
    expect(dialog()).toBeNull();
  });

  it("a later save with nothing to tell leaves an earlier one's dialog up", async () => {
    const betting = holdPut("/betting-strategies/");
    const ctx = await setup({ at: "/stats#strategy" });
    await press("New betting strategy");
    await save();
    await ctx.go("/game");
    await ctx.go("/stats#strategy");
    const choices = hold("PATCH /player/me/settings");
    await press(/^Show odds/, "switch");
    await save(); // the betting draft is still being written: not sent again
    await ctx.go("/game");
    await betting(fail());
    await choices();
    expect(dialog("Your betting strategy isn't saved yet.")).toBeTruthy();
  });
});

// A failure can arrive right after the next page is on screen: the page that sent it must count as gone by then.
it("L9: useMounted is false in the very commit that takes the component away (#260)", () => {
  let ref;
  let seen;
  function Page() { ref = useMounted(); return null; }
  function Next() { useLayoutEffect(() => { seen = ref.current; }, []); return null; }
  const { rerender } = render(<Page />);
  rerender(<Next />);
  expect(seen).toBe(false);
});

describe("L9: with the saved settings not loaded (#260)", () => {
  it("Settings: told in the not-loaded words once the page has gone", async () => {
    server.stored = () => fail();
    const ctx = await setup({ at: "/settings" });
    const profile = hold("PUT /player/me");
    await showSettings();
    await flipCount();
    await press(/^Account/);
    fireEvent.change(screen.getByRole("textbox", { name: "First name" }), { target: { value: "Late" } });
    await save();
    await ctx.go("/game");
    await profile(reply(200, { userName: "alice", email: "alice@t.test", firstName: "Late", lastName: "", credits: 1000 }));
    expect(dialog(UNLOADED_SAVE)).toBeTruthy();
  });

  // The choice is refused at once; the strategy's own save is still out when the page is left.
  async function statsUnloaded() {
    server.stored = () => fail();
    const answer = holdStrategyPut();
    const ctx = await setup({ at: "/stats#strategy" });
    await press(/^Show odds/, "switch");
    await press("New strategy");
    await save();
    await ctx.go("/game");
    return { ctx, answer };
  }

  it("Analytics: told in the not-loaded words once the page has gone", async () => {
    const { answer } = await statsUnloaded();
    await answer(reply(200, {}));
    expect(dialog(UNLOADED_SAVE)).toBeTruthy();
  });

  it("Analytics: an earlier sign-in's failure is not told under a new one", async () => {
    const { ctx, answer } = await statsUnloaded();
    await ctx.logOut();
    await ctx.signIn("bob");
    await answer(reply(200, {}));
    expect(dialog()).toBeNull();
  });
});

describe("L9: a choice refused while the strategy save beside it is still out (#260)", () => {
  it("is not told once signed out, nor at the next sign-in", async () => {
    const answer = holdStrategyPut();
    const ctx = await setup({ at: "/stats#strategy" });
    const choices = hold("PATCH /player/me/settings");
    await press(/^Show odds/, "switch");
    await press("New strategy");
    await save();
    await ctx.go("/game");
    await choices(fail());
    await ctx.logOut();
    await answer(reply(200, {}));
    expect(dialog()).toBeNull();
    await ctx.signIn();
    expect(dialog()).toBeNull();
  });

  it("is not told to the account signed in by the time the page's save ends", async () => {
    const answer = holdStrategyPut();
    const ctx = await setup({ at: "/stats#strategy" });
    const choices = hold("PATCH /player/me/settings");
    await press(/^Show odds/, "switch");
    await press("New strategy");
    await save();
    await ctx.go("/game");
    await choices(fail()); // alice's choice is refused while she is still signed in
    await ctx.logOut();
    await ctx.signIn("bob");
    await answer(reply(200, {}));
    expect(dialog()).toBeNull();
  });
});
