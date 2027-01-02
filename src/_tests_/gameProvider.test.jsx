import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, act, cleanup } from "@testing-library/react";
import { MemoryRouter, Routes, Route, useNavigate, useLocation } from "react-router-dom";
import { GameProvider } from "../providers/GameProvider";
import Game from "../pages/Game";
import { useGameState, useGameActions } from "../hooks/useGame";
import { PlayerContext } from "../context/PlayerContext";
import { GamePhases } from "../utils/constants/gamePhases";
import { stackedShoe } from "../utils/_tests_/stackedShoe";
import * as cards from "../utils/cards";
import { queue } from "../utils/cardAnimation";
import { money, setCurrency } from "../utils/money";
import { STRATEGIES } from "../utils/strategy/recommend";
import { tipFor } from "../utils/strategy/advice";

// Saved settings on the server (#36), controlled per test.
const remote = vi.hoisted(() => ({ getSettings: vi.fn(), saveSettings: vi.fn(), patchSettings: vi.fn(), getStrategies: vi.fn(), getBettingStrategies: vi.fn(), token: null }));
vi.mock("../utils/playerEngine", () => ({ getSettings: remote.getSettings, saveSettings: remote.saveSettings, patchSettings: remote.patchSettings, getStrategies: remote.getStrategies, getBettingStrategies: remote.getBettingStrategies }));
vi.mock("../utils/api", () => ({ getToken: () => remote.token, COLD_START_TIMEOUT_MS: 90_000 }));

// The table itself is not under test here: Game decides whether to show it.
vi.mock("../components/GameBoard/GameBoard", () => ({ default: () => <div>the table</div> }));

// Every new shoe comes from the next stacked list, so rounds are scripted.
const shoes = [];
vi.mock("../utils/cards", async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, createShoe: vi.fn((...args) => (shoes.length ? shoes.shift() : actual.createShoe(...args))) };
});

function Probe({ ctx }) {
  ctx.state = useGameState();
  ctx.actions = useGameActions();
  ctx.navigate = useNavigate();
  ctx.pathname = useLocation().pathname;
  return null;
}

// The fake server answers each bet at once with `answer(event)`; with answer = null the test answers by hand
// through player.reports[seq](outcome).
function setup({ signedIn = false, answer = () => "confirmed", path = "/game", credits: startCredits = 100 } = {}) {
  const credits = { value: startCredits };
  const reports = {};
  const player = {
    player: signedIn ? { userName: "alice" } : null,
    getCredits: vi.fn(() => credits.value),
    reports,
    applyCreditEvent: vi.fn((event, report) => {
      credits.value += event.kind === "bet" && !event.alreadyDeducted ? -event.amount : event.kind === "bet" ? 0 : event.amount;
      if (event.kind !== "bet") return;
      reports[event.seq] = (outcome) => act(() => report(event.seq, outcome));
      if (answer) report(event.seq, answer(event));
    }),
  };
  const ctx = {};
  const utils = render(
    <MemoryRouter initialEntries={[path]}>
      <PlayerContext.Provider value={player}>
        <GameProvider><Probe ctx={ctx} /></GameProvider>
      </PlayerContext.Provider>
    </MemoryRouter>
  );
  return { ctx, player, ...utils };
}

const events = (player) => player.applyCreditEvent.mock.calls.map(([e]) => { const copy = { ...e }; delete copy.seq; delete copy.round; return copy; });
const tick = () => act(() => { vi.advanceTimersByTime(1000); });

beforeEach(() => {
  vi.useFakeTimers();
  shoes.length = 0;
  cards.createShoe.mockClear();
  remote.getSettings.mockReset().mockResolvedValue({});
  remote.saveSettings.mockReset().mockResolvedValue(undefined);
  remote.patchSettings.mockReset().mockResolvedValue(undefined);
  remote.getStrategies.mockReset().mockReturnValue(new Promise(() => {})); // never answered, unless a test says so
  remote.getBettingStrategies.mockReset().mockReturnValue(new Promise(() => {}));
  remote.token = null;
});

const flush = () => act(async () => {});
afterEach(() => vi.useRealTimers());

describe("GameProvider", () => {
  it("an automatic step waits for a card still in the air, then a beat of 0.3 x Rate of Play", () => {
    shoes.push(stackedShoe(["10", "10", "9", "6", "K", "2"]));
    const { ctx } = setup();
    act(() => ctx.actions.startGame());
    act(() => ctx.actions.addBet(10));
    queue.free = performance.now() + 3000; // the cards of this deal are still flying
    act(() => ctx.actions.deal());
    expect(ctx.state.phase).toBe(GamePhases.DEALING);
    act(() => { vi.advanceTimersByTime(3299); }); // 3000 + 0.3 * 1000, not the plain 1000
    expect(ctx.state.phase).toBe(GamePhases.DEALING);
    act(() => { vi.advanceTimersByTime(1); });
    expect(ctx.state.phase).toBe(GamePhases.PLAYER_TURN);
  });

  it("plays a round end to end, applying each credit change exactly once", () => {
    shoes.push(stackedShoe(["10", "10", "9", "6", "K", "2"]));
    const { ctx, player } = setup();
    act(() => ctx.actions.startGame());
    expect(ctx.state.phase).toBe(GamePhases.PRE_DEAL);
    act(() => ctx.actions.addBet(10));
    act(() => ctx.actions.deal());
    expect(ctx.state.phase).toBe(GamePhases.DEALING); // the cards sit there for one step
    tick();
    expect(ctx.state.phase).toBe(GamePhases.PLAYER_TURN);
    act(() => ctx.actions.stand(0));
    expect(ctx.actions.getPhase()).toBe(GamePhases.DEALER_TURN);
    tick(); // reveal
    tick(); // dealer draws K and busts
    expect(ctx.state.dealer.isBusted).toBe(true);
    tick(); // settle
    tick(); // results
    expect(ctx.state.phase).toBe(GamePhases.POST_ROUND);
    expect(events(player)).toEqual([{ kind: "local", amount: -10 }, { kind: "bet", amount: 10, newRound: true, alreadyDeducted: true, handTag: null }, { kind: "settle", amount: 20 }]);
    act(() => ctx.actions.continueRound());
    tick();
    expect(ctx.state.phase).toBe(GamePhases.PRE_DEAL);
    expect(player.applyCreditEvent).toHaveBeenCalledTimes(3);
  });

  it("cancels pending dealer steps when the game is reset mid-round", () => {
    shoes.push(stackedShoe(["A", "10", "K", "6", "5"]), stackedShoe(["2"]));
    const { ctx, player } = setup();
    act(() => ctx.actions.startGame());
    act(() => ctx.actions.addBet(10));
    act(() => ctx.actions.deal());
    tick(); // player blackjack: the dealer's turn is scheduled
    expect(ctx.state.phase).toBe(GamePhases.DEALER_TURN);
    act(() => ctx.actions.resetGame());
    for (let i = 0; i < 5; i++) tick();
    expect(ctx.state.phase).toBe(GamePhases.NONE);
    expect(ctx.state.dealer.cards).toEqual([]);
    expect(events(player)).toEqual([{ kind: "local", amount: -10 }, { kind: "bet", amount: 10, newRound: true, alreadyDeducted: true, handTag: null }]);
  });

  it("stops its timer on unmount", () => {
    shoes.push(stackedShoe(["A", "10", "K", "6"]));
    const { ctx, unmount } = setup();
    act(() => ctx.actions.startGame());
    act(() => ctx.actions.addBet(10));
    act(() => ctx.actions.deal()); // DEALING: the DEAL_DONE timer is pending
    expect(vi.getTimerCount()).toBe(1);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("undoBet takes back the last chip locally (the balance, the circle, the history); the ledger sees one opening bet at the deal", () => {
    shoes.push(stackedShoe(["10", "10", "9", "7"]));
    const { ctx, player } = setup();
    act(() => ctx.actions.startGame());
    act(() => ctx.actions.addBet(25));
    act(() => ctx.actions.addBet(10));
    act(() => ctx.actions.undoBet());
    expect([ctx.state.betCircle, ctx.state.betHistory]).toEqual([25, [[25, 0, 0]]]);
    expect(events(player).filter((e) => e.kind === "local").map((e) => e.amount)).toEqual([-25, -10, 10]);
    act(() => ctx.actions.deal());
    expect(events(player).filter((e) => e.kind === "bet")).toEqual([{ kind: "bet", amount: 25, newRound: true, alreadyDeducted: true, handTag: null }]);
    act(() => ctx.actions.undoBet()); // dealt: nothing to undo
    expect(ctx.state.betCircle).toBe(25);
  });

  it("passes the player's balance to bets, doubles and splits", () => {
    shoes.push(stackedShoe(["8", "10", "8", "7", "3", "10", "2"])); // dealt by the rule change, which starts the table
    const { ctx, player } = setup();
    act(() => { ctx.actions.changeSetting("splitDeal", "both"); }); // both split hands dealt at once, the rule this scenario was written for
    act(() => ctx.actions.addBet(500)); // more than the balance
    expect(ctx.state.betCircle).toBe(0);
    act(() => ctx.actions.addBet(10));
    act(() => ctx.actions.clearBet());
    act(() => ctx.actions.addBet(10));
    act(() => ctx.actions.deal());
    tick();
    act(() => ctx.actions.split(0));
    expect(ctx.state.hands).toHaveLength(2);
    act(() => ctx.actions.double(0));
    act(() => ctx.actions.hit(1));
    expect(ctx.state.hands[1].cards).toHaveLength(3);
    expect(events(player)).toContainEqual({ kind: "bet", amount: 10, newRound: false, alreadyDeducted: false, handTag: 2 }); // the split-off hand
    expect(events(player)).toContainEqual({ kind: "bet", amount: 10, newRound: false, alreadyDeducted: false, handTag: 1 }); // the double
  });

  it("passes the player's balance to a triple and sends one bet of two stakes", () => {
    shoes.push(stackedShoe(["5", "10", "6", "7", "4", "5"]));
    const { ctx, player } = setup();
    act(() => ctx.actions.startGame());
    act(() => { ctx.actions.changeSetting("tripleDown", true); });
    act(() => ctx.actions.addBet(10));
    act(() => ctx.actions.deal());
    tick();
    act(() => ctx.actions.triple(0));
    expect(ctx.state.hands[0]).toMatchObject({ bet: 30 });
    expect(events(player)).toContainEqual({ kind: "bet", amount: 20, newRound: false, alreadyDeducted: false, handTag: 1 });
  });

  it("runs a face-down double through the timer: one reveal step, then settle, with one bet of one stake", () => {
    shoes.push(stackedShoe(["6", "10", "5", "7", "K"]));
    const { ctx, player } = setup();
    act(() => ctx.actions.startGame());
    act(() => { ctx.actions.changeSetting("doubleFaceDown", true); });
    act(() => ctx.actions.addBet(10));
    act(() => ctx.actions.deal());
    tick();
    act(() => ctx.actions.double(0));
    expect(ctx.state.hands[0]).toMatchObject({ total: 11, bet: 20, isBusted: false });
    expect(ctx.state.hands[0].hiddenCards).toHaveLength(1);
    tick(); // dealer reveals the hole card
    expect(ctx.state.phase).toBe(GamePhases.SETTLING_HANDS); // 17 stands
    expect(ctx.state.hands[0].hiddenCards).toHaveLength(1);
    tick(); // the face-down card turns over
    expect(ctx.state.hands[0]).toMatchObject({ total: 21, hiddenCards: [] });
    expect(ctx.state.phase).toBe(GamePhases.SETTLING_HANDS);
    tick(); // settle
    tick(); // results
    expect(ctx.state.phase).toBe(GamePhases.POST_ROUND);
    expect(events(player)).toEqual([{ kind: "local", amount: -10 }, { kind: "bet", amount: 10, newRound: true, alreadyDeducted: true, handTag: null },
      { kind: "bet", amount: 10, newRound: false, alreadyDeducted: false, handTag: 1 }, { kind: "settle", amount: 40 }]);
  });

  it("waits at settling until the server has answered every bet, then carries on", () => {
    shoes.push(stackedShoe(["10", "10", "9", "6", "K", "2"]));
    const { ctx, player } = setup({ answer: null });
    act(() => ctx.actions.startGame());
    act(() => ctx.actions.addBet(10));
    act(() => ctx.actions.deal());
    tick();
    act(() => ctx.actions.stand(0));
    tick(); // reveal
    tick(); // dealer draws K and busts
    expect(ctx.state.phase).toBe(GamePhases.SETTLING_HANDS);
    for (let i = 0; i < 5; i++) tick();
    expect(ctx.state.phase).toBe(GamePhases.SETTLING_HANDS); // still waiting for the opening bet's answer
    expect(ctx.state.pendingBets).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
    expect(events(player).some((e) => e.kind === "settle")).toBe(false);

    player.reports[ctx.state.pendingBets[0].seq]("confirmed");
    expect(ctx.state.pendingBets).toEqual([]);
    tick(); // settle
    tick(); // results
    expect(ctx.state.phase).toBe(GamePhases.POST_ROUND);
    expect(events(player).at(-1)).toEqual({ kind: "settle", amount: 20 });
  });

  it("a refused double lowers the bet, shows a notice and settles at the single stake", () => {
    shoes.push(stackedShoe(["5", "10", "6", "7", "K"]));
    const { ctx, player } = setup({ answer: (event) => (event.newRound ? "confirmed" : "rejected") });
    act(() => ctx.actions.startGame());
    act(() => ctx.actions.addBet(10));
    act(() => ctx.actions.deal());
    tick();
    act(() => ctx.actions.double(0));
    expect(ctx.state.hands[0]).toMatchObject({ bet: 10, total: 21, isDouble: true });
    expect(ctx.state.betCircle).toBe(10);
    expect(ctx.state.notice).toMatch(/refused \$10/);
    for (let i = 0; i < 4; i++) tick();
    expect(ctx.state.phase).toBe(GamePhases.POST_ROUND);
    expect(ctx.state.hands[0]).toMatchObject({ bet: 10, payout: 20 });
    expect(events(player).at(-1)).toEqual({ kind: "settle", amount: 20 }); // not 40: the server holds a single stake
  });

  it("a refused opening bet voids the round: back to betting, no timer, no settle", () => {
    shoes.push(stackedShoe(["10", "10", "9", "7"]));
    const { ctx, player } = setup({ answer: () => "rejected" });
    act(() => ctx.actions.startGame());
    act(() => ctx.actions.addBet(10));
    act(() => ctx.actions.deal());
    tick();
    expect(ctx.state).toMatchObject({ phase: GamePhases.PRE_DEAL, betCircle: 0, hands: [], pendingBets: [] });
    expect(ctx.state.notice).toMatch(/round was cancelled/);
    for (let i = 0; i < 4; i++) tick();
    expect(events(player).some((e) => e.kind === "settle")).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("an answer that arrives after the table was reset is ignored", () => {
    shoes.push(stackedShoe(["10", "10", "9", "7"]), stackedShoe(["2"]));
    const { ctx, player } = setup({ answer: null });
    act(() => ctx.actions.startGame());
    act(() => ctx.actions.addBet(10));
    act(() => ctx.actions.deal());
    tick();
    const { seq } = ctx.state.pendingBets[0];
    act(() => ctx.actions.resetGame());
    expect(ctx.state.pendingBets).toEqual([]);
    const after = ctx.state;
    player.reports[seq]("rejected");
    player.reports[seq]("confirmed");
    expect(ctx.state).toBe(after);
    expect(ctx.state.notice).toBeNull();
  });

  it("deals a fresh shoe for table settings and just updates the others", () => {
    const { ctx } = setup();
    act(() => { ctx.actions.changeSetting("deckCount", 3); });
    expect(ctx.state.shoe.filter((c) => c.type === "card")).toHaveLength(156);
    expect(ctx.state.phase).toBe(GamePhases.PRE_DEAL);
    expect(cards.createShoe).toHaveBeenLastCalledWith(3, true);
    act(() => { ctx.actions.changeSetting("playTimeout", 500); });
    expect(ctx.state.settings.playTimeout).toBe(500);
    expect(cards.createShoe).toHaveBeenCalledTimes(1);
  });

  it("changes several settings in one step, dealing one fresh shoe (rule presets)", () => {
    const { ctx } = setup();
    act(() => { ctx.actions.changeSettings({ dealerHoleBehaviour: "drawAfter", blackjackPaysImmediately: false }); });
    expect(ctx.state.settings).toMatchObject({ dealerHoleBehaviour: "drawAfter", blackjackPaysImmediately: false });
    expect(ctx.state.phase).toBe(GamePhases.PRE_DEAL);
    expect(cards.createShoe).toHaveBeenCalledTimes(1);
    act(() => { ctx.actions.changeSettings({ playTimeout: 750 }); });
    expect(ctx.state.settings.playTimeout).toBe(750);
    expect(cards.createShoe).toHaveBeenCalledTimes(1);
  });

  it("loads the player's saved settings on sign-in, cleaned of unknown or bad values", async () => {
    remote.getSettings.mockResolvedValue({ v: 1, deckCount: 4, resetInitialBet: true, dealerHoleBehaviour: "drawAfter_noDraw21", bogus: 1 });
    const { ctx } = setup({ signedIn: true });
    await flush();
    expect(ctx.state.settings).toMatchObject({ deckCount: 4, resetInitialBet: true, dealerHoleBehaviour: "drawEarly_Check" });
    expect(ctx.state.settings).not.toHaveProperty("bogus");
  });

  it("keeps the defaults when loading fails, and loads nothing when signed out", async () => {
    remote.getSettings.mockRejectedValue(new Error("offline"));
    const { ctx } = setup({ signedIn: true });
    await flush();
    expect(ctx.state.settings.deckCount).toBe(6);
    setup();
    expect(remote.getSettings).toHaveBeenCalledTimes(1);
  });

  it("ignores saved settings that arrive after signing out", async () => {
    let answer;
    remote.getSettings.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    const { ctx, rerender } = setup({ signedIn: true });
    rerender(
      <MemoryRouter initialEntries={["/game"]}>
        <PlayerContext.Provider value={{ player: null, getCredits: () => 0, applyCreditEvent: () => {} }}>
          <GameProvider><Probe ctx={ctx} /></GameProvider>
        </PlayerContext.Provider>
      </MemoryRouter>
    );
    await act(async () => answer({ deckCount: 5 }));
    expect(ctx.state.settings.deckCount).toBe(6);
  });

  it("writes an account without v whole on its first save, then only the changed keys; signed out saves nothing", async () => {
    remote.token = "token"; // a guest saves nothing, whatever the token says
    const guest = setup();
    await act(async () => { await guest.ctx.actions.changeSetting("playTimeout", 500); });
    expect(remote.saveSettings).not.toHaveBeenCalled();
    expect(remote.patchSettings).not.toHaveBeenCalled();
    const { ctx } = setup({ signedIn: true });
    await flush(); // the saved settings have loaded
    await act(async () => { await ctx.actions.changeSetting("playTimeout", 500); });
    expect(remote.saveSettings.mock.calls).toEqual([[{ v: 5, ...ctx.state.settings }]]);
    expect(remote.patchSettings).not.toHaveBeenCalled();
    await act(async () => { await ctx.actions.changeSetting("deckCount", 3); });
    expect(remote.patchSettings.mock.calls).toEqual([[{ deckCount: 3 }]]); // no v, nothing unchanged
    expect(remote.saveSettings).toHaveBeenCalledTimes(1);
  });

  it("saves chipValues as a flat comma-separated string, without resetting the game", async () => {
    remote.token = "token";
    const { ctx } = setup({ signedIn: true });
    await flush();
    cards.createShoe.mockClear(); // the sign-in load built its own shoe
    await act(async () => { await ctx.actions.changeSettings({ chipValues: "5,25" }); });
    const saved = remote.saveSettings.mock.calls[0][0];
    expect(saved.chipValues).toBe("5,25");
    expect(Object.values(saved).every((v) => ["string", "number", "boolean"].includes(typeof v))).toBe(true);
    await act(async () => { await ctx.actions.changeSetting("chipValues", "1,5"); });
    expect(remote.patchSettings.mock.calls).toEqual([[{ chipValues: "1,5" }]]);
    expect(ctx.state.settings.chipValues).toBe("1,5");
    expect(cards.createShoe).not.toHaveBeenCalled();
  });

  it("applies saved chipValues on sign-in, cleaning an out-of-order or bad value", async () => {
    remote.getSettings.mockResolvedValue({ v: 1, chipValues: "25,5,5" });
    const { ctx } = setup({ signedIn: true });
    await flush();
    expect(ctx.state.settings.chipValues).toBe("5,25");
    remote.getSettings.mockResolvedValue({ v: 1, chipValues: 5 });
    const second = setup({ signedIn: true });
    await flush();
    expect(second.ctx.state.settings.chipValues).toBe("1,5,10,25,50,100,1000,5000,10000,20000,50000,100000");
  });
});

describe("GameProvider auto deal (#88)", () => {
  const DELAY = 2500; // not a multiple of the 1000 ms Rate of Play, so the three timers cannot be confused
  const AUTO = { resetInitialBet: true, autoDeal: true, autoDealDelay: DELAY };
  // Round 1 (a win for the player), round 2 (the same), round 3 (stops on the player's turn).
  const WIN = ["10", "10", "9", "6", "K"];
  const threeRounds = () => stackedShoe([...WIN, ...WIN, "8", "10", "9", "7", "K", "2"]);
  const newRoundBets = (player) => events(player).filter((e) => e.kind === "bet" && e.newRound);

  // Starts a game with auto deal on, bets $10 and deals by hand: the only manual deal of the tests.
  function startAuto({ settings = AUTO, ...options } = {}) {
    const result = setup(options);
    act(() => result.ctx.actions.startGame());
    act(() => { result.ctx.actions.changeSettings(settings); });
    act(() => result.ctx.actions.addBet(10));
    act(() => result.ctx.actions.deal());
    return result;
  }
  // From DEALING to the results screen: the player stands and the automatic dealer steps run.
  const playOut = (ctx) => {
    tick(); // DEAL_DONE
    act(() => ctx.actions.stand(0));
    for (let i = 0; i < 10 && ctx.state.phase !== GamePhases.POST_ROUND; i++) tick();
    expect(ctx.state.phase).toBe(GamePhases.POST_ROUND);
  };
  // From the results screen to the armed deal: CONTINUE (one hand: the delay, at least 1 s), then END_ROUND, one Rate of Play.
  const toArmed = (ctx) => {
    const wait = Math.max(1000, ctx.state.settings.autoDealDelay);
    advance(wait - 1);
    expect(ctx.state.phase).toBe(GamePhases.POST_ROUND);
    advance(1);
    expect(ctx.state.phase).toBe(GamePhases.END_ROUND);
    tick();
    expect(ctx.state.phase).toBe(GamePhases.PRE_DEAL);
  };
  const advance = (ms) => act(() => { vi.advanceTimersByTime(ms); });

  it("continues, rebets and deals by itself after exactly the delay, through the ledger like a manual deal", () => {
    shoes.push(threeRounds());
    const { ctx, player, container } = startAuto();
    playOut(ctx);
    expect(ctx.state.phase).toBe(GamePhases.POST_ROUND);
    advance(DELAY); // no click: the results move on after the delay (#252)
    expect(ctx.state.phase).toBe(GamePhases.END_ROUND);
    tick(); // END_ROUND rebets
    expect(ctx.state).toMatchObject({ phase: GamePhases.PRE_DEAL, betCircle: 10, autoDealPending: true });
    advance(DELAY - 1);
    expect(ctx.state.phase).toBe(GamePhases.PRE_DEAL);
    expect(newRoundBets(player)).toHaveLength(1);
    advance(1);
    expect(ctx.state.phase).toBe(GamePhases.DEALING);
    expect(ctx.state.autoDealPending).toBe(false);
    expect(container.textContent).toBe(""); // no countdown or other text of its own

    const all = events(player);
    expect(all).toEqual([
      { kind: "local", amount: -10 }, { kind: "bet", amount: 10, newRound: true, alreadyDeducted: true, handTag: null }, { kind: "settle", amount: 20 },
      { kind: "local", amount: -10 }, { kind: "bet", amount: 10, newRound: true, alreadyDeducted: true, handTag: null },
    ]);
    expect(all[4]).toEqual(all[1]); // the auto deal's opening bet has the shape of the manual one
    expect(newRoundBets(player)).toHaveLength(2);
    expect(ctx.state.hands[0].cards).toHaveLength(2);
  });

  it.each([[0, 3000], [5000, 5000]])("takes the cards of three hands only after a second a hand, or the delay if longer (delay %i ms: %i ms)", (autoDealDelay, wait) => {
    shoes.push(stackedShoe(["10", "10", "10", "10", "9", "9", "9", "7"]));
    const { ctx } = setup();
    act(() => ctx.actions.startGame());
    act(() => { ctx.actions.changeSettings({ ...AUTO, autoDealDelay, handSpots: 3 }); });
    act(() => ctx.actions.addSpots([10, 10, 10]));
    act(() => ctx.actions.deal());
    tick(); // DEAL_DONE
    for (let i = 0; i < 3; i++) act(() => ctx.actions.stand(i));
    for (let i = 0; i < 10 && ctx.state.phase !== GamePhases.POST_ROUND; i++) tick();
    expect(ctx.state.hands).toHaveLength(3);
    expect(ctx.state.autoBar).toMatchObject({ type: "CONTINUE", ms: wait });
    advance(wait - 1);
    expect(ctx.state.phase).toBe(GamePhases.POST_ROUND);
    advance(1);
    expect(ctx.state.phase).toBe(GamePhases.END_ROUND);
  });

  it("with a delay of 0 deals right after the CONTINUE and END_ROUND steps", () => {
    shoes.push(threeRounds());
    const { ctx, player } = startAuto({ settings: { ...AUTO, autoDealDelay: 0 } });
    playOut(ctx);
    toArmed(ctx);
    expect(ctx.state).toMatchObject({ phase: GamePhases.PRE_DEAL, autoDealPending: true });
    advance(0);
    expect(ctx.state.phase).toBe(GamePhases.DEALING);
    expect(newRoundBets(player)).toHaveLength(2);
  });

  describe("with Post Round Tips the round's tip stays up about 3 s before the next deal (#256)", () => {
    // Round 1 on the results screen; `cardsAfter` is how long the results then keep the cards.
    const atResults = (strategyHelp, autoDealDelay) => {
      shoes.push(threeRounds());
      const result = startAuto({ settings: { ...AUTO, strategyHelp, autoDealDelay } });
      playOut(result.ctx);
      return result;
    };
    const cardsTakenAfter = (ctx, ms) => {
      expect(ctx.state.autoBar).toMatchObject({ type: "CONTINUE", ms }); // the Next hand key counts the same wait down
      advance(ms - 1);
      expect(ctx.state.phase).toBe(GamePhases.POST_ROUND);
      advance(1);
      expect(ctx.state.phase).toBe(GamePhases.END_ROUND);
    };

    it.each([
      [0, 3000],
      [500, 2500],
      [1000, 2000],
      [DELAY, DELAY], // the delay itself is longer than what is left of the 3 s
      [5000, 5000],
    ])("with a delay of %i ms the results wait %i ms: the deal's own delay counts towards the 3 s, and nothing is added to a longer wait", (delay, wait) => {
      cardsTakenAfter(atResults("check", delay).ctx, wait);
    });

    it.each(["off", "coach"])("with strategy help %s the results wait as before", (help) => {
      cardsTakenAfter(atResults(help, 0).ctx, 1000);
    });

    it("an ungraded round has no tip to wait for", async () => {
      // the saved strategy's list never answers
      remote.getSettings.mockResolvedValue({ v: 5, ...AUTO, strategyHelp: "check", autoDealDelay: 0, strategyId: "0f8fad5b-d9cb-469f-a165-70867728950e" });
      shoes.push(threeRounds(), threeRounds());
      const { ctx } = setup({ signedIn: true });
      await flush();
      act(() => ctx.actions.addBet(10));
      act(() => ctx.actions.deal());
      playOut(ctx);
      expect(ctx.state.lastRound).toBeNull();
      cardsTakenAfter(ctx, 1000);
    });
  });

  it("a card still in the air holds the automatic deal until it lands, plus a beat of 0.3 x the delay", () => {
    shoes.push(threeRounds());
    const { ctx } = startAuto();
    playOut(ctx);
    toArmed(ctx);
    queue.free = performance.now() + 6000; // the table is still busy
    act(() => { ctx.actions.changeSettings({ autoDealDelay: 2000 }); }); // re-arms the DEAL timer with the new delay
    expect(ctx.state.autoDealPending).toBe(true);
    advance(6000 + 600 - 1); // max(2000, 6000 + 0.3 * 2000)
    expect(ctx.state.phase).toBe(GamePhases.PRE_DEAL);
    advance(1);
    expect(ctx.state.phase).toBe(GamePhases.DEALING);
  });

  it("deals two rounds in a row (the timer re-arms each time)", () => {
    shoes.push(threeRounds());
    const { ctx, player } = startAuto();
    playOut(ctx);
    toArmed(ctx);
    advance(DELAY);
    expect(newRoundBets(player)).toHaveLength(2);
    playOut(ctx);
    expect(ctx.state.phase).toBe(GamePhases.POST_ROUND);
    toArmed(ctx);
    advance(DELAY - 1);
    expect(newRoundBets(player)).toHaveLength(2);
    advance(1);
    expect(ctx.state.phase).toBe(GamePhases.DEALING);
    expect(newRoundBets(player)).toHaveLength(3);
    expect(ctx.state.hands[0].cards.map((c) => c.rank)).toEqual(["8", "9"]); // round 3 came off the stacked shoe
  });

  it("with auto deal off, the results wait for the click and no extra timer runs", () => {
    shoes.push(threeRounds());
    const { ctx, player } = startAuto({ settings: { resetInitialBet: true } });
    playOut(ctx);
    expect(vi.getTimerCount()).toBe(0);
    advance(60_000);
    expect(ctx.state.phase).toBe(GamePhases.POST_ROUND);
    act(() => ctx.actions.continueRound());
    tick(); // END_ROUND
    expect(ctx.state).toMatchObject({ phase: GamePhases.PRE_DEAL, betCircle: 10, autoDealPending: false });
    expect(vi.getTimerCount()).toBe(0);
    advance(60_000);
    expect(ctx.state.phase).toBe(GamePhases.PRE_DEAL);
    expect(newRoundBets(player)).toHaveLength(1);
  });

  describe("an unaffordable rebet", () => {
    // $1,000 bet, lost (18 against 19): the balance is 0 at the end of the round.
    const loseBig = () => {
      shoes.push(stackedShoe(["10", "10", "8", "9", "5", "5"]));
      const result = setup({ credits: 1000 });
      act(() => result.ctx.actions.startGame());
      act(() => { result.ctx.actions.changeSettings(AUTO); });
      act(() => result.ctx.actions.addBet(1000));
      act(() => result.ctx.actions.deal());
      playOut(result.ctx);
      return result;
    };

    it("pauses with the notice, places no bet and never schedules a deal", () => {
      const { ctx, player } = loseBig();
      const before = events(player).length;
      advance(DELAY); // CONTINUE
      tick(); // END_ROUND: 0 < $1,000
      expect(ctx.state).toMatchObject({ phase: GamePhases.PRE_DEAL, betCircle: 0, autoDealPending: false, autoDealPaused: true });
      expect(ctx.state.notice).toBe("Not enough credits to rebet $1,000: auto deal paused");
      expect(vi.getTimerCount()).toBe(0);
      advance(60_000);
      expect(ctx.state.phase).toBe(GamePhases.PRE_DEAL);
      expect(events(player)).toHaveLength(before);
    });

    it("keeps the old behaviour (no notice, no pause) with auto deal off", () => {
      shoes.push(stackedShoe(["10", "10", "8", "9", "5", "5"]));
      const { ctx } = setup({ credits: 1000 });
      act(() => ctx.actions.startGame());
      act(() => { ctx.actions.changeSettings({ resetInitialBet: true }); });
      act(() => ctx.actions.addBet(1000));
      act(() => ctx.actions.deal());
      playOut(ctx);
      act(() => ctx.actions.continueRound());
      tick(); // END_ROUND
      expect(ctx.state).toMatchObject({ phase: GamePhases.PRE_DEAL, betCircle: 0, autoDealPaused: false, notice: null });
    });
  });

  describe("cancelling", () => {
    // Everything here starts from the armed deal, DELAY away.
    const armedGame = (options) => {
      shoes.push(threeRounds());
      const result = startAuto(options);
      playOut(result.ctx);
      toArmed(result.ctx);
      expect(result.ctx.state.autoDealPending).toBe(true);
      return result;
    };
    // Nothing deals, however long it waits.
    const staysUndealt = (ctx, player) => {
      expect(vi.getTimerCount()).toBe(0);
      advance(60_000);
      expect(ctx.state.phase).toBe(GamePhases.PRE_DEAL);
      expect(newRoundBets(player)).toHaveLength(1);
    };

    it("Pause cancels the pending deal; Resume re-arms it with the bet still on the table", () => {
      const { ctx, player } = armedGame();
      act(() => ctx.actions.pauseAutoDeal());
      expect(ctx.state).toMatchObject({ autoDealPaused: true, autoDealPending: false, betCircle: 10 });
      staysUndealt(ctx, player);
      act(() => ctx.actions.resumeAutoDeal());
      expect(ctx.state).toMatchObject({ autoDealPaused: false, autoDealPending: true });
      advance(DELAY);
      expect(ctx.state.phase).toBe(GamePhases.DEALING);
      expect(newRoundBets(player)).toHaveLength(2);
    });

    it("Pause on the results screen stops the chain there; Resume carries on", () => {
      shoes.push(threeRounds());
      const { ctx } = startAuto();
      playOut(ctx);
      act(() => ctx.actions.pauseAutoDeal());
      expect(vi.getTimerCount()).toBe(0);
      advance(60_000);
      expect(ctx.state.phase).toBe(GamePhases.POST_ROUND);
      act(() => ctx.actions.resumeAutoDeal());
      toArmed(ctx);
      advance(DELAY);
      expect(ctx.state.phase).toBe(GamePhases.DEALING);
    });

    it("betting or clearing cancels it, but a refused chip does not", () => {
      const first = armedGame();
      act(() => first.ctx.actions.addBet(10_000)); // more than the balance: refused
      expect(first.ctx.state.autoDealPending).toBe(true);
      act(() => first.ctx.actions.addBet(5));
      expect(first.ctx.state).toMatchObject({ betCircle: 15, autoDealPending: false });
      staysUndealt(first.ctx, first.player);
      cleanup();

      const second = armedGame();
      act(() => second.ctx.actions.clearBet());
      expect(second.ctx.state).toMatchObject({ betCircle: 0, autoDealPending: false });
      staysUndealt(second.ctx, second.player);
    });

    it("a manual Deal during the wait deals once, and no second automatic deal follows", () => {
      const { ctx, player } = armedGame();
      advance(DELAY - 1);
      act(() => ctx.actions.deal());
      expect(ctx.state.phase).toBe(GamePhases.DEALING);
      expect(newRoundBets(player)).toHaveLength(2);
      advance(1); // where the automatic deal would have fired
      advance(1000); // DEAL_DONE
      expect(ctx.state.phase).toBe(GamePhases.PLAYER_TURN);
      advance(60_000);
      expect(ctx.state.phase).toBe(GamePhases.PLAYER_TURN);
      expect(newRoundBets(player)).toHaveLength(2);
    });

    it("resetGame cancels it, and startGame leaves a started table alone", () => {
      const reset = armedGame();
      act(() => reset.ctx.actions.resetGame());
      expect(reset.ctx.state.phase).toBe(GamePhases.NONE);
      expect(vi.getTimerCount()).toBe(0);
      advance(60_000);
      expect(reset.ctx.state.phase).toBe(GamePhases.NONE);
      expect(newRoundBets(reset.player)).toHaveLength(1);
      cleanup();

      const restart = armedGame();
      act(() => restart.ctx.actions.pauseAutoDeal());
      const { betCircle, shoe } = restart.ctx.state;
      act(() => restart.ctx.actions.startGame()); // Home's Play on a live table (#196)
      expect(restart.ctx.state).toMatchObject({ phase: GamePhases.PRE_DEAL, betCircle, autoDealPending: false, autoDealPaused: true });
      expect(restart.ctx.state.shoe).toBe(shoe);
      staysUndealt(restart.ctx, restart.player);
    });

    it("unmounting cancels the timer", () => {
      const { unmount, player } = armedGame();
      expect(vi.getTimerCount()).toBe(1);
      unmount();
      expect(vi.getTimerCount()).toBe(0);
      advance(60_000);
      expect(newRoundBets(player)).toHaveLength(1);
    });

    it("turning auto deal off in settings drops the pending deal", () => {
      const { ctx, player } = armedGame();
      act(() => { ctx.actions.changeSettings({ resetInitialBet: false, autoDeal: false }); });
      expect(ctx.state.autoDealPending).toBe(false);
      staysUndealt(ctx, player);
    });
  });

  describe("leaving the game page", () => {
    it("navigating away cancels the pending deal without pausing; coming back does not deal it", () => {
      shoes.push(threeRounds());
      const { ctx, player } = startAuto();
      playOut(ctx);
      toArmed(ctx);
      advance(DELAY - 1);
      act(() => ctx.navigate("/settings"));
      expect(ctx.state).toMatchObject({ autoDealPending: false, autoDealPaused: false, betCircle: 10 });
      expect(vi.getTimerCount()).toBe(0);
      advance(60_000);
      expect(ctx.state.phase).toBe(GamePhases.PRE_DEAL);
      act(() => ctx.navigate("/game"));
      expect(ctx.state).toMatchObject({ autoDealPending: false, autoDealPaused: false });
      advance(60_000);
      expect(ctx.state.phase).toBe(GamePhases.PRE_DEAL);
      expect(newRoundBets(player)).toHaveLength(1);
      act(() => ctx.actions.deal()); // the player's own Deal still works
      expect(newRoundBets(player)).toHaveLength(2);
    });

    it("the next round is automatic again after coming back (leaving is not a pause)", () => {
      shoes.push(threeRounds());
      const { ctx, player } = startAuto();
      playOut(ctx);
      toArmed(ctx);
      act(() => ctx.navigate("/"));
      act(() => ctx.navigate("/game"));
      act(() => ctx.actions.deal());
      playOut(ctx);
      toArmed(ctx);
      advance(DELAY);
      expect(newRoundBets(player)).toHaveLength(3);
    });

    it("the results screen waits off the page and carries on when the player is back", () => {
      shoes.push(threeRounds());
      const { ctx, player } = startAuto();
      playOut(ctx);
      act(() => ctx.navigate("/settings"));
      expect(vi.getTimerCount()).toBe(0);
      advance(60_000);
      expect(ctx.state.phase).toBe(GamePhases.POST_ROUND);
      act(() => ctx.navigate("/game"));
      toArmed(ctx);
      advance(DELAY);
      expect(ctx.state.phase).toBe(GamePhases.DEALING);
      expect(newRoundBets(player)).toHaveLength(2);
    });

    it("auto deal switched on in Settings mid-round neither continues nor deals until the player is back on /game", () => {
      shoes.push(threeRounds());
      const { ctx, player } = setup();
      act(() => ctx.actions.startGame());
      act(() => ctx.actions.addBet(10));
      act(() => ctx.actions.deal());
      tick();
      act(() => ctx.navigate("/settings"));
      act(() => { ctx.actions.changeSettings(AUTO); }); // Save on the Settings page
      act(() => ctx.actions.stand(0)); // (the round itself finishes on its own timers)
      for (let i = 0; i < 6; i++) tick();
      expect(ctx.state.phase).toBe(GamePhases.POST_ROUND);
      const sent = events(player).length;
      advance(60_000);
      expect(ctx.state.phase).toBe(GamePhases.POST_ROUND);
      expect(events(player)).toHaveLength(sent);
      expect(vi.getTimerCount()).toBe(0);
      act(() => ctx.navigate("/game"));
      toArmed(ctx);
      advance(DELAY);
      expect(ctx.state.phase).toBe(GamePhases.DEALING);
      expect(newRoundBets(player)).toHaveLength(2);
    });

    it("a game first opened off the page stays quiet", () => {
      const { ctx } = setup({ path: "/settings" });
      expect(ctx.state.autoDealPending).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  describe("saved settings", () => {
    it("loads and cleans the delay and the switch on sign-in", async () => {
      remote.getSettings.mockResolvedValue({ v: 1, resetInitialBet: true, autoDeal: true, autoDealDelay: 99999 });
      const high = setup({ signedIn: true });
      await flush();
      expect(high.ctx.state.settings).toMatchObject({ autoDeal: true, autoDealDelay: 10000 });
      cleanup();
      remote.getSettings.mockResolvedValue({ v: 1, resetInitialBet: true, autoDeal: true, autoDealDelay: -5 });
      const low = setup({ signedIn: true });
      await flush();
      expect(low.ctx.state.settings.autoDealDelay).toBe(0);
      cleanup();
      remote.getSettings.mockResolvedValue({ v: 1, resetInitialBet: true, autoDeal: true, autoDealDelay: "soon" });
      const bad = setup({ signedIn: true });
      await flush();
      expect(bad.ctx.state.settings.autoDealDelay).toBe(3000);
      cleanup();
      remote.getSettings.mockResolvedValue({ v: 1, autoDeal: true }); // no Reset Bet: auto deal cannot run
      const off = setup({ signedIn: true });
      await flush();
      expect(off.ctx.state.settings.autoDeal).toBe(false);
    });

    it("saves the flat object with both new keys, and a table setting is not reset by them", async () => {
      remote.token = "token";
      const { ctx } = setup({ signedIn: true });
      await flush();
      cards.createShoe.mockClear(); // the sign-in load built its own shoe
      await act(async () => { await ctx.actions.changeSettings({ resetInitialBet: true, autoDeal: true, autoDealDelay: 500 }); });
      const saved = remote.saveSettings.mock.calls[0][0];
      expect(saved).toMatchObject({ v: 5, resetInitialBet: true, autoDeal: true, autoDealDelay: 500 });
      expect(Object.values(saved).every((v) => ["string", "number", "boolean"].includes(typeof v))).toBe(true);
      expect(cards.createShoe).not.toHaveBeenCalled();
    });
  });

  describe("the remembered look (no flash before the saved settings load)", () => {
    const html = document.documentElement;

    it("remembers the look it applies, and starts with it on the next load, signed out or not yet loaded", () => {
      const first = setup();
      act(() => { first.ctx.actions.changeSettings({ feltTheme: "red", accent: "ember", mode: "light", showTotals: false }); });
      expect(JSON.parse(localStorage.getItem("bj.look"))).toEqual({ feltTheme: "red", accent: "ember", mode: "light", showTotals: false });
      cleanup();
      const second = setup();
      expect(second.ctx.state.settings).toMatchObject({ feltTheme: "red", accent: "ember", mode: "light", showTotals: false });
      expect(html.dataset).toMatchObject({ felt: "red", accent: "ember", mode: "light" });
      expect(html.classList.contains("no-totals")).toBe(true);
    });

    it("a saved look that arrives with the settings replaces it and is remembered", async () => {
      localStorage.setItem("bj.look", JSON.stringify({ feltTheme: "red" }));
      remote.getSettings.mockResolvedValue({ v: 5, feltTheme: "blue" });
      const { ctx } = setup({ signedIn: true });
      expect(ctx.state.settings.feltTheme).toBe("red"); // the stored look until the load answers
      await flush();
      expect(ctx.state.settings.feltTheme).toBe("blue");
      expect(JSON.parse(localStorage.getItem("bj.look")).feltTheme).toBe("blue");
    });
  });

  // The next DEAL wipes a refused payout's notice, so the automatic one leaves time to read it (#207).
  describe("a refused payout holds the automatic deal for at least 4 s (#207)", () => {
    // The settle of the round just played is refused, as PlayerProvider reports it.
    const refusePayout = (player) => {
      const [event, report] = player.applyCreditEvent.mock.calls.filter(([e]) => e.kind === "settle").at(-1);
      act(() => report(event.seq, "rejected"));
    };
    // On the results screen of round 1, auto deal on.
    const atResults = (autoDealDelay) => {
      shoes.push(threeRounds());
      const result = startAuto({ settings: { ...AUTO, autoDealDelay } });
      playOut(result.ctx);
      return result;
    };
    const dealsAfterExactly = (ctx, ms) => {
      expect(ctx.state.autoBar).toMatchObject({ type: "DEAL", ms });
      advance(ms - 1);
      expect(ctx.state.phase).toBe(GamePhases.PRE_DEAL);
      advance(1);
      expect(ctx.state.phase).toBe(GamePhases.DEALING);
    };

    it.each([[0, 4000], [DELAY, 4000], [10000, 10000]])("with a delay of %i ms it waits %i ms, does not pause, and the deal clears the notice", (delay, wait) => {
      const { ctx, player } = atResults(delay);
      refusePayout(player);
      toArmed(ctx);
      expect(ctx.state).toMatchObject({ payoutNotice: "The server refused your $20 payout; it was not paid.", autoDealPaused: false, autoDealPending: true });
      dealsAfterExactly(ctx, wait);
      expect(ctx.state.payoutNotice).toBeNull();
    });

    it("the next round, with no notice, waits only its own delay again", () => {
      const { ctx, player } = atResults(DELAY);
      refusePayout(player);
      toArmed(ctx);
      advance(4000);
      playOut(ctx);
      toArmed(ctx);
      dealsAfterExactly(ctx, DELAY);
    });

    it.each([[0, 4000], [DELAY, 4000], [10000, 10000]])("a refusal part-way through a pending wait (delay %i ms) starts a wait of %i ms over", (delay, wait) => {
      const { ctx, player } = atResults(delay);
      toArmed(ctx);
      const first = ctx.state.autoBar;
      if (delay) advance(delay - 100); // nearly dealt
      refusePayout(player);
      expect(ctx.state.autoBar).not.toBe(first);
      expect(ctx.state).toMatchObject({ phase: GamePhases.PRE_DEAL, autoDealPaused: false, autoDealPending: true });
      dealsAfterExactly(ctx, wait);
    });

    it("the Deal key's own action still deals at once", () => {
      const { ctx, player } = atResults(0);
      refusePayout(player);
      toArmed(ctx);
      act(() => ctx.actions.deal());
      expect(ctx.state.phase).toBe(GamePhases.DEALING);
    });

    it("the CONTINUE step keeps its own timing, and a refusal during it does not restart it", () => {
      const { ctx, player } = atResults(0);
      advance(600);
      const bar = ctx.state.autoBar;
      refusePayout(player);
      expect(ctx.state.autoBar).toBe(bar);
      expect(bar).toMatchObject({ type: "CONTINUE", ms: 1000 });
      advance(399);
      expect(ctx.state.phase).toBe(GamePhases.POST_ROUND);
      advance(1);
      expect(ctx.state.phase).toBe(GamePhases.END_ROUND);
      tick(); // the sweep too is one Rate of Play
      expect(ctx.state.phase).toBe(GamePhases.PRE_DEAL);
    });
  });

  // The countdown bar's data (L2-4): GameProvider gives `autoBar` while the DEAL or CONTINUE step waits, with the real length of that wait.
  describe("the countdown bar's data (L2-4)", () => {
    it("is null until an automatic deal waits, then { DEAL, the wait, when it began } for the delay, and null again once it deals", () => {
      shoes.push(threeRounds());
      const { ctx } = startAuto();
      expect(ctx.state.autoBar).toBeNull();
      playOut(ctx);
      expect(ctx.state.autoBar).toMatchObject({ type: "CONTINUE", ms: DELAY }); // the cards stay for the delay too (#252)
      toArmed(ctx);
      expect(ctx.state.autoBar).toMatchObject({ type: "DEAL", ms: DELAY });
      const began = ctx.state.autoBar.at;
      expect(typeof began).toBe("number");
      advance(DELAY);
      expect(ctx.state.phase).toBe(GamePhases.DEALING);
      expect(ctx.state.autoBar).toBeNull();
    });

    it("the wait is the real one: a card still in the air makes the DEAL wait (and its bar) longer, and a restarted timer is a new bar", () => {
      shoes.push(threeRounds());
      const { ctx } = startAuto();
      playOut(ctx);
      toArmed(ctx);
      const first = ctx.state.autoBar;
      queue.free = performance.now() + 6000;
      act(() => { ctx.actions.changeSettings({ autoDealDelay: 2000 }); }); // re-arms the DEAL timer
      expect(ctx.state.autoBar).not.toBe(first);
      expect(ctx.state.autoBar.ms).toBe(6000 + 600); // max(2000, 6000 + 0.3 x 2000), as the timer itself waits
    });

    it("goes when auto deal is paused, a bet changes or the player leaves the table, and has none without auto deal", () => {
      shoes.push(threeRounds());
      const { ctx } = startAuto();
      playOut(ctx);
      toArmed(ctx);
      expect(ctx.state.autoBar).not.toBeNull();
      act(() => ctx.actions.pauseAutoDeal());
      expect(ctx.state.autoBar).toBeNull();
      act(() => ctx.actions.resumeAutoDeal());
      act(() => ctx.navigate("/settings"));
      expect(ctx.state.autoBar).toBeNull();
      shoes.push(threeRounds());
      cleanup();
      const manual = startAuto({ settings: { resetInitialBet: true } });
      playOut(manual.ctx);
      expect(manual.ctx.state.autoBar).toBeNull();
    });

    it("the step timers that are not auto deal's (the dealer, settling) have no bar", () => {
      shoes.push(threeRounds());
      const { ctx } = startAuto();
      tick(); // DEAL_DONE
      act(() => ctx.actions.stand(0));
      expect(ctx.state.phase).not.toBe(GamePhases.POST_ROUND);
      expect(ctx.state.autoBar).toBeNull();
    });
  });
});

describe("GameProvider saved table rules (#91)", () => {
  const legacy = {
    dealerHitsSoft17: false, blackjackPayout: "3:2", doubleOn: "any", doubleAfterSplit: true, resplitAces: false, hitSplitAces: false,
    noHoleCardLoss: "all", deckCount: 2, maxSplitHands: 0, insurance: false, splitDeal: "both",
  };
  const vegas = {
    dealerHitsSoft17: true, blackjackPayout: "3:2", doubleOn: "any", doubleAfterSplit: true, resplitAces: false, hitSplitAces: false,
    noHoleCardLoss: "original", deckCount: 6, maxSplitHands: 4,
  };
  const cardsIn = (ctx) => ctx.state.shoe.filter((c) => c.type === "card").length;

  it("a player who never saved ({}) signs in on Vegas, with a six-deck shoe", async () => {
    remote.getSettings.mockResolvedValue({});
    const { ctx } = setup({ signedIn: true });
    await flush();
    expect(ctx.state.settings).toMatchObject(vegas);
    expect(cards.createShoe).toHaveBeenLastCalledWith(6, true);
    act(() => ctx.actions.startGame());
    expect(cardsIn(ctx)).toBe(312);
  });

  it("a v: 4 object without the rule keys also signs in on Vegas", async () => {
    remote.getSettings.mockResolvedValue({ v: 4, playTimeout: 500 });
    const { ctx } = setup({ signedIn: true });
    await flush();
    expect(ctx.state.settings).toMatchObject({ ...vegas, playTimeout: 500 });
  });

  it("a v: 1 object loads the legacy rules, and the shoe has the legacy two decks", async () => {
    remote.getSettings.mockResolvedValue({ v: 1, playTimeout: 500 });
    const { ctx } = setup({ signedIn: true });
    await flush();
    expect(ctx.state.settings).toMatchObject({ ...legacy, playTimeout: 500 });
    expect(cards.createShoe).toHaveBeenLastCalledWith(2, true);
    act(() => ctx.actions.startGame());
    expect(cardsIn(ctx)).toBe(104);
  });

  it("a v: 1 object with its own deck count and split limit keeps them, and the shoe is that size", async () => {
    remote.getSettings.mockResolvedValue({ v: 1, deckCount: 3, maxSplitHands: 2 });
    const { ctx } = setup({ signedIn: true });
    await flush();
    expect(ctx.state.settings).toMatchObject({ ...legacy, deckCount: 3, maxSplitHands: 2 });
    expect(cards.createShoe).toHaveBeenLastCalledWith(3, true);
  });

  it("a setting change saves { v: 5, ...every setting }", async () => {
    remote.token = "token";
    remote.getSettings.mockResolvedValue({});
    const { ctx } = setup({ signedIn: true });
    await flush();
    await act(async () => { await ctx.actions.changeSetting("blackjackPayout", "6:5"); });
    const saved = remote.saveSettings.mock.calls[0][0];
    expect(saved.v).toBe(5);
    expect(Object.keys(saved).sort()).toEqual(["v", ...Object.keys(ctx.state.settings)].sort());
    expect(saved).toMatchObject({ ...vegas, blackjackPayout: "6:5" });
  });

  it("a v: 1 table that changes one setting is saved as v: 5 with its legacy rule values (no silent payout change)", async () => {
    remote.token = "token";
    remote.getSettings.mockResolvedValue({ v: 1, dealerHoleBehaviour: "drawAfter", deckCount: 3 });
    const { ctx } = setup({ signedIn: true });
    await flush();
    await act(async () => { await ctx.actions.changeSetting("playTimeout", 750); });
    const saved = remote.saveSettings.mock.calls[0][0];
    expect(saved).toMatchObject({ v: 5, ...legacy, deckCount: 3, dealerHoleBehaviour: "drawAfter", playTimeout: 750 });
    expect(saved.dealerHitsSoft17).toBe(false);
    expect(saved.noHoleCardLoss).toBe("all");
  });

  it("a rule change is a table setting: it deals a fresh shoe and resets the table", async () => {
    const { ctx } = setup();
    act(() => { ctx.actions.changeSetting("dealerHitsSoft17", false); });
    expect(ctx.state.settings.dealerHitsSoft17).toBe(false);
    expect(ctx.state.phase).toBe(GamePhases.PRE_DEAL);
    expect(cards.createShoe).toHaveBeenCalledTimes(1);
  });
});

describe("GameProvider: no save before the saved settings have loaded (#91)", () => {
  const stored = { v: 1, dealerHoleBehaviour: "drawAfter", deckCount: 3 };
  const legacyRules = { dealerHitsSoft17: false, blackjackPayout: "3:2", noHoleCardLoss: "all", maxSplitHands: 0, insurance: false, splitDeal: "both" };
  const signInOut = (ctx, player, signedIn) => (
    <MemoryRouter initialEntries={["/game"]}>
      <PlayerContext.Provider value={signedIn ? player : { player: null, getCredits: () => 0, applyCreditEvent: () => {} }}>
        <GameProvider><Probe ctx={ctx} /></GameProvider>
      </PlayerContext.Provider>
    </MemoryRouter>
  );

  it("a change made before the load returns applies here, is rejected, and never overwrites the stored table", async () => {
    remote.token = "token";
    remote.getSettings.mockReturnValue(new Promise(() => {})); // never answers
    const { ctx } = setup({ signedIn: true });
    let outcome;
    await act(async () => { outcome = await ctx.actions.changeSetting("playTimeout", 750).then(() => "saved", (e) => e.message); });
    expect(outcome).toBe("Settings have not loaded yet");
    expect(ctx.state.settings.playTimeout).toBe(750); // still applied locally
    expect(remote.saveSettings).not.toHaveBeenCalled();
    expect(remote.patchSettings).not.toHaveBeenCalled();
  });

  it("once the load resolves, the same change saves v: 5 with the loaded values, and a v: 1 table's legacy rules are written, not Vegas", async () => {
    remote.token = "token";
    let answer;
    remote.getSettings.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    const { ctx } = setup({ signedIn: true });
    await act(async () => { await ctx.actions.changeSetting("playTimeout", 750).catch(() => {}); });
    expect(remote.saveSettings).not.toHaveBeenCalled();
    expect(remote.patchSettings).not.toHaveBeenCalled();
    await act(async () => answer(stored));
    await act(async () => { await ctx.actions.changeSetting("playTimeout", 750); });
    expect(remote.saveSettings).toHaveBeenCalledTimes(1);
    expect(remote.saveSettings.mock.calls[0][0]).toMatchObject({ v: 5, ...legacyRules, deckCount: 3, dealerHoleBehaviour: "drawAfter", playTimeout: 750 });
  });

  it("a failed load keeps rejecting saves, while the change still applies here", async () => {
    remote.token = "token";
    remote.getSettings.mockRejectedValue(new Error("offline"));
    const { ctx } = setup({ signedIn: true });
    await flush();
    for (const value of [600, 700]) {
      await act(async () => { await expect(ctx.actions.changeSetting("playTimeout", value)).rejects.toThrow("Settings have not loaded yet"); });
      expect(ctx.state.settings.playTimeout).toBe(value);
    }
    expect(remote.saveSettings).not.toHaveBeenCalled();
    expect(remote.patchSettings).not.toHaveBeenCalled();
  });

  it("signing out and back in needs a second load before saves work again", async () => {
    remote.token = "token";
    remote.getSettings.mockResolvedValue(stored);
    const { ctx, player, rerender } = setup({ signedIn: true });
    await flush();
    await act(async () => { await ctx.actions.changeSetting("playTimeout", 600); });
    expect(remote.saveSettings).toHaveBeenCalledTimes(1);

    rerender(signInOut(ctx, player, false));
    let second;
    remote.getSettings.mockReturnValue(new Promise((resolve) => { second = resolve; }));
    rerender(signInOut(ctx, player, true));
    await act(async () => { await expect(ctx.actions.changeSetting("playTimeout", 700)).rejects.toThrow("Settings have not loaded yet"); });
    expect(remote.saveSettings).toHaveBeenCalledTimes(1);
    expect(remote.getSettings).toHaveBeenCalledTimes(3); // the load, the re-read before the whole write, the second sign-in's load
    remote.getSettings.mockResolvedValue(stored);
    await act(async () => second(stored));
    await act(async () => { await ctx.actions.changeSetting("playTimeout", 700); });
    expect(remote.saveSettings).toHaveBeenCalledTimes(2);
  });

  it("signed out (no token) resolves with no save, loaded or not", async () => {
    const { ctx } = setup();
    await act(async () => { await expect(ctx.actions.changeSetting("playTimeout", 500)).resolves.toBeUndefined(); });
    expect(ctx.state.settings.playTimeout).toBe(500);
    expect(remote.saveSettings).not.toHaveBeenCalled();
    expect(remote.patchSettings).not.toHaveBeenCalled();
  });
});

// Two saves on the way at once could land in either order and the older one would win.
describe("GameProvider: one settings save at a time (#238 S1)", () => {
  // patchSettings answers by hand: sent[i] is { body, resolve, reject }, in the order they went out. The account is current (v: 5), so no save is a PUT.
  let sent;
  beforeEach(() => {
    sent = [];
    remote.token = "token";
    remote.getSettings.mockResolvedValue({ v: 5 });
    remote.patchSettings.mockImplementation((body) => new Promise((resolve, reject) => { sent.push({ body, resolve, reject }); }));
  });
  const ready = async () => {
    const view = setup({ signedIn: true });
    await flush();
    return view;
  };
  const change = (ctx, values) => {
    const outcome = {};
    act(() => { ctx.actions.changeSettings(values).then((v) => { outcome.is = v === false ? "dropped" : "saved"; }, (e) => { outcome.is = e.message; }); });
    return outcome;
  };
  const answer = (i, how, value) => act(async () => { sent[i][how](value); });

  it("sends the first at once and holds the rest: then one save, of their keys merged, and every promise settles with it", async () => {
    const { ctx } = await ready();
    const first = change(ctx, { strategyHelp: "coach" });
    expect(sent.map((s) => s.body.strategyHelp)).toEqual(["coach"]);
    const second = change(ctx, { strategyHelp: "check" });
    const third = change(ctx, { playTimeout: 500 });
    expect(sent).toHaveLength(1);
    await answer(0, "resolve");
    expect([first.is, second.is, third.is]).toEqual(["saved", undefined, undefined]);
    expect(sent.map((s) => s.body).slice(1)).toEqual([{ strategyHelp: "check", playTimeout: 500 }]);
    await answer(1, "resolve");
    expect([second.is, third.is]).toEqual(["saved", "saved"]);
    change(ctx, { playTimeout: 250 }); // the line is clear again
    expect(sent).toHaveLength(3);
  });

  it("two changes in one tick are both in what is saved", async () => {
    const { ctx } = await ready();
    act(() => { ctx.actions.changeSetting("playTimeout", 500); ctx.actions.changeSetting("handSpots", 2); });
    await answer(0, "resolve");
    expect(sent.map((s) => s.body)).toEqual([{ playTimeout: 500 }, { handSpots: 2 }]);
    expect(ctx.state.settings).toMatchObject({ playTimeout: 500, handSpots: 2 });
  });

  it.each([["resolve", "saved"], ["reject", "offline"]])("a save that fails while a newer one waits ends as the newer one does (%s)", async (how, outcome) => {
    const { ctx } = await ready();
    const first = change(ctx, { playTimeout: 500 });
    const second = change(ctx, { playTimeout: 250 });
    await answer(0, "reject", new Error("timed out"));
    expect([first.is, sent.length]).toEqual([undefined, 2]);
    await answer(1, how, new Error("offline"));
    expect([first.is, second.is]).toEqual([outcome, outcome]);
  });

  it("a save that fails with none waiting fails", async () => {
    const { ctx } = await ready();
    const only = change(ctx, { playTimeout: 500 });
    await answer(0, "reject", new Error("offline"));
    expect([only.is, sent.length]).toEqual(["offline", 1]);
  });

  it("the queue outlives a change of the shoe's size, which rebuilds the actions", async () => {
    const { ctx } = await ready();
    change(ctx, { deckCount: 8 });
    change(ctx, { playTimeout: 500 });
    expect(sent).toHaveLength(1);
  });

  const signOut = (ctx, player, rerender, signedIn = false) => rerender(
    <MemoryRouter initialEntries={["/game"]}>
      <PlayerContext.Provider value={signedIn ? player : { player: null, getCredits: () => 0, applyCreditEvent: () => {} }}>
        <GameProvider><Probe ctx={ctx} /></GameProvider>
      </PlayerContext.Provider>
    </MemoryRouter>);

  it.each(["resolve", "reject"])("a waiting save is dropped at sign-out, never sent for the next account, and its promise still settles (the first one: %s)", async (how) => {
    const { ctx, player, rerender } = await ready();
    change(ctx, { playTimeout: 500 });
    const waiting = change(ctx, { playTimeout: 250 });
    signOut(ctx, player, rerender);
    await flush();
    signOut(ctx, player, rerender, true); // the next account
    await flush();
    const next = change(ctx, { playTimeout: 750 }); // which does not wait for the last one's save
    expect(sent.map((s) => s.body.playTimeout)).toEqual([500, 750]);
    await answer(0, how, new Error("offline"));
    expect(waiting.is).toBe("dropped");
    await answer(1, "resolve");
    expect([next.is, sent.length]).toEqual(["saved", 2]);
  });

  // #256: without a token the save still goes out, so that its 401 signs out; "Saved" is never claimed for nothing sent.
  it("signed in with the token gone, a save is sent and fails as the server says", async () => {
    const { ctx } = await ready();
    remote.token = null;
    const only = change(ctx, { playTimeout: 500 });
    expect(sent.map((s) => s.body.playTimeout)).toEqual([500]);
    await answer(0, "reject", new Error("Unauthorized"));
    expect(only.is).toBe("Unauthorized");
  });

  it("a queued save that follows a good one is sent with the token gone too", async () => {
    const { ctx } = await ready();
    const first = change(ctx, { playTimeout: 500 });
    const second = change(ctx, { playTimeout: 250 });
    remote.token = null;
    await answer(0, "resolve");
    expect(sent.map((s) => s.body.playTimeout)).toEqual([500, 250]);
    await answer(1, "reject", new Error("Unauthorized"));
    expect([first.is, second.is]).toEqual(["saved", "Unauthorized"]);
  });

  describe("the leave-page warning while a save is unsent or unanswered (#256)", () => {
    const asks = () => { const e = new Event("beforeunload", { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; };

    it.each(["resolve", "reject"])("is on from the change to the answer (%s), and off before any", async (how) => {
      const { ctx } = await ready();
      expect(asks()).toBe(false);
      change(ctx, { playTimeout: 500 });
      expect(asks()).toBe(true);
      await answer(0, how, new Error("offline"));
      expect(asks()).toBe(false);
    });

    it("stays until the queued save is answered too", async () => {
      const { ctx } = await ready();
      change(ctx, { playTimeout: 500 });
      change(ctx, { playTimeout: 250 });
      change(ctx, { playTimeout: 750 });
      await answer(0, "resolve");
      expect(asks()).toBe(true);
      await answer(1, "resolve");
      expect(asks()).toBe(false);
    });

    it("goes when the waiting save is dropped after a 401", async () => {
      const { ctx } = await ready();
      change(ctx, { playTimeout: 500 });
      const waiting = change(ctx, { playTimeout: 250 });
      expect(asks()).toBe(true);
      remote.token = null;
      await answer(0, "reject", new Error("Unauthorized"));
      expect([waiting.is, asks()]).toEqual(["dropped", false]);
    });

    it("goes when a sign-out drops the waiting save and the one in flight is answered", async () => {
      const { ctx, player, rerender } = await ready();
      change(ctx, { playTimeout: 500 });
      change(ctx, { playTimeout: 250 });
      signOut(ctx, player, rerender);
      await flush();
      expect(asks()).toBe(true); // the one in flight has no answer yet
      await answer(0, "resolve");
      expect(asks()).toBe(false);
    });

    it("goes with the provider", async () => {
      const { ctx, unmount } = await ready();
      change(ctx, { playTimeout: 500 });
      expect(asks()).toBe(true);
      unmount();
      expect(asks()).toBe(false);
    });

    it("is not there for a guest", () => {
      const { ctx } = setup();
      change(ctx, { playTimeout: 500 });
      expect(asks()).toBe(false);
    });

    // Its own listener: ending one warning must not end the other's.
    it("and the round-in-play warning do not take each other away", async () => {
      const { ctx } = await ready();
      shoes.push(stackedShoe(["10", "10", "9", "6", "K"]));
      act(() => ctx.actions.resetGame(GamePhases.PRE_DEAL));
      change(ctx, { playTimeout: 500 });
      act(() => ctx.actions.addBet(10));
      act(() => ctx.actions.deal());
      await answer(0, "resolve");
      expect(asks()).toBe(true); // the round
      change(ctx, { strategyHelp: "coach" });
      act(() => ctx.actions.resetGame(GamePhases.PRE_DEAL));
      expect(asks()).toBe(true); // the save
      await answer(1, "resolve");
      expect(asks()).toBe(false);
    });
  });

  it("a 401 on the save in flight signs out: the waiting one is not sent without a token", async () => {
    const { ctx } = await ready();
    const first = change(ctx, { playTimeout: 500 });
    const waiting = change(ctx, { playTimeout: 250 });
    remote.token = null; // api.js clears it before the answer arrives here
    await answer(0, "reject", new Error("Unauthorized"));
    expect([first.is, waiting.is, sent.length]).toEqual(["dropped", "dropped", 1]);
  });

  it("a table rule saved while the results show: one settle, under the old rules, and one save (with S3)", async () => {
    const { ctx, player } = await ready();
    shoes.push(stackedShoe(["10", "10", "9", "6", "K"]));
    act(() => ctx.actions.resetGame(GamePhases.PRE_DEAL));
    act(() => ctx.actions.addBet(10));
    act(() => ctx.actions.deal());
    tick();
    act(() => ctx.actions.stand(0));
    while (ctx.state.phase !== GamePhases.RESULTS) tick();
    change(ctx, { blackjackPayout: "6:5" });
    for (let i = 0; i < 5; i++) tick();
    await answer(0, "resolve");
    const settles = player.applyCreditEvent.mock.calls.map(([e]) => e).filter((e) => e.kind === "settle");
    expect(settles).toEqual([expect.objectContaining({ amount: 20, round: expect.objectContaining({ preset: "Vegas" }) })]);
    expect(sent.map((s) => s.body)).toEqual([{ blackjackPayout: "6:5" }]);
    expect(ctx.state).toMatchObject({ phase: GamePhases.PRE_DEAL, settings: { blackjackPayout: "6:5" } });
  });
});

// A save carries only what changed, so what another tab or device saved meanwhile stays.
describe("GameProvider: a settings save sends only the changed keys (#256)", () => {
  beforeEach(() => { remote.token = "token"; });
  const signedIn = async (account) => {
    remote.getSettings.mockResolvedValue(account);
    const view = setup({ signedIn: true });
    await flush();
    return view;
  };
  const change = (ctx, values) => {
    const outcome = {};
    act(() => { ctx.actions.changeSettings(values).then((v) => { outcome.is = v === false ? "dropped" : "saved"; }, (e) => { outcome.is = e.message; }); });
    return outcome;
  };
  const manual = (mock) => {
    const sent = [];
    mock.mockImplementation((body) => new Promise((resolve, reject) => { sent.push({ body, resolve, reject }); }));
    return sent;
  };
  const asks = () => { const e = new Event("beforeunload", { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; };
  const signOut = (view) => view.rerender(
    <MemoryRouter initialEntries={["/game"]}>
      <PlayerContext.Provider value={{ player: null, getCredits: () => 0, applyCreditEvent: () => {} }}>
        <GameProvider><Probe ctx={view.ctx} /></GameProvider>
      </PlayerContext.Provider>
    </MemoryRouter>);

  it("an account at an older version is read again, then written whole with v; after that only changed keys go", async () => {
    const { ctx } = await signedIn({ v: 4, playTimeout: 500 });
    change(ctx, { handSpots: 2 });
    await flush();
    expect(remote.getSettings.mock.calls).toEqual([[], [90_000]]); // the read again waits out a cold start
    expect(remote.saveSettings.mock.calls).toEqual([[{ ...ctx.state.settings, v: 5 }]]);
    expect(remote.patchSettings).not.toHaveBeenCalled();
    change(ctx, { playTimeout: 750 });
    await flush();
    expect(remote.patchSettings.mock.calls).toEqual([[{ playTimeout: 750 }]]);
    expect(remote.getSettings).toHaveBeenCalledTimes(2);
  });

  it("if another tab has written it whole meanwhile, only the changed keys are sent", async () => {
    const { ctx } = await signedIn({ v: 4 });
    remote.getSettings.mockResolvedValue({ v: 5, feltTheme: "red" }); // the other tab's
    const outcome = change(ctx, { handSpots: 2 });
    await flush();
    expect(outcome.is).toBe("saved");
    expect(remote.patchSettings.mock.calls).toEqual([[{ handSpots: 2 }]]);
    expect(remote.saveSettings).not.toHaveBeenCalled();
    expect(ctx.state.savedSettings).toMatchObject({ handSpots: 2, feltTheme: "green" }); // claims what this tab sent, not what it did not read in
    change(ctx, { playTimeout: 500 });
    await flush();
    expect(remote.getSettings).toHaveBeenCalledTimes(2); // not read again
  });

  it("the account is said to hold a key only once its own save is accepted", async () => {
    const { ctx } = await signedIn({ v: 5 });
    const sent = manual(remote.patchSettings);
    change(ctx, { handSpots: 2 });
    change(ctx, { playTimeout: 750 });
    expect(ctx.state.savedSettings).toMatchObject({ handSpots: 1, playTimeout: 1000 });
    await act(async () => sent[0].resolve(null));
    expect(ctx.state.savedSettings).toMatchObject({ handSpots: 2, playTimeout: 1000 });
    await act(async () => sent[1].reject(new Error("offline")));
    expect(ctx.state.savedSettings).toMatchObject({ handSpots: 2, playTimeout: 1000 });
  });

  it("a failed save's keys go with the next one, newer values winning", async () => {
    const { ctx } = await signedIn({ v: 5 });
    remote.patchSettings.mockRejectedValueOnce(new Error("offline"));
    const first = change(ctx, { playTimeout: 500, handSpots: 2 });
    await flush();
    expect(first.is).toBe("offline");
    change(ctx, { playTimeout: 250 });
    await flush();
    expect(remote.patchSettings.mock.calls[1]).toEqual([{ playTimeout: 250, handSpots: 2 }]);
    expect(ctx.state.savedSettings).toMatchObject({ playTimeout: 250, handSpots: 2 });
    change(ctx, { mode: "light" });
    await flush();
    expect(remote.patchSettings.mock.calls[2]).toEqual([{ mode: "light" }]); // accepted ones are not sent again
  });

  it("a save already waiting takes the keys of the one that failed ahead of it", async () => {
    const { ctx } = await signedIn({ v: 5 });
    const sent = manual(remote.patchSettings);
    change(ctx, { playTimeout: 500, handSpots: 2 });
    change(ctx, { playTimeout: 250 });
    await act(async () => sent[0].reject(new Error("offline")));
    expect(sent[1].body).toEqual({ playTimeout: 250, handSpots: 2 });
  });

  it("a read again that fails fails the save, and its keys go with the next one", async () => {
    const { ctx } = await signedIn({});
    remote.getSettings.mockRejectedValueOnce(new Error("offline"));
    const first = change(ctx, { handSpots: 2 });
    await flush();
    expect(first.is).toBe("offline");
    expect(remote.saveSettings).not.toHaveBeenCalled(); // never written whole on a guess
    expect(remote.patchSettings).not.toHaveBeenCalled();
    expect(asks()).toBe(false);
    remote.getSettings.mockResolvedValue({ v: 5 });
    change(ctx, { playTimeout: 750 });
    await flush();
    expect(remote.patchSettings.mock.calls).toEqual([[{ handSpots: 2, playTimeout: 750 }]]);
  });

  it("a whole write that fails is tried whole again, after reading again", async () => {
    const { ctx } = await signedIn({});
    remote.saveSettings.mockRejectedValueOnce(new Error("offline"));
    change(ctx, { handSpots: 2 });
    await flush();
    change(ctx, { playTimeout: 750 });
    await flush();
    expect(remote.getSettings).toHaveBeenCalledTimes(3);
    expect(remote.saveSettings.mock.calls[1]).toEqual([expect.objectContaining({ v: 5, handSpots: 2, playTimeout: 750 })]);
    expect(remote.patchSettings).not.toHaveBeenCalled();
  });

  it("a change made while the account is read again waits, then goes by itself", async () => {
    const { ctx } = await signedIn({});
    let answer;
    remote.getSettings.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    const first = change(ctx, { handSpots: 2 });
    const second = change(ctx, { playTimeout: 750 });
    await act(async () => answer({}));
    await flush();
    expect(remote.saveSettings.mock.calls).toEqual([[expect.objectContaining({ v: 5, handSpots: 2, playTimeout: 1000 })]]);
    expect(remote.patchSettings.mock.calls).toEqual([[{ playTimeout: 750 }]]);
    expect([first.is, second.is]).toEqual(["saved", "saved"]);
  });

  it.each([
    ["a sign-out", (view) => signOut(view)],
    ["a 401 that has cleared the token", () => { remote.token = null; }],
  ])("%s while the account is read again sends nothing, and the save is dropped", async (_, leave) => {
    const view = await signedIn({});
    let answer;
    remote.getSettings.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    const outcome = change(view.ctx, { handSpots: 2 });
    expect(asks()).toBe(true);
    leave(view);
    await act(async () => answer({}));
    await flush();
    expect(outcome.is).toBe("dropped");
    expect(remote.saveSettings).not.toHaveBeenCalled();
    expect(remote.patchSettings).not.toHaveBeenCalled();
    expect(asks()).toBe(false);
  });
});

// Until the player's own list arrives, a saved id has no record: playing it as Basic would show wrong tips and store wrong grades.
describe("GameProvider: a chosen strategy or betting plan that has not loaded (#238 S7)", () => {
  const ID = "0f8fad5b-d9cb-469f-a165-70867728950e";
  const MINE = { id: ID, name: "Mine", chart: "S".repeat(340), deviations: false, betRamp: "10:1,1,1,1,1", countRules: null }; // always stands
  const PLAN = { id: ID, name: "Plan", unit: 40, maxBet: 400, steps: "1,2", onWin: "first", onLoss: "next", atEnd: "first", count: null };
  const tip = (ctx) => tipFor(ctx.state, { credits: 1000, busy: false });
  const settled = (player) => player.applyCreditEvent.mock.calls.map(([e]) => e).filter((e) => e.kind === "settle");

  async function table(settings) {
    remote.getSettings.mockResolvedValue({ v: 5, strategyHelp: "coach", ...settings });
    const view = setup({ signedIn: true, credits: 1000 });
    await flush();
    expect(view.ctx.state.phase).toBe(GamePhases.PRE_DEAL);
    return view;
  }
  // 10 and 2 against a 10 (Basic hits, MINE stands), up to the player's turn.
  const deal = (ctx) => {
    if (ctx.state.phase === GamePhases.POST_ROUND) { act(() => ctx.actions.continueRound()); tick(); }
    shoes.push(stackedShoe(["10", "10", "2", "6", "K", "5"]));
    act(() => ctx.actions.resetGame(GamePhases.PRE_DEAL));
    act(() => ctx.actions.addBet(10));
    act(() => ctx.actions.deal());
    tick();
    expect(ctx.state.phase).toBe(GamePhases.PLAYER_TURN);
  };
  const stand = (ctx) => {
    act(() => ctx.actions.stand(0));
    while (ctx.state.phase !== GamePhases.POST_ROUND) tick();
  };

  it.each([
    ["still loading", () => new Promise(() => {})],
    ["failing", () => Promise.reject(new Error("offline"))],
  ])("%s: no tip, no suggested bet and no post-round line; the round is paid and stored with nothing graded", async (_, list) => {
    remote.getStrategies.mockImplementation(list);
    const { ctx, player } = await table({ strategyId: ID });
    expect(tip(ctx)).toEqual({ text: "", rec: [] });
    deal(ctx);
    expect(tip(ctx)).toEqual({ text: "", rec: [] });
    stand(ctx);
    expect(settled(player)).toEqual([expect.objectContaining({ amount: 20, round: expect.objectContaining({ decisions: 0, misses: 0, wins: 1 }) })]);
    expect(settled(player)[0].round.detail.hands[0].d).toEqual([]);
    expect(settled(player)[0].round).not.toHaveProperty("mistakeCost"); // unknown, which is not 0
    expect(ctx.state.session).toMatchObject({ rounds: 1, wins: 1, net: 10, decisions: 0, misses: 0 });
    expect(tip(ctx).text).toBe("");
  });

  it("a list that arrives mid-round leaves that round without tips or grades; the next one has both", async () => {
    let answer;
    remote.getStrategies.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    const { ctx, player } = await table({ strategyId: ID });
    deal(ctx);
    await act(async () => answer([MINE]));
    expect(ctx.state.strategy).toBe(MINE);
    expect(tip(ctx)).toEqual({ text: "", rec: [] });
    stand(ctx);
    expect(settled(player)[0].round).toMatchObject({ decisions: 0, misses: 0 });
    expect(tip(ctx).text).toBe("");
    deal(ctx);
    stand(ctx);
    expect(settled(player)[1].round).toMatchObject({ decisions: 1, misses: 0 });
    expect(ctx.state.session).toMatchObject({ rounds: 2, decisions: 1, misses: 0 });
    expect(tip(ctx).text).not.toBe("");
  });

  it("switching mid-round applies from the next deal: the round is tipped and graded by the one it was dealt with", async () => {
    const { ctx, player } = await table({ strategyId: "basic" });
    deal(ctx);
    expect(tip(ctx).rec).toEqual(["hit"]);
    act(() => { ctx.actions.changeSetting("strategyId", ID); });
    expect(tip(ctx).rec).toEqual(["hit"]);
    stand(ctx);
    expect(settled(player)).toEqual([expect.objectContaining({ amount: 20, round: expect.objectContaining({ decisions: 1, misses: 1 }) })]);
    deal(ctx);
    expect(tip(ctx)).toEqual({ text: "", rec: [] });
    stand(ctx);
    expect(settled(player)[1].round).toMatchObject({ decisions: 0 });
  });

  it("the session figures, the round kept for the after-round tip and the next deal follow the same lock (#256)", async () => {
    remote.getStrategies.mockResolvedValue([MINE]);
    const { ctx } = await table({ strategyId: ID });
    deal(ctx); // MINE stands on this 12; Basic hits
    expect(tip(ctx).rec).toEqual(["stand"]);
    act(() => { ctx.actions.changeSetting("strategyId", "basic"); });
    stand(ctx);
    expect(ctx.state.strategy).toBe(STRATEGIES.basic); // chosen, not yet in force
    expect(ctx.state.session).toMatchObject({ decisions: 1, misses: 0 });
    expect(ctx.state.lastRound.strategy).toBe(MINE);
    deal(ctx);
    expect(tip(ctx).rec).toEqual(["hit"]);
    stand(ctx);
    expect(ctx.state.session).toMatchObject({ decisions: 2, misses: 1 });
  });

  it("a list without it plays Basic, as before", async () => {
    remote.getStrategies.mockResolvedValue([]);
    const { ctx } = await table({ strategyId: ID });
    expect(ctx.state.strategy).toBe(STRATEGIES.basic);
  });

  it("a betting plan: nothing is suggested, not even the strategy's own bet, until it arrives", async () => {
    let answer;
    remote.getBettingStrategies.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    const { ctx } = await table({ strategyId: "basic-dev", bettingId: ID });
    expect(tip(ctx).text).toBe("");
    deal(ctx);
    stand(ctx); // a round settled meanwhile moves no step
    act(() => ctx.actions.continueRound());
    tick();
    expect(tip(ctx).text).not.toContain("Suggested");
    await act(async () => answer([PLAN]));
    expect(tip(ctx).text).toContain("Suggested bet $40");
  });

  it("a preset plan needs no list: it suggests its bet while the strategies load", async () => {
    const { ctx } = await table({ strategyId: ID, bettingId: "martingale" });
    expect(tip(ctx).text).toBe("Suggested bet $10"); // 1% of the 1,000 balance (#260)
  });
});

describe("GameProvider surrender (#91)", () => {
  it("surrender(handIdx) gives up the hand: half the bet comes back in the one settle, and the dealer takes no card", () => {
    shoes.push(stackedShoe(["10", "6", "6", "K", "2"])); // Vegas: late surrender, the dealer peeks, 6 + K = 16
    const { ctx, player } = setup();
    act(() => ctx.actions.startGame());
    act(() => ctx.actions.addBet(10));
    act(() => ctx.actions.deal());
    tick();
    expect(ctx.state.phase).toBe(GamePhases.PLAYER_TURN);
    act(() => { ctx.actions.surrender(0); });
    expect(ctx.state.hands[0]).toMatchObject({ surrendered: true, result: "Surrendered" });
    expect(ctx.state.phase).toBe(GamePhases.DEALER_TURN);
    for (let i = 0; i < 8 && ctx.state.phase !== GamePhases.POST_ROUND; i++) tick();
    expect(ctx.state.phase).toBe(GamePhases.POST_ROUND);
    expect(ctx.state.dealer.cards).toHaveLength(2);
    expect(events(player)).toEqual([{ kind: "local", amount: -10 }, { kind: "bet", amount: 10, newRound: true, alreadyDeducted: true, handTag: null }, { kind: "settle", amount: 5 }]);
  });

  it("an ignored surrender (setting none) changes nothing", () => {
    shoes.push(stackedShoe(["10", "6", "6", "K", "2"]));
    const { ctx } = setup();
    act(() => ctx.actions.startGame());
    act(() => { ctx.actions.changeSetting("surrender", "none"); });
    shoes.push(stackedShoe(["10", "6", "6", "K", "2"]));
    act(() => ctx.actions.startGame());
    act(() => ctx.actions.addBet(10));
    act(() => ctx.actions.deal());
    tick();
    const before = ctx.state;
    act(() => { ctx.actions.surrender(0); });
    expect(ctx.state).toBe(before);
  });

  it("saves surrender in the version 5 object, and a change deals a new shoe like any table rule", async () => {
    remote.token = "token";
    const { ctx } = setup({ signedIn: true });
    await flush();
    cards.createShoe.mockClear();
    await act(async () => { await ctx.actions.changeSetting("surrender", "early"); });
    expect(remote.saveSettings).toHaveBeenCalledWith({ v: 5, ...ctx.state.settings });
    expect(remote.saveSettings.mock.calls[0][0]).toMatchObject({ v: 5, surrender: "early" });
    expect(cards.createShoe).toHaveBeenCalledTimes(1);
  });

  it("loads a saved version 2 object (no surrender key) as none, and a version 3 one as saved", async () => {
    remote.getSettings.mockResolvedValue({ v: 2, dealerHitsSoft17: true, deckCount: 6 });
    const { ctx } = setup({ signedIn: true });
    await flush();
    expect(ctx.state.settings.surrender).toBe("none");
    remote.getSettings.mockResolvedValue({ v: 3, surrender: "earlyNoAce" });
    const second = setup({ signedIn: true });
    await flush();
    expect(second.ctx.state.settings.surrender).toBe("earlyNoAce");
  });
});

describe("GameProvider offers (#91)", () => {
  const { OFFERS, PEEK, PLAYER_TURN, POST_ROUND } = GamePhases;
  // Vegas: the dealer peeks and insurance is on. Player 10-6 against an ace; the hole card is `hole`; a 9 behind it.
  const aceUp = (hole = "K") => stackedShoe(["10", "A", "6", hole, "9", "9"]);
  const toOffers = (options, hole) => {
    shoes.push(aceUp(hole));
    const result = setup(options);
    act(() => result.ctx.actions.startGame());
    act(() => result.ctx.actions.addBet(10));
    act(() => result.ctx.actions.deal());
    tick(); // DEAL_DONE
    return result;
  };
  const bets = (player) => events(player).filter((e) => e.kind === "bet");

  it("deal passes the balance after the bet: the insurance is offered only when half the bet is left", () => {
    const poor = toOffers({ credits: 14 }); // 4 left
    expect(poor.ctx.state.phase).not.toBe(OFFERS);
    expect(poor.ctx.state.offers).toBeNull();
    cleanup();
    const exact = toOffers({ credits: 15 }); // 5 left
    expect(exact.ctx.state.phase).toBe(OFFERS);
  });

  it("stops at OFFERS and stays there however long it takes: no timer, no decline, no deal", () => {
    const { ctx, player } = toOffers();
    expect(ctx.state).toMatchObject({ phase: OFFERS, offers: { insurance: true, peek: true } });
    expect(vi.getTimerCount()).toBe(0);
    const logged = player.applyCreditEvent.mock.calls.length;
    act(() => { vi.advanceTimersByTime(10 * 60 * 1000); });
    expect(ctx.state.phase).toBe(OFFERS);
    expect(player.applyCreditEvent).toHaveBeenCalledTimes(logged);
  });

  it("auto deal waits at the offers: it neither declines nor pauses, and the round carries on after the player answers", () => {
    shoes.push(aceUp("5"));
    const { ctx } = setup();
    act(() => ctx.actions.startGame());
    act(() => { ctx.actions.changeSettings({ resetInitialBet: true, autoDeal: true, autoDealDelay: 500 }); });
    act(() => ctx.actions.addBet(10));
    act(() => ctx.actions.deal());
    tick();
    expect(ctx.state.phase).toBe(OFFERS);
    act(() => { vi.advanceTimersByTime(60_000); });
    expect(ctx.state).toMatchObject({ phase: OFFERS, autoDealPaused: false, autoDealPending: false });
    act(() => { ctx.actions.declineOffers(); });
    expect(ctx.state.phase).toBe(PEEK);
    tick();
    expect(ctx.state.phase).toBe(PLAYER_TURN);
  });

  it("takeInsurance books half the bet as a ledger bet (newRound false, tagged side insurance) and the peek follows on its own timer", () => {
    const { ctx, player } = toOffers();
    act(() => { ctx.actions.takeInsurance(); });
    expect(ctx.state.hands[0].insurance).toBe(5);
    expect(ctx.state.phase).toBe(PEEK);
    expect(bets(player).at(-1)).toEqual({ kind: "bet", amount: 5, newRound: false, alreadyDeducted: false, handTag: ctx.state.hands[0].tag, side: "insurance" });
    expect(player.getCredits()).toBe(85); // 100 - 10 - 5
    expect(vi.getTimerCount()).toBe(1);
    tick();
    expect(ctx.state.phase).toBe(GamePhases.DEALER_TURN); // the hole card was a king
    expect(ctx.state.dealer.isBlackjack).toBe(true);
  });

  it("takeInsurance sends the current balance: one that fell below the stake since the deal is refused by the reducer", () => {
    const { ctx, player } = toOffers();
    player.getCredits.mockReturnValue(4);
    const before = ctx.state;
    act(() => { ctx.actions.takeInsurance(); });
    expect(ctx.state).toBe(before);
    expect(bets(player)).toHaveLength(1);
  });

  it("evenMoney pays the blackjack 1:1 with no ledger bet, whatever the dealer's hole card", () => {
    shoes.push(stackedShoe(["A", "A", "K", "K", "9", "9"]));
    const { ctx, player } = setup();
    act(() => ctx.actions.startGame());
    act(() => ctx.actions.addBet(10));
    act(() => ctx.actions.deal());
    tick();
    expect(ctx.state.offers).toMatchObject({ evenMoney: true });
    act(() => { ctx.actions.evenMoney(); });
    expect(ctx.state.hands[0]).toMatchObject({ evenMoney: true, result: "Win" });
    expect(bets(player)).toHaveLength(1);
    for (let i = 0; i < 6 && ctx.state.phase !== POST_ROUND; i++) tick();
    expect(ctx.state.phase).toBe(POST_ROUND);
    expect(events(player).filter((e) => e.kind === "settle")).toEqual([{ kind: "settle", amount: 20 }]); // the dealer's blackjack does not push it
  });

  it("a whole insured round against a dealer blackjack: one bet, one insurance bet, one settle of 15, each event applied once", () => {
    const { ctx, player } = toOffers();
    act(() => { ctx.actions.takeInsurance(); });
    for (let i = 0; i < 8 && ctx.state.phase !== POST_ROUND; i++) tick();
    expect(ctx.state.phase).toBe(POST_ROUND);
    expect(events(player).map((e) => [e.kind, e.amount, e.side])).toEqual([["local", -10, undefined], ["bet", 10, undefined], ["bet", 5, "insurance"], ["settle", 15, undefined]]);
    expect(ctx.state.hands[0]).toMatchObject({ insurancePayout: 15, payout: 15 });
    expect(player.getCredits()).toBe(100); // net 0: the insurance paid for the hand
  });

  it("a refused insurance bet voids only the insurance: notice, the hand keeps its stake, and the settle carries no insurance", () => {
    const { ctx, player } = toOffers({ answer: (event) => (event.side === "insurance" ? "rejected" : "confirmed") });
    act(() => { ctx.actions.takeInsurance(); });
    expect(ctx.state.hands[0]).toMatchObject({ insurance: 0, bet: 10 });
    expect(ctx.state.notice).toMatch(/insurance bet/);
    for (let i = 0; i < 8 && ctx.state.phase !== POST_ROUND; i++) tick();
    expect(events(player).filter((e) => e.kind === "settle")).toEqual([{ kind: "settle", amount: 0 }]);
  });

  it("settling waits for an insurance bet the server has not answered, then sends the settle with the insurance in it", () => {
    const { ctx, player } = toOffers({ answer: null });
    player.reports[ctx.state.pendingBets[0].seq]("confirmed"); // the opening bet
    act(() => { ctx.actions.takeInsurance(); });
    for (let i = 0; i < 8; i++) tick();
    expect(ctx.state.phase).toBe(GamePhases.SETTLING_HANDS);
    expect(ctx.state.pendingBets.map((b) => b.side)).toEqual(["insurance"]);
    expect(events(player).some((e) => e.kind === "settle")).toBe(false);
    player.reports[ctx.state.pendingBets[0].seq]("confirmed");
    for (let i = 0; i < 4 && ctx.state.phase !== POST_ROUND; i++) tick();
    expect(events(player).at(-1)).toEqual({ kind: "settle", amount: 15 });
  });

  it("early surrender at the offers goes through surrender(0): half the bet in the one settle, kept against a dealer blackjack", () => {
    const { ctx, player } = setup();
    act(() => ctx.actions.startGame());
    shoes.push(stackedShoe(["10", "K", "6", "A", "9", "9"])); // for the round: the settings change deals it
    act(() => { ctx.actions.changeSettings({ surrender: "early", insurance: false }); });
    act(() => ctx.actions.addBet(10));
    act(() => ctx.actions.deal());
    tick();
    expect(ctx.state.offers).toMatchObject({ surrender: true });
    act(() => { ctx.actions.surrender(0); });
    for (let i = 0; i < 8 && ctx.state.phase !== POST_ROUND; i++) tick();
    expect(ctx.state.dealer.isBlackjack).toBe(true);
    expect(events(player).filter((e) => e.kind === "settle")).toEqual([{ kind: "settle", amount: 5 }]);
  });

  it("saves insurance in the version 5 object, and a change deals a new shoe like any table rule", async () => {
    remote.token = "token";
    const { ctx } = setup({ signedIn: true });
    await flush();
    cards.createShoe.mockClear();
    await act(async () => { await ctx.actions.changeSetting("insurance", false); });
    expect(remote.saveSettings.mock.calls[0][0]).toMatchObject({ v: 5, insurance: false });
    expect(remote.saveSettings).toHaveBeenCalledWith({ v: 5, ...ctx.state.settings });
    expect(cards.createShoe).toHaveBeenCalledTimes(1);
  });

  it("loads insurance off from a version 3 object and on from a version 4 one", async () => {
    remote.getSettings.mockResolvedValue({ v: 3, surrender: "late" });
    const old = setup({ signedIn: true });
    await flush();
    expect(old.ctx.state.settings.insurance).toBe(false);
    cleanup();
    remote.getSettings.mockResolvedValue({ v: 4, insurance: true });
    const current = setup({ signedIn: true });
    await flush();
    expect(current.ctx.state.settings.insurance).toBe(true);
  });
});

describe("GameProvider split deal (#133)", () => {
  const ranks = (hand) => hand.cards.map((c) => c.rank[0]).join("");
  // Starts a round and splits the first hand; `cards` is the whole shoe, `settings` any table rule to change first.
  const splitRound = (cards, settings) => {
    shoes.push(stackedShoe(cards)); // a rule change deals it and starts the table; else startGame does
    const { ctx, player } = setup();
    if (settings) act(() => { ctx.actions.changeSettings(settings); });
    act(() => ctx.actions.startGame());
    act(() => ctx.actions.addBet(10));
    act(() => ctx.actions.deal());
    tick(); // DEAL_DONE
    act(() => ctx.actions.split(0));
    return { ctx, player };
  };

  it("deals the second hand's card by itself, one beat after the first hand is finished, and not before", () => {
    const { ctx, player } = splitRound(["8", "10", "8", "7", "3", "K", "9"]);
    expect(ctx.state.hands.map(ranks)).toEqual(["83", "8"]);
    expect(vi.getTimerCount()).toBe(0); // the player is playing hand 1: nothing is scheduled
    act(() => ctx.actions.stand(0));
    expect(ctx.state.hands[1].awaitingCard).toBe(true);
    expect(vi.getTimerCount()).toBe(1);
    act(() => { vi.advanceTimersByTime(100); });
    expect(ctx.state.hands[1].awaitingCard).toBe(true);
    tick();
    expect(ctx.state.hands.map(ranks)).toEqual(["83", "8k"]);
    expect(ctx.state.hands[1].awaitingCard).toBe(false);
    expect([ctx.state.phase, ctx.state.selectedHandIndex]).toEqual([GamePhases.PLAYER_TURN, 1]);
    expect(vi.getTimerCount()).toBe(0); // now the player acts
    expect(events(player).filter((e) => e.kind === "bet")).toHaveLength(2); // the late card adds no bet
  });

  it("two waiting hands in a row each get their card: the timer is set again for the second hand", () => {
    const { ctx } = splitRound(["A", "10", "A", "7", "A", "K", "5", "9", "3", "4"], { resplitAces: true });
    expect(ctx.state.hands.map(ranks)).toEqual(["aa", "a"]);
    act(() => ctx.actions.split(0)); // [A-K][A waiting][A waiting]
    expect(ctx.state.hands.map((h) => !!h.awaitingCard)).toEqual([false, true, true]);
    expect(ctx.state.selectedHandIndex).toBe(1);
    tick();
    expect(ctx.state.hands.map(ranks)).toEqual(["ak", "a5", "a"]);
    expect(ctx.state.selectedHandIndex).toBe(2); // same step, dealer and phase as before: only the hand changed
    tick();
    expect(ctx.state.hands.map(ranks)).toEqual(["ak", "a5", "a9"]);
    expect(ctx.state.phase).toBe(GamePhases.DEALER_TURN);
  });

  it("leaving the game page does not stop the late card (it is a step of the round, not of auto deal)", () => {
    const { ctx } = splitRound(["8", "10", "8", "7", "3", "K", "9"]);
    act(() => ctx.actions.stand(0));
    act(() => ctx.navigate("/settings"));
    tick();
    expect(ctx.state.hands[1].awaitingCard).toBe(false);
  });

  it("resetting the game while a hand waits cancels the late card", () => {
    const { ctx } = splitRound(["8", "10", "8", "7", "3", "K", "9"]);
    act(() => ctx.actions.stand(0));
    shoes.push(stackedShoe(["2"])); // the new shoe of the reset
    act(() => ctx.actions.resetGame());
    expect(vi.getTimerCount()).toBe(0);
    for (let i = 0; i < 3; i++) tick();
    expect(ctx.state.hands).toEqual([]);
  });

  it("is a table rule: it is saved in the version 5 object and a change deals a new shoe", async () => {
    remote.token = "token";
    const { ctx } = setup({ signedIn: true });
    await flush();
    cards.createShoe.mockClear();
    await act(async () => { await ctx.actions.changeSetting("splitDeal", "both"); });
    expect(remote.saveSettings.mock.calls[0][0]).toMatchObject({ v: 5, splitDeal: "both" });
    expect(remote.saveSettings).toHaveBeenCalledWith({ v: 5, ...ctx.state.settings });
    expect(cards.createShoe).toHaveBeenCalledTimes(1);
  });

  it("loads 'both' from a version 4 object and 'one' from a version 5 one", async () => {
    remote.getSettings.mockResolvedValue({ v: 4, insurance: true });
    const old = setup({ signedIn: true });
    await flush();
    expect(old.ctx.state.settings.splitDeal).toBe("both");
    cleanup();
    remote.getSettings.mockResolvedValue({ v: 5, splitDeal: "one" });
    const current = setup({ signedIn: true });
    await flush();
    expect(current.ctx.state.settings.splitDeal).toBe("one");
  });
});

describe("the signed-in start on the table (DESIGN section 8)", () => {
  const swap = (rerender, ctx, player, path = "/") => rerender(
    <MemoryRouter initialEntries={[path]}>
      <PlayerContext.Provider value={{ player, getCredits: () => 0, applyCreditEvent: () => {} }}>
        <GameProvider><Probe ctx={ctx} /></GameProvider>
      </PlayerContext.Provider>
    </MemoryRouter>
  );

  it("waits for the saved settings, then starts the game and replaces / with /game", async () => {
    remote.getSettings.mockResolvedValue({ v: 5, deckCount: 4 });
    const { ctx } = setup({ signedIn: true, path: "/" });
    expect(ctx.state.starting).toBe(true); // Home shows Loading meanwhile
    expect(ctx.state.phase).toBe(GamePhases.NONE);
    await flush();
    expect(ctx.state.phase).toBe(GamePhases.PRE_DEAL);
    expect(ctx.state.settings.deckCount).toBe(4);
    expect(ctx.state.starting).toBe(false);
    expect(ctx.pathname).toBe("/game");
  });

  it("starts with the settings it has when they cannot be loaded", async () => {
    remote.getSettings.mockRejectedValue(new Error("offline"));
    const { ctx } = setup({ signedIn: true, path: "/" });
    await flush();
    expect(ctx.state.phase).toBe(GamePhases.PRE_DEAL);
    expect(ctx.pathname).toBe("/game");
  });

  it("leaves a player who is on another page where they are", async () => {
    const { ctx } = setup({ signedIn: true, path: "/settings" });
    await flush();
    expect(ctx.state.phase).toBe(GamePhases.PRE_DEAL);
    expect(ctx.pathname).toBe("/settings");
  });

  it.each(["/login", "/signup"])("replaces %s with /game once signed in (#144)", async (path) => {
    const { ctx } = setup({ signedIn: true, path });
    await flush();
    expect(ctx.state.phase).toBe(GamePhases.PRE_DEAL);
    expect(ctx.pathname).toBe("/game");
  });

  it("replaces /login with /game when the settings cannot be loaded (#144)", async () => {
    remote.getSettings.mockRejectedValue(new Error("offline"));
    const { ctx } = setup({ signedIn: true, path: "/login" });
    await flush();
    expect(ctx.state.phase).toBe(GamePhases.PRE_DEAL);
    expect(ctx.pathname).toBe("/game");
  });

  it("the sign-in lands on /game while the ref still reads /login: Login's own navigate has not rendered (#144)", async () => {
    const { ctx, rerender } = setup({ path: "/login" });
    swap(rerender, ctx, { userName: "alice" }); // signed in, no route change yet
    await flush();
    expect(ctx.pathname).toBe("/game");
    expect(ctx.state.phase).toBe(GamePhases.PRE_DEAL);
  });

  it("leaves a player already on /game where they are", async () => {
    const { ctx } = setup({ signedIn: true, path: "/game" });
    await flush();
    expect(ctx.state.phase).toBe(GamePhases.PRE_DEAL);
    expect(ctx.pathname).toBe("/game");
  });

  it("signed out: nothing starts, nothing is loading, / stays Home", async () => {
    const { ctx } = setup({ path: "/" });
    await flush();
    expect(ctx.state.phase).toBe(GamePhases.NONE);
    expect(ctx.state.starting).toBe(false);
    expect(ctx.pathname).toBe("/");
  });

  it("does it once per sign-in: Home opened later stays Home, and the next sign-in starts again", async () => {
    const { ctx, rerender } = setup({ signedIn: true, path: "/" });
    await flush();
    act(() => ctx.actions.resetGame());
    act(() => ctx.navigate("/"));
    await flush();
    expect(ctx.state.phase).toBe(GamePhases.NONE); // no bounce back to the table
    expect(ctx.pathname).toBe("/");
    swap(rerender, ctx, null);
    expect(ctx.state.starting).toBe(false);
    swap(rerender, ctx, { userName: "bob" });
    expect(ctx.state.starting).toBe(true);
    await flush();
    expect(ctx.state.phase).toBe(GamePhases.PRE_DEAL);
  });

  it("does not start a game for a sign-in that ended before its settings came back", async () => {
    remote.getSettings.mockRejectedValue(new Error("offline"));
    const { ctx, rerender } = setup({ signedIn: true, path: "/" });
    swap(rerender, ctx, null);
    await flush();
    expect(ctx.state.phase).toBe(GamePhases.NONE);
  });
});

// L1-14: a reload on /game while signed in. The player is restored, the table is not started until the saved settings come back, and Game must wait for it
// instead of redirecting to "/" (which GameProvider's start, running on an older pathname, would then leave in place: Home instead of the table).
describe("a reload on /game while signed in (L1-14)", () => {
  const visited = [];
  function Pages({ ctx }) {
    const at = useLocation().pathname;
    if (visited.at(-1) !== at) visited.push(at);
    return (
      <>
        <Probe ctx={ctx} />
        <Routes><Route path="/game" element={<Game />} /><Route path="/" element={<div>home</div>} /></Routes>
      </>
    );
  }
  const reload = () => {
    visited.length = 0;
    const ctx = {};
    const utils = render(
      <MemoryRouter initialEntries={["/game"]}>
        <PlayerContext.Provider value={{ player: { userName: "alice" }, getCredits: () => 0, applyCreditEvent: () => {} }}>
          <GameProvider><Pages ctx={ctx} /></GameProvider>
        </PlayerContext.Provider>
      </MemoryRouter>
    );
    return { ctx, ...utils };
  };

  it("shows Loading while the settings load, then the table, and never leaves /game", async () => {
    let answer;
    remote.getSettings.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    const { ctx, container } = reload();
    expect(container.textContent).toContain("Shuffling up...");
    expect(ctx.pathname).toBe("/game");
    answer({});
    await flush();
    expect(container.textContent).toContain("the table");
    expect(visited).toEqual(["/game"]);
  });

  it("lands on the table when the settings answer at once", async () => {
    remote.getSettings.mockResolvedValue({});
    const { ctx, container } = reload();
    await flush();
    expect(ctx.pathname).toBe("/game");
    expect(container.textContent).toContain("the table");
    expect(visited).toEqual(["/game"]);
  });

  it("lands on the table when the settings cannot be loaded", async () => {
    remote.getSettings.mockRejectedValue(new Error("offline"));
    const { ctx, container } = reload();
    await flush();
    expect(ctx.pathname).toBe("/game");
    expect(container.textContent).toContain("the table");
  });
});

describe("GameProvider: the reload warning while a hand is in play (L2-12)", () => {
  // A page unload asks the browser's "Leave site?" through beforeunload: preventDefault and a returnValue. `asks` fires one and says whether it did.
  const asks = () => {
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  };
  const start = (codes = ["10", "10", "9", "6", "K"]) => {
    shoes.push(stackedShoe(codes));
    const view = setup();
    act(() => view.ctx.actions.startGame());
    return view;
  };

  it("does not ask before a hand is dealt, with a bet on the table, or on a table not started", () => {
    const view = setup();
    expect(asks()).toBe(false); // nothing started
    const { ctx } = start();
    expect(asks()).toBe(false);
    act(() => ctx.actions.addBet(10));
    expect(asks()).toBe(false); // a bet is only chips on the felt until it is dealt
    view.unmount();
  });

  it("asks from the deal until the round is settled: dealing, the turn, the dealer, the results", () => {
    const { ctx } = start();
    act(() => ctx.actions.addBet(10));
    act(() => ctx.actions.deal());
    expect(ctx.state.phase).toBe(GamePhases.DEALING);
    expect(asks()).toBe(true);
    tick(); // DEAL_DONE
    expect(ctx.state.phase).toBe(GamePhases.PLAYER_TURN);
    expect(asks()).toBe(true);
    act(() => ctx.actions.stand(0));
    expect(asks()).toBe(true); // the dealer plays
    for (let i = 0; i < 10 && ctx.state.phase !== GamePhases.POST_ROUND; i++) tick();
    expect(ctx.state.phase).toBe(GamePhases.POST_ROUND);
    expect(asks()).toBe(false); // settled: between rounds
  });

  it("asks while the offers wait too, and stops when the round is swept away (Next hand)", () => {
    const { ctx } = start(["10", "A", "9", "6", "K"]);
    act(() => ctx.actions.addBet(10));
    act(() => ctx.actions.deal());
    tick();
    expect(ctx.state.phase).toBe(GamePhases.OFFERS);
    expect(asks()).toBe(true);
    act(() => ctx.actions.declineOffers());
    for (let i = 0; i < 4 && ctx.state.phase !== GamePhases.PLAYER_TURN; i++) tick();
    act(() => ctx.actions.stand(0));
    for (let i = 0; i < 10 && ctx.state.phase !== GamePhases.POST_ROUND; i++) tick();
    act(() => ctx.actions.continueRound());
    expect(ctx.state.phase).toBe(GamePhases.END_ROUND);
    expect(asks()).toBe(false);
  });

  it("asks on any page (a hand left in play behind Settings is lost by a reload too), and the listener goes with the provider", () => {
    const view = start();
    act(() => view.ctx.actions.addBet(10));
    act(() => view.ctx.actions.deal());
    act(() => view.ctx.navigate("/settings"));
    expect(asks()).toBe(true);
    view.unmount();
    expect(asks()).toBe(false);
  });
});

describe("GameProvider: the currency setting reaches money() (L2-2)", () => {
  const SYMBOLS = (n) => `${money(n)}`;
  afterEach(() => setCurrency("USD"));

  it("a saved currency sets the symbol every amount shows, and changing it changes it at once", async () => {
    remote.getSettings.mockResolvedValue({ v: 5, currency: "GBP" });
    const { ctx } = setup({ signedIn: true });
    await flush();
    expect(ctx.state.settings.currency).toBe("GBP");
    expect(SYMBOLS(10)).toBe("£10");
    act(() => { ctx.actions.changeSettings({ currency: "EUR" }); });
    expect(SYMBOLS(10)).toBe("€10");
    act(() => { ctx.actions.changeSettings({ currency: "auto" }); });
    expect(SYMBOLS(10)).toBe("$10"); // jsdom\x27s language is en-US
  });
});

describe("GameProvider: Home's Play keeps a live round (#196)", () => {
  it.each(["dealing", "the player's turn", "the results"])("startGame during %s changes nothing, and the round still settles once", (when) => {
    shoes.push(stackedShoe(["10", "10", "9", "6", "K"]));
    const { ctx, player } = setup();
    act(() => ctx.actions.startGame());
    act(() => ctx.actions.addBet(10));
    act(() => ctx.actions.deal());
    if (when !== "dealing") tick();
    if (when === "the results") {
      act(() => ctx.actions.stand(0));
      for (let i = 0; i < 10 && ctx.state.phase !== GamePhases.POST_ROUND; i++) tick();
    }
    const { phase, hands, shoe, betCircle } = ctx.state;
    act(() => ctx.actions.startGame()); // browser Back to Home, then Play
    expect(ctx.state).toMatchObject({ phase, betCircle });
    expect(ctx.state.hands).toBe(hands);
    expect(ctx.state.shoe).toBe(shoe);
    if (ctx.state.phase === GamePhases.DEALING) tick();
    if (ctx.state.phase === GamePhases.PLAYER_TURN) act(() => ctx.actions.stand(0));
    for (let i = 0; i < 10 && ctx.state.phase !== GamePhases.POST_ROUND; i++) tick();
    expect(events(player).filter((e) => e.kind === "settle")).toEqual([{ kind: "settle", amount: 20 }]);
  });
});

describe("GameProvider: a failed settings load is retried (#196)", () => {
  const SAVED = { v: 5, blackjackPayout: "6:5", deckCount: 2 }; // two table rules differ from the defaults: a new shoe
  const advance = (ms) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const ROUND = ["10", "10", "9", "6", "K"];
  const offline = () => Promise.reject(new Error("offline"));
  const cardsIn = (ctx) => ctx.state.shoe.filter((c) => c.type === "card").length;
  const tree = (ctx, player, signedIn) => (
    <MemoryRouter initialEntries={["/game"]}>
      <PlayerContext.Provider value={signedIn ? player : { player: null, getCredits: () => 0, applyCreditEvent: () => {} }}>
        <GameProvider><Probe ctx={ctx} /></GameProvider>
      </PlayerContext.Provider>
    </MemoryRouter>
  );
  // The first load fails and the table starts on the defaults; every later call is offline too until the test says otherwise.
  async function failedLoad(options) {
    remote.getSettings.mockImplementation(offline);
    const view = setup({ signedIn: true, ...options });
    await flush();
    return view;
  }

  it("starts the table anyway, says the settings are unloaded, and retries after 1, 2, 4, 8, 16, 30 and then every 30 s", async () => {
    const { ctx } = await failedLoad();
    expect(ctx.state).toMatchObject({ phase: GamePhases.PRE_DEAL, settingsUnloaded: true, starting: false });
    expect(remote.getSettings).toHaveBeenCalledTimes(1);
    for (const [i, seconds] of [1, 2, 4, 8, 16, 30, 30, 30].entries()) {
      await advance(seconds * 1000 - 1);
      expect(remote.getSettings, `before retry ${i + 1}`).toHaveBeenCalledTimes(i + 1);
      await advance(1);
      expect(remote.getSettings, `retry ${i + 1} after ${seconds} s`).toHaveBeenCalledTimes(i + 2);
      expect(vi.getTimerCount()).toBe(1); // one chain only
    }
    expect(ctx.state.settingsUnloaded).toBe(true);
  });

  it("a retry that answers between rounds is applied at once, with its new shoe; the notice goes, saving works and no timer is left", async () => {
    remote.token = "token";
    const { ctx } = await failedLoad();
    expect(cardsIn(ctx)).toBe(312);
    remote.getSettings.mockResolvedValue(SAVED);
    await advance(1000);
    expect(ctx.state).toMatchObject({ phase: GamePhases.PRE_DEAL, settingsUnloaded: false });
    expect(ctx.state.settings).toMatchObject({ blackjackPayout: "6:5", deckCount: 2 });
    expect(cardsIn(ctx)).toBe(104);
    expect(vi.getTimerCount()).toBe(0);
    await advance(120_000);
    expect(remote.getSettings).toHaveBeenCalledTimes(2);
    await act(async () => { await ctx.actions.changeSetting("playTimeout", 750); });
    expect(remote.patchSettings.mock.calls).toEqual([[{ playTimeout: 750 }]]);
    expect(remote.saveSettings).not.toHaveBeenCalled();
  });

  it("a retry that answers mid-round is held until the next break: never under a hand, the results or the sweep; saves stay refused meanwhile", async () => {
    remote.token = "token";
    shoes.push(stackedShoe(ROUND));
    const { ctx, player } = await failedLoad();
    act(() => ctx.actions.addBet(10));
    act(() => ctx.actions.deal());
    remote.getSettings.mockResolvedValue(SAVED);
    const held = () => {
      expect(ctx.state.settingsUnloaded, ctx.state.phase).toBe(true);
      expect(ctx.state.settings, ctx.state.phase).toMatchObject({ blackjackPayout: "3:2", deckCount: 6 });
    };
    expect(ctx.state.phase).toBe(GamePhases.DEALING);
    await advance(1000); // the retry answers, and the deal is done
    expect(ctx.state.phase).toBe(GamePhases.PLAYER_TURN);
    held();
    await act(async () => { await expect(ctx.actions.changeSetting("playTimeout", 1000)).rejects.toThrow("Settings have not loaded yet"); });
    expect(ctx.state.hands[0].cards).toHaveLength(2);
    act(() => ctx.actions.stand(0));
    held();
    for (let i = 0; i < 10 && ctx.state.phase !== GamePhases.POST_ROUND; i++) { tick(); held(); }
    expect(ctx.state.phase).toBe(GamePhases.POST_ROUND);
    act(() => ctx.actions.continueRound());
    expect(ctx.state.phase).toBe(GamePhases.END_ROUND);
    held();
    tick(); // the sweep ends: between rounds
    expect(ctx.state).toMatchObject({ phase: GamePhases.PRE_DEAL, settingsUnloaded: false });
    expect(ctx.state.settings).toMatchObject({ blackjackPayout: "6:5", deckCount: 2 });
    expect(remote.getSettings).toHaveBeenCalledTimes(2);
    expect(events(player).at(-1)).toEqual({ kind: "settle", amount: 20 });
    expect(remote.saveSettings).not.toHaveBeenCalled();
    expect(remote.patchSettings).not.toHaveBeenCalled();
  });

  it("is applied with no table (left the game): the next table is built from the loaded settings", async () => {
    const { ctx } = await failedLoad();
    act(() => ctx.actions.resetGame());
    remote.getSettings.mockResolvedValue(SAVED);
    await advance(1000);
    expect(ctx.state).toMatchObject({ phase: GamePhases.NONE, settingsUnloaded: false });
    act(() => ctx.actions.startGame());
    expect(cardsIn(ctx)).toBe(104);
  });

  it("sign-out leaves no timer and asks no more", async () => {
    const { ctx, player, rerender } = await failedLoad();
    expect(vi.getTimerCount()).toBe(1);
    rerender(tree(ctx, player, false));
    expect(vi.getTimerCount()).toBe(0);
    expect(ctx.state.settingsUnloaded).toBe(false);
    await advance(120_000);
    expect(remote.getSettings).toHaveBeenCalledTimes(1);
  });

  it.each(["answers", "fails"])("a retry in flight at sign-out that later %s is ignored: nothing applied, no timer", async (how) => {
    const { ctx, player, rerender } = await failedLoad();
    let resolve, reject;
    remote.getSettings.mockReturnValue(new Promise((res, rej) => { resolve = res; reject = rej; }));
    await advance(1000); // the retry is on its way
    rerender(tree(ctx, player, false));
    await act(async () => { if (how === "answers") resolve(SAVED); else reject(new Error("offline")); });
    expect(ctx.state.settings).toMatchObject({ blackjackPayout: "3:2", deckCount: 6 });
    expect(ctx.state).toMatchObject({ phase: GamePhases.NONE, settingsUnloaded: false });
    expect(vi.getTimerCount()).toBe(0);
    await advance(120_000);
    expect(remote.getSettings).toHaveBeenCalledTimes(2);
  });

  it("an answer held mid-round is dropped by sign-out, and the next sign-in loads its own settings", async () => {
    shoes.push(stackedShoe(ROUND));
    const { ctx, player, rerender } = await failedLoad();
    act(() => ctx.actions.addBet(10));
    act(() => ctx.actions.deal());
    remote.getSettings.mockResolvedValue(SAVED);
    await advance(1000); // held: PLAYER_TURN
    rerender(tree(ctx, player, false)); // the table goes to NONE here: the held answer must not land on it
    await flush();
    expect(ctx.state.settings).toMatchObject({ blackjackPayout: "3:2", deckCount: 6 });
    remote.getSettings.mockResolvedValue({ v: 5, deckCount: 4 });
    rerender(tree(ctx, player, true));
    await flush();
    expect(ctx.state).toMatchObject({ phase: GamePhases.PRE_DEAL, settingsUnloaded: false });
    expect(ctx.state.settings).toMatchObject({ blackjackPayout: "3:2", deckCount: 4 });
  });

  it.each(["waiting for a retry", "a retry in flight"])("unmounting while %s leaves no timer, and a late failure starts no new one", async (when) => {
    const { unmount } = await failedLoad();
    let reject;
    if (when === "a retry in flight") {
      remote.getSettings.mockReturnValue(new Promise((_, rej) => { reject = rej; }));
      await advance(1000);
    }
    unmount();
    await act(async () => { reject?.(new Error("offline")); });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("a first load that succeeds is never 'unloaded' and retries nothing; signed out neither", async () => {
    const { ctx } = setup({ signedIn: true });
    expect(ctx.state.settingsUnloaded).toBe(false); // still loading: no notice yet
    await flush();
    expect(ctx.state.settingsUnloaded).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    cleanup();
    expect(setup().ctx.state.settingsUnloaded).toBe(false);
  });
});

describe("GameProvider: leaving while the results show (#238 S3)", () => {
  it.each([
    ["Home", (actions) => actions.resetGame()],
    ["a new shoe", (actions) => { actions.changeSettings({ deckCount: 8 }); }],
  ])("%s sends the win once, and the cancelled results timer adds nothing", (_, leave) => {
    shoes.push(stackedShoe(["10", "10", "9", "6", "K"]));
    const { ctx, player } = setup();
    act(() => ctx.actions.startGame());
    act(() => ctx.actions.addBet(10));
    act(() => ctx.actions.deal());
    tick();
    act(() => ctx.actions.stand(0));
    while (ctx.state.phase !== GamePhases.RESULTS) tick();
    act(() => { leave(ctx.actions); });
    for (let i = 0; i < 5; i++) tick();
    expect(events(player).filter((e) => e.kind === "settle")).toEqual([{ kind: "settle", amount: 20 }]);
    expect(player.getCredits()).toBe(110);
    expect(ctx.state.session).toMatchObject({ rounds: 1, net: 10, wins: 1, losses: 0 });
  });
});

describe("GameProvider: a refused settle (#196)", () => {
  // As setup(), but the ledger also answers the settle, through the report GameProvider hands it.
  function playToSettle(outcome, codes = ["10", "10", "9", "6", "K"]) {
    shoes.push(stackedShoe(codes));
    const view = setup();
    const inner = view.player.applyCreditEvent.getMockImplementation();
    let answer;
    view.player.applyCreditEvent.mockImplementation((event, report) => {
      inner(event, report);
      if (event.kind === "settle") answer = () => act(() => report(event.seq, outcome));
    });
    act(() => view.ctx.actions.startGame());
    act(() => view.ctx.actions.addBet(10));
    act(() => view.ctx.actions.deal());
    tick();
    act(() => view.ctx.actions.stand(0));
    for (let i = 0; i < 10 && view.ctx.state.phase !== GamePhases.POST_ROUND; i++) tick();
    answer();
    return view;
  }

  it("says which payout was not paid", () => {
    const { ctx } = playToSettle("rejected");
    expect(ctx.state.payoutNotice).toBe("The server refused your $20 payout; it was not paid.");
  });

  it("says nothing when the settle is confirmed, or when a lost round's 0 settle is refused", () => {
    expect(playToSettle("confirmed").ctx.state.payoutNotice).toBeNull();
    cleanup();
    const lost = playToSettle("rejected", ["10", "10", "7", "9"]);
    expect(lost.player.applyCreditEvent.mock.calls.at(-1)[0]).toMatchObject({ kind: "settle", amount: 0 });
    expect(lost.ctx.state.payoutNotice).toBeNull();
  });
});

describe("GameProvider multi-hand (#59)", () => {
  const { PRE_DEAL, DEALING, OFFERS, PEEK, PLAYER_TURN, POST_ROUND } = GamePhases;
  const bets = (player) => events(player).filter((e) => e.kind === "bet");
  // A table with 3 spots offered, dealt from `codes` (changing handSpots makes no new shoe).
  function threeSpots(codes, options = {}) {
    shoes.push(stackedShoe(codes));
    const view = setup(options);
    act(() => view.ctx.actions.startGame());
    act(() => { view.ctx.actions.changeSetting("handSpots", 3); });
    return view;
  }
  const CARDS = ["10", "10", "10", "10", "9", "9", "9", "7"]; // three 19s against 17

  it("addBet takes the spot (spot 1 when none is given) and addSpots an amount per spot, both against the current balance", () => {
    const { ctx, player } = threeSpots(CARDS);
    act(() => ctx.actions.addBet(10));
    act(() => ctx.actions.addBet(5, 2));
    act(() => ctx.actions.addBet(25, 1));
    expect([ctx.state.betSpots, ctx.state.betCircle, player.getCredits()]).toEqual([[10, 25, 5], 40, 60]);
    act(() => ctx.actions.addSpots([10, 25, 25])); // 60: all that is left
    expect([ctx.state.betSpots, player.getCredits()]).toEqual([[20, 50, 30], 0]);
    const before = ctx.state;
    act(() => ctx.actions.addSpots([1, 0, 0]));
    act(() => ctx.actions.addBet(1, 1));
    expect(ctx.state).toBe(before);
    act(() => ctx.actions.undoBet());
    expect([ctx.state.betSpots, player.getCredits()]).toEqual([[10, 25, 5], 60]);
    act(() => ctx.actions.clearBet());
    expect([ctx.state.betSpots, player.getCredits()]).toEqual([[0, 0, 0], 100]);
  });

  it("changing handSpots makes no new shoe, refunds a removed spot once and saves the setting", async () => {
    remote.token = "tok";
    const { ctx, player } = setup({ signedIn: true });
    await flush();
    act(() => { ctx.actions.changeSetting("handSpots", 3); });
    await flush(); // the account has no v: read again, then written whole
    expect(remote.saveSettings).toHaveBeenLastCalledWith(expect.objectContaining({ handSpots: 3 }));
    act(() => ctx.actions.addBet(10, 0));
    act(() => ctx.actions.addBet(25, 2));
    const [shoe, made] = [ctx.state.shoe, cards.createShoe.mock.calls.length];
    act(() => { ctx.actions.changeSetting("handSpots", 1); });
    expect([ctx.state.shoe, cards.createShoe.mock.calls.length]).toEqual([shoe, made]);
    expect([ctx.state.betSpots, player.getCredits()]).toEqual([[10, 0, 0], 90]);
    expect(events(player).filter((e) => e.kind === "local").map((e) => e.amount)).toEqual([-10, -25, 25]);
    await flush();
    expect(remote.patchSettings).toHaveBeenLastCalledWith({ handSpots: 1 });
  });

  it("a saved handSpots out of range arrives clamped", async () => {
    remote.token = "tok";
    remote.getSettings.mockResolvedValue({ v: 5, handSpots: 9 });
    const { ctx } = setup({ signedIn: true });
    await flush();
    expect(ctx.state.settings.handSpots).toBe(3);
  });

  it.each([[2], [3]])("a %i-spot deal waits in DEALING, with no timer, until every spot bet is answered, then moves on", (n) => {
    const codes = n === 2 ? ["10", "10", "10", "9", "9", "7"] : CARDS;
    const { ctx, player } = threeSpots(codes, { answer: null });
    for (let spot = 0; spot < n; spot++) act(() => ctx.actions.addBet(10, spot));
    act(() => ctx.actions.deal());
    const seqs = Object.keys(player.reports).map(Number);
    expect(bets(player).map((b) => [b.newRound, b.alreadyDeducted, b.side])).toEqual([[true, true, undefined], ...Array(n - 1).fill([false, true, "spot"])]);
    expect(player.getCredits()).toBe(100 - 10 * n);
    for (const seq of seqs) {
      expect([ctx.state.phase, vi.getTimerCount()]).toEqual([DEALING, 0]);
      act(() => { vi.advanceTimersByTime(60_000); });
      act(() => { ctx.actions.hit(0); ctx.actions.double(0); ctx.actions.takeInsurance(); });
      expect([ctx.state.phase, bets(player).length]).toEqual([DEALING, n]);
      player.reports[seq]("confirmed");
    }
    expect(vi.getTimerCount()).toBe(1);
    tick();
    expect([ctx.state.phase, ctx.state.selectedHandIndex]).toEqual([PLAYER_TURN, 0]);
  });

  it("spot 2 refused while the table waits: its hand plays for nothing and the round moves on", () => {
    const { ctx, player } = threeSpots(CARDS, { answer: (e) => (e.side === "spot" && e.handTag === 2 ? "rejected" : "confirmed") });
    for (const spot of [0, 1, 2]) act(() => ctx.actions.addBet(10, spot));
    act(() => ctx.actions.deal());
    expect(ctx.state.hands.map((h) => h.bet)).toEqual([10, 0, 10]);
    expect(ctx.state.notice).toBe("The server refused your $10 bet on spot 2; it plays for nothing.");
    tick();
    for (const i of [0, 1, 2]) act(() => ctx.actions.stand(i));
    for (let i = 0; i < 8 && ctx.state.phase !== POST_ROUND; i++) tick();
    expect(events(player).at(-1)).toEqual({ kind: "settle", amount: 40 });
  });

  it("the only offered spot refused: the deferred peek runs on its timers with no input", () => {
    // 35 credits: 20 + 10 down leaves 5, too little to insure spot 1 (10) and just enough for spot 2 (5). Insurance is on by default.
    const { ctx } = threeSpots(["10", "10", "A", "K", "5", "7"], { credits: 35, answer: (e) => (e.side === "spot" ? "rejected" : "confirmed") });
    act(() => ctx.actions.addBet(20, 0));
    act(() => ctx.actions.addBet(10, 1));
    act(() => ctx.actions.deal());
    expect(ctx.state.offers).toEqual({ insurance: false, evenMoney: false, surrender: false, peek: true });
    const seen = [ctx.state.phase];
    for (let i = 0; i < 2; i++) { tick(); seen.push(ctx.state.phase); }
    expect(seen).toEqual([DEALING, PEEK, PLAYER_TURN]);
  });

  it("offers on two spots wait for the player on each, with no timer, then one peek", () => {
    const { ctx, player } = threeSpots(["A", "10", "A", "K", "5", "7"]);
    act(() => ctx.actions.addBet(10, 0));
    act(() => ctx.actions.addBet(10, 1));
    act(() => ctx.actions.deal());
    tick();
    expect([ctx.state.phase, ctx.state.selectedHandIndex, vi.getTimerCount()]).toEqual([OFFERS, 0, 0]);
    act(() => ctx.actions.evenMoney());
    expect([ctx.state.phase, ctx.state.selectedHandIndex, vi.getTimerCount()]).toEqual([OFFERS, 1, 0]);
    act(() => ctx.actions.takeInsurance());
    expect(bets(player).at(-1)).toMatchObject({ amount: 5, side: "insurance", handTag: ctx.state.hands[1].tag });
    expect(ctx.state.phase).toBe(PEEK);
    tick();
    expect([ctx.state.phase, ctx.state.selectedHandIndex]).toEqual([PLAYER_TURN, 1]);
  });

  it("two waiting split hands in a row, then one on the next spot, each get their card on their own timer", () => {
    // Spot 1 A,A and spot 2 8,8 against 10 / 7. Draws: A (resplit), 3, then 4 and 2 for the two waiting aces, 5 for spot 2's first hand, 6 for its waiting one.
    const { ctx } = threeSpots(["A", "8", "10", "A", "8", "7", "A", "3", "4", "2", "5", "6"]);
    act(() => { ctx.actions.changeSetting("playTimeout", 1000); });
    // resplitAces is a table rule (a new shoe): script it
    shoes.push(stackedShoe(["A", "8", "10", "A", "8", "7", "A", "3", "4", "2", "5", "6"]));
    act(() => { ctx.actions.changeSetting("resplitAces", true); });
    act(() => ctx.actions.addBet(10, 0));
    act(() => ctx.actions.addBet(10, 1));
    act(() => ctx.actions.deal());
    tick();
    act(() => ctx.actions.split(0));
    act(() => ctx.actions.split(0)); // aces again: the first hand is finished by its next card, and two hands wait
    const table = () => [ctx.state.selectedHandIndex, ctx.state.hands.map((h) => h.cards.map((c) => c.rank).join(","))];
    expect(table()).toEqual([1, ["ace,3", "ace", "ace", "8,8"]]);
    tick();
    expect(table()).toEqual([2, ["ace,3", "ace,4", "ace", "8,8"]]);
    tick();
    expect(table()).toEqual([3, ["ace,3", "ace,4", "ace,2", "8,8"]]);
    act(() => ctx.actions.split(3));
    act(() => ctx.actions.stand(3));
    tick();
    expect(table()).toEqual([4, ["ace,3", "ace,4", "ace,2", "8,5", "8,6"]]);
    expect(ctx.state.hands.map((h) => h.spot)).toEqual([0, 0, 0, 1, 1]);
  });

  it("auto deal rebets every spot and deals them all on its own timers", () => {
    const { ctx, player } = threeSpots([...CARDS, ...CARDS, "2", "2"]);
    act(() => { ctx.actions.changeSettings({ resetInitialBet: true, autoDeal: true }); });
    act(() => ctx.actions.addBet(10, 0));
    act(() => ctx.actions.addBet(15, 2));
    act(() => ctx.actions.deal());
    tick();
    act(() => ctx.actions.stand(0));
    act(() => ctx.actions.stand(1));
    for (let i = 0; i < 8 && ctx.state.phase !== PRE_DEAL; i++) tick();
    expect([ctx.state.betSpots, ctx.state.autoDealPending]).toEqual([[10, 0, 15], true]);
    act(() => { vi.advanceTimersByTime(3000); });
    expect(ctx.state.phase).toBe(DEALING);
    expect(ctx.state.hands.map((h) => [h.spot, h.bet])).toEqual([[0, 10], [2, 15]]);
    expect(bets(player).slice(-2).map((b) => [b.amount, b.newRound])).toEqual([[10, true], [15, false]]);
  });
});

describe("decision log through the provider (#3)", () => {
  it("passes the credits at the moment of each choice, so the log records what was affordable", () => {
    shoes.push(stackedShoe(["6", "10", "5", "7", "2"]));
    const { ctx } = setup({ credits: 15 }); // 5 left after the bet: no double
    act(() => ctx.actions.startGame());
    act(() => ctx.actions.addBet(10));
    act(() => ctx.actions.deal());
    tick();
    act(() => ctx.actions.hit(0));
    act(() => ctx.actions.stand(0));
    expect(ctx.state.decisions.map((d) => [d.action, d.legal.double])).toEqual([["hit", false], ["stand", false]]);
  });
});
