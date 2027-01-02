// #260: the built-in betting strategies bet in units of about 1% of the balance. The real PlayerProvider, GameProvider, StrategyProvider,
// GameBoard, betting picker, playerEngine and api.js; only fetch is fake (and the shoes are stacked).
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, act, screen, cleanup } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { PlayerProvider } from "../providers/PlayerProvider";
import { GameProvider } from "../providers/GameProvider";
import GameBoard from "../components/GameBoard/GameBoard";
import BettingPicker from "../components/StrategyPicker/BettingPicker";
import { usePlayer } from "../hooks/usePlayer";
import { useGameState, useGameActions } from "../hooks/useGame";
import { GamePhases } from "../utils/constants/gamePhases";
import { basicChart } from "../utils/strategy/charts";
import { initialGameState } from "../utils/gameReducer";
import { stackedShoe } from "../utils/_tests_/stackedShoe";

vi.setConfig({ testTimeout: 20_000 });
const shoes = vi.hoisted(() => ({ next: null }));
vi.mock("../utils/cards", async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, createShoe: (...args) => (shoes.next ? [...shoes.next] : actual.createShoe(...args)) };
});

const { PRE_DEAL, PLAYER_TURN, POST_ROUND } = GamePhases;
const WIN = ["10", "10", "10", "7"]; // 20 against 17
const LOSS = ["10", "10", "7", "10"]; // 17 against 20
const PLAN = { id: "0f8fad5b-d9cb-469f-a165-708677289601", name: "Mine", unit: 40, maxBet: 400, steps: "1,2", onWin: "first", onLoss: "next", atEnd: "first", count: null };
const STRATEGY = { id: "0f8fad5b-d9cb-469f-a165-708677289602", name: "Counter", chart: basicChart(initialGameState.settings), deviations: false, betRamp: "25:1,1,2,4,8" };
const SHARE = "One unit is about 1% of your balance and moves with it.";

let server;
const reply = (status, body) => ({ ok: status < 400, status, headers: { get: () => null }, json: async () => body, text: async () => JSON.stringify(body ?? {}) });
async function fakeFetch(url, { method, body }) {
  const path = url.match(/\/(auth|player|ledger)\/.*$/)[0];
  const sent = body && JSON.parse(body);
  const answer = () => {
    switch (`${method} ${path}`) {
      case "POST /auth/login": return reply(200, { accessToken: sent.usernameOrEmail });
      case "GET /player/me": return reply(200, { userName: "alice", email: "alice@t.test", credits: server.balance });
      case "GET /player/me/settings": return reply(200, server.settings);
      case "PUT /player/me/settings": case "PATCH /player/me/settings": return reply(204, null);
      case "GET /player/me/strategies": return reply(200, [STRATEGY]);
      case "GET /player/me/betting-strategies": return reply(200, [PLAN]);
      case "POST /ledger/bet": server.balance -= sent.amount; break;
      case "POST /ledger/settle":
        if (server.refuse) return reply(422, { message: "refused" });
        server.balance += sent.payout;
        break;
      case "POST /ledger/topup": server.balance = 10_000; break;
      default: throw new Error(`no fake for ${method} ${path}`);
    }
    return reply(200, { credits: server.balance });
  };
  if (server.hold && path === "/ledger/settle") return new Promise((resolve) => server.waiting.push(() => resolve(answer())));
  return answer();
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", fakeFetch);
  sessionStorage.clear();
  localStorage.clear();
  shoes.next = stackedShoe(WIN);
  server = { balance: 1000, settings: {}, refuse: false, hold: false, waiting: [] };
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const flush = () => act(async () => { for (let i = 0; i < 80; i++) await Promise.resolve(); });
const tick = async (ms = 5000) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); await flush(); };

// `picker`: the bettingId the betting picker on /stats is drawn with, beside the table.
async function setup({ balance = 1000, settings = {}, picker } = {}) {
  server.balance = balance;
  server.settings = { v: 5, strategyHelp: "coach", tableMessages: "all", currency: "USD", playTimeout: 250, ...settings };
  const ctx = {};
  function Probe() {
    ctx.player = usePlayer();
    ctx.state = useGameState();
    ctx.actions = useGameActions();
    return null;
  }
  const view = render(
    <MemoryRouter initialEntries={["/game"]}>
      <PlayerProvider>
        <GameProvider>
          <Probe />
          <GameBoard />
          {picker && <BettingPicker value={picker} strategyId={server.settings.strategyId ?? "basic"} help="coach" suggest onPick={() => {}} />}
        </GameProvider>
      </PlayerProvider>
    </MemoryRouter>,
  );
  ctx.unmount = view.unmount;
  ctx.login = async () => {
    await act(async () => { await ctx.player.login({ usernameOrEmail: "alice", password: "dummy" }); });
    await tick();
  };
  if (!sessionStorage.getItem("bj.token")) await ctx.login();
  else await tick(); // a reload: the session restores itself
  ctx.bet = async (amount, spot) => { act(() => ctx.actions.addBet(amount, spot)); await flush(); };
  // A round of these cards, standing, up to the results.
  ctx.round = async (cards, amount) => {
    shoes.next = stackedShoe(cards);
    act(() => ctx.actions.resetGame(PRE_DEAL));
    await ctx.bet(amount);
    act(() => ctx.actions.deal());
    await flush();
    for (let i = 0; i < 20 && ctx.state.phase !== POST_ROUND; i++) {
      if (ctx.state.phase === PLAYER_TURN) act(() => ctx.actions.stand(ctx.state.selectedHandIndex));
      await tick();
    }
    expect(ctx.state.phase).toBe(POST_ROUND);
  };
  ctx.next = async () => {
    act(() => ctx.actions.continueRound());
    await tick();
    expect(ctx.state.phase).toBe(PRE_DEAL);
  };
  ctx.play = async (cards, amount) => { await ctx.round(cards, amount); await ctx.next(); };
  return ctx;
}

const suggested = () => /Suggested bet \$[\d,]+(?: per spot)?/.exec(document.querySelector(".tip-line")?.textContent ?? "")?.[0] ?? "";

describe("the suggested bet follows the balance", () => {
  it.each([
    ["flat", "$10", "$100", "$500"],
    ["count", "$10", "$100", "$500"], // a count of 0
    ["martingale", "$10", "$100", "$500"],
    ["paroli", "$10", "$100", "$500"],
    ["1326", "$10", "$100", "$500"],
  ])("%s at balances of 1,000, 10,000 and 50,000", async (bettingId, ...amounts) => {
    for (const [i, balance] of [1000, 10_000, 50_000].entries()) {
      await setup({ balance, settings: { bettingId } });
      expect(suggested(), `${balance}`).toBe(`Suggested bet ${amounts[i]}`);
      cleanup();
      sessionStorage.clear();
    }
  });

  it.each([1000, 10_000])("Basic + deviations' own bets are Count spread's at %i", async (balance) => {
    await setup({ balance, settings: { strategyId: "basic-dev" } });
    const own = suggested();
    cleanup();
    sessionStorage.clear();
    await setup({ balance, settings: { bettingId: "count" } });
    expect(own).toBe(suggested());
    expect(own).toBe(`Suggested bet $${balance / 100}`);
  });

  it.each([1000, 50_000])("a saved plan and a saved strategy's own ramp keep the typed amounts at %i", async (balance) => {
    await setup({ balance, settings: { bettingId: PLAN.id } });
    expect(suggested()).toBe("Suggested bet $40");
    cleanup();
    sessionStorage.clear();
    await setup({ balance, settings: { strategyId: STRATEGY.id } });
    expect(suggested()).toBe("Suggested bet $25");
  });

  it("is per spot, unit from the whole balance, with two and three spots, and holds while chips are placed", async () => {
    for (const handSpots of [2, 3]) {
      const ctx = await setup({ settings: { bettingId: "flat", handSpots } });
      expect(suggested()).toBe("Suggested bet $10 per spot");
      for (let spot = 0; spot < handSpots; spot++) await ctx.bet(300, spot);
      expect([ctx.state.betUnit, suggested()]).toEqual([10, "Suggested bet $10 per spot"]); // 100 in hand, 900 in the circles
      cleanup();
      sessionStorage.clear();
    }
  });

  it("counts the chips in the circles as the balance: the whole of it bet changes nothing, and taking it back neither", async () => {
    const ctx = await setup({ settings: { bettingId: "flat" } });
    await ctx.bet(1000);
    expect([ctx.player.player.credits, ctx.state.betUnit, suggested()]).toEqual([0, 10, "Suggested bet $10"]);
    act(() => ctx.actions.clearBet());
    await flush();
    expect([ctx.state.betUnit, suggested()]).toEqual([10, "Suggested bet $10"]);
  });

  it("suggests nothing when the rack cannot make the unit, as before", async () => {
    const ctx = await setup({ settings: { bettingId: "flat", chipValues: "25,100" } });
    expect([ctx.state.betUnit, suggested()]).toEqual([10, ""]);
    cleanup();
    sessionStorage.clear();
    await setup({ balance: 10_000, settings: { bettingId: "flat", chipValues: "25,100" } });
    expect(suggested()).toBe("Suggested bet $100");
  });
});

describe("a run keeps its unit", () => {
  it("through two big wins of a Paroli, and moves when the third ends it", async () => {
    const ctx = await setup({ settings: { bettingId: "paroli" } });
    await ctx.play(WIN, 1000); // 2,000: a unit of 10 is 0.5% of it
    await ctx.play(WIN, 2000); // 4,000: 0.25%, but the run goes on
    expect([ctx.state.betStep, ctx.state.betUnit, suggested()]).toEqual([2, 10, "Suggested bet $40"]);
    await ctx.play(WIN, 100); // 4,100: the third win starts over
    expect([ctx.state.betStep, ctx.state.betUnit, suggested()]).toEqual([0, 25, "Suggested bet $25"]);
  });

  it("through a top-up, which sizes it at once when no run is on", async () => {
    const ctx = await setup({ balance: 50, settings: { bettingId: "martingale" } });
    expect(suggested()).toBe("Suggested bet $1");
    let answer;
    await act(async () => { answer = await ctx.player.topUp("dummy-code"); });
    await flush();
    expect([answer.ok, ctx.state.betUnit, suggested()]).toEqual([true, 100, "Suggested bet $100"]);
    await ctx.play(LOSS, 100); // 9,900: step 2
    server.balance = 60;
    await act(async () => { await ctx.player.topUp("dummy-code"); });
    await flush();
    expect([ctx.state.betStep, ctx.state.betUnit, suggested()]).toEqual([1, 100, "Suggested bet $200"]);
  });

  it("and gets it back with its step when the payout that seemed to end it is refused", async () => {
    const ctx = await setup({ balance: 1999, settings: { bettingId: "martingale" } });
    await ctx.play(LOSS, 10);
    expect([ctx.state.betStep, ctx.state.betUnit]).toEqual([1, 10]);
    server.hold = true;
    await ctx.play(WIN, 1000); // 2,989 shown while the settle is out
    expect([ctx.state.betStep, ctx.state.betUnit, suggested()]).toEqual([0, 25, "Suggested bet $25"]);
    server.refuse = true;
    vi.spyOn(console, "error").mockImplementation(() => {});
    await act(async () => { server.waiting.shift()(); });
    await tick();
    expect([ctx.player.player.credits, ctx.state.betStep, ctx.state.betUnit, suggested()]).toEqual([989, 2, 10, "Suggested bet $40"]);
  });

  it("but not over a sign-out, nor a reload: both size it from the balance then", async () => {
    const ctx = await setup({ balance: 2000, settings: { bettingId: "flat" } });
    expect(ctx.state.betUnit).toBe(20);
    await act(async () => { ctx.player.logout(); });
    await flush();
    expect(ctx.state.betUnit).toBe(0);
    server.balance = 1500; // 20 would be held here, 1.3%
    await ctx.login();
    expect([ctx.state.betUnit, suggested()]).toEqual([10, "Suggested bet $10"]);
    await ctx.play(WIN, 500); // 2,000: a unit of 10 is 0.5% of it, so it is held
    expect(ctx.state.betUnit).toBe(10);
    ctx.unmount();
    const again = await setup({ balance: server.balance, settings: { bettingId: "flat" } });
    expect([again.state.betUnit, suggested()]).toEqual([20, "Suggested bet $20"]);
  });
});

describe("the betting picker's note", () => {
  it("states the amounts for the current unit, and what a unit is, with the chips in the circle still counted", async () => {
    const ctx = await setup({ settings: { bettingId: "martingale" }, picker: "martingale" });
    const words = /^\$10, doubled after each loss up to \$320; a win goes back to \$10\./;
    expect(screen.getByText(words).textContent).toContain(SHARE);
    await ctx.bet(1000);
    expect(screen.getByText(words).textContent).toContain(SHARE);
  });

  it("leaves the unit's sentence out at a balance where $1 is over 2% of it", async () => {
    await setup({ balance: 40, settings: { bettingId: "flat" }, picker: "flat" });
    expect(screen.getByText("$1 every round.")).toBeTruthy();
    expect(document.body.textContent).not.toContain("One unit is");
  });

  it("shows Count spread's amounts for Basic + deviations", async () => {
    await setup({ balance: 10_000, settings: { strategyId: "basic-dev" }, picker: "strategy" });
    expect(screen.getByText(/^\$100, rising with the true count: \$200 at \+3, \$400 at \+4, \$800 at \+5 or more\./).textContent).toContain(SHARE);
  });

  it("keeps a saved plan's typed amounts and says nothing of units", async () => {
    await setup({ balance: 50_000, settings: { bettingId: PLAN.id }, picker: PLAN.id });
    expect(screen.getByText("Unit $40, steps 1-2, at most $400 a spot. After a win: the first step. After a loss: the next step. Past the last step it starts again.")).toBeTruthy();
    expect(document.body.textContent).not.toContain("One unit is");
  });
});
