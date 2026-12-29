import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, screen } from "@testing-library/react";
import { renderUI, Flight, finishAnimations, settleDeal } from "./testUtils";
import { animations } from "./setup";
import DealerArea from "../components/DealerArea/DealerArea";
import PlayerHand from "../components/Playerhand/PlayerHand";
import GameBoard from "../components/GameBoard/GameBoard";
import { EASING, GLIDE, cardTiming, hold, landed, queue, reserve, spots } from "../utils/cardAnimation";
import { stackedShoe, realCards, outOfCards } from "../utils/_tests_/stackedShoe";
import { HandStatus } from "../utils/constants/handStatus";
import { HandResult } from "../utils/constants/handResult";
import { GamePhases } from "../utils/constants/gamePhases";
import { initialGameState, gameReducer } from "../utils/gameReducer";

const timing = cardTiming(1000);
const advance = (ms) => act(() => { vi.advanceTimersByTime(ms); });
const flights = () => animations.filter((a) => a.el.classList.contains("fly-copy") && a.options.fill === "forwards"); // the flight itself (the lift on the copy has no fill)
const turns = () => animations.filter((a) => a.el.classList.contains("fly-inner") && a.el.closest(".fly-copy")); // a dealt card turning over as it lands
const flips = () => animations.filter((a) => a.el.classList.contains("fly-inner") && !a.el.closest(".fly-copy")); // a card flipping in place (a face that arrives later)
const TURN_AT = timing.slide * 0.8; // a dealt card starts turning at 80 % of its flight
const glides = () => animations.filter((a) => a.frames[0]?.translate !== undefined);
const pill = (c) => c.querySelector(".pill")?.textContent ?? ""; // the total pill: empty until a card has landed
const amount = (c) => c.querySelector(".amt").textContent;

let tags = 0;
const mkHand = (cards, extra = {}) => ({
  tag: `h${tags++}`, cards, hiddenCards: [], bet: 10, status: HandStatus.PLAYING, result: HandResult.NONE,
  totals: [20], total: 20, isBusted: false, isBlackjack: false, ...extra,
});
const handProps = { index: 0, active: true, gamePhase: GamePhases.DEALER_TURN, handCount: 1, maxSplitHands: 0, credits: 1000 };

// One card at a time: the next flight starts once the previous has landed and turned over.
function landNext() {
  for (let i = 0; i < 80 && !turns().some((a) => !a.fired); i++) advance(50); // the queue starts the next flight when the last is done
  const turn = turns().find((a) => !a.fired);
  act(() => { turn.fired = true; turn.onfinish(); });
  finishAnimations();
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("PlayerHand with a face-down double", () => {
  it("only the hidden card is sideways; the visible cards keep their keys and nothing flies a second time at the reveal", () => {
    const error = vi.spyOn(console, "error");
    const [six, five, king] = stackedShoe(["6", "5", "K"]);
    const down = mkHand([six, five], { isDouble: true, hiddenCards: [king], status: HandStatus.DONE, totals: [11], bet: 20 });
    const ui = (h) => <Flight><PlayerHand {...handProps} hand={h} /></Flight>;
    const { container, rerender } = renderUI(ui(down));
    settleDeal();
    const before = [...container.querySelectorAll(".fly-card")];
    expect(before).toHaveLength(3);
    expect(before.map((el) => el.style.rotate)).toEqual(["", "", "90deg"]);
    expect(before.map((el) => el.parentElement.dataset.fk)).toEqual([six.id, five.id, "dbl"]);
    expect(flights()).toHaveLength(3); // each card flew once, in its first mount
    expect(error).not.toHaveBeenCalled(); // no duplicate key warning

    rerender(ui(mkHand([six, five, king], { ...down, tag: down.tag, hiddenCards: [], cards: [six, five, king] })));
    const after = [...container.querySelectorAll(".fly-card")];
    expect(after).toHaveLength(3);
    after.forEach((el, i) => expect(el).toBe(before[i])); // same elements: nothing remounted
    expect(after.map((el) => el.style.rotate)).toEqual(["", "", "90deg"]);
    expect(after.map((el) => el.parentElement.dataset.fk)).toEqual([six.id, five.id, "dbl"]);
    expect(flights()).toHaveLength(3); // no second launch
    expect(container.querySelector(".flight-layer").children).toHaveLength(0);
    expect(turns()).toHaveLength(2); // the two cards turned over as they landed ...
    expect(flips()).toHaveLength(3); // ... (jsdom's clock landed them first, so they flipped in place too) and the double's new face
    expect(after[2].querySelector("img.fly-front").getAttribute("alt")).toBe("king of hearts");
    finishAnimations();
    expect(after[2].classList.contains("up")).toBe(true);
    expect(landed.ids.has(king.id)).toBe(true);
    expect(error).not.toHaveBeenCalled();
  });

  it("a double already face up has only its last card sideways", () => {
    const [six, five, king] = stackedShoe(["6", "5", "K"]);
    const { container } = renderUI(<Flight enabled={false}><PlayerHand {...handProps} hand={mkHand([six, five, king], { isDouble: true })} /></Flight>);
    expect([...container.querySelectorAll(".fly-card")].map((el) => el.style.rotate)).toEqual(["", "", "90deg"]);
  });
});

describe("PlayerHand after a mid-round refill with real shoes (#197)", () => {
  it("a card with the face of one already down is not in the total until it lands itself", () => {
    const [two, three, four] = realCards(["2", "hearts"], ["3", "diamonds"], ["4", "clubs"]);
    const [again] = realCards(["2", "hearts"]); // from the next shoe
    const ui = (cards) => <Flight><PlayerHand {...handProps} hand={mkHand(cards, { tag: "refilled" })} /></Flight>;
    const { container, rerender } = renderUI(ui([two, three, four]));
    settleDeal();
    expect(pill(container)).toBe("9");

    rerender(ui([two, three, four, again]));
    expect(pill(container)).toBe("9");
    expect(landed.ids.has(again.id)).toBe(false);
    settleDeal();
    expect(landed.ids.has(again.id)).toBe(true);
    expect(pill(container)).toBe("11");
  });
});

describe("DealerArea hole card", () => {
  it("keeps its element from face down to face up: it flips in place and does not fly again", () => {
    const [ten, ace] = stackedShoe(["10", "A"]);
    const up = { cards: [ten], dealerDisplayTotal: 10 };
    const { container, rerender } = renderUI(<Flight><DealerArea dealer={up} hiddenCount={1} /></Flight>);
    settleDeal();
    const [upEl, holeEl] = container.querySelectorAll(".fly-card");
    expect(holeEl.querySelector("img")).toBeNull();
    expect(flights()).toHaveLength(2);
    expect(pill(container)).toBe("10");

    rerender(<Flight><DealerArea dealer={{ cards: [ten, ace], dealerDisplayTotal: 21, isBlackjack: true }} hiddenCount={0} /></Flight>);
    const now = container.querySelectorAll(".fly-card");
    expect([now[0], now[1]]).toEqual([upEl, holeEl]);
    expect(flights()).toHaveLength(2);
    expect(pill(container)).toBe("10"); // the new card has not finished turning over
    finishAnimations();
    expect(pill(container)).toBe("Blackjack!");
  });
});

describe("totals count only cards that have landed", () => {
  it("DealerArea: '-' with none, the landed cards' total in between, the final total and labels after the last", () => {
    const dealer = { cards: stackedShoe(["10", "9"]), dealerDisplayTotal: 19, isBusted: false, isBlackjack: false };
    const { container } = renderUI(<Flight><DealerArea dealer={dealer} /></Flight>);
    expect(pill(container)).toBe("");
    landNext();
    expect(pill(container)).toBe("10");
    landNext();
    expect(pill(container)).toBe("19");
  });

  it("PlayerHand: with several hands the result tag waits for every card; the bet shows until then", () => {
    const cards = stackedShoe(["A", "6", "K"]);
    const h = mkHand(cards, { totals: [17], isBusted: true, result: HandResult.LOSE, status: HandStatus.DONE });
    const { container } = renderUI(<Flight><PlayerHand {...handProps} multi gamePhase={GamePhases.POST_ROUND} hand={h} /></Flight>);
    expect(pill(container)).toBe("");
    expect(amount(container)).toBe("$10");
    landNext();
    expect(pill(container)).toBe("1/11"); // an ace on its own is soft
    landNext();
    expect(pill(container)).toBe("7/17");
    expect(amount(container)).toBe("$10");
    landNext();
    expect(pill(container)).toBe("17");
    expect(amount(container)).toBe("BUST");
  });

  it("a hand re-rendered with a card that has not landed shows the total of the landed ones", () => {
    const [ten, nine, two] = stackedShoe(["10", "9", "2"]);
    const ui = (cards, totals) => <Flight><PlayerHand {...handProps} hand={mkHand(cards, { tag: "same", totals })} /></Flight>;
    const { container, rerender } = renderUI(ui([ten, nine], [19]));
    settleDeal();
    expect(pill(container)).toBe("19");
    rerender(ui([ten, nine, two], [21]));
    expect(pill(container)).toBe("19"); // the hit card is on its way
    settleDeal();
    expect(pill(container)).toBe("21");
  });
});

describe("useSmoothRow", () => {
  const [a, b] = stackedShoe(["5", "6"]);
  const lefts = {};
  const tops = {};
  beforeEach(() => {
    Object.keys(lefts).forEach((k) => delete lefts[k]);
    Object.keys(tops).forEach((k) => delete tops[k]);
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function rect() {
      return { left: lefts[this.dataset?.fk] ?? 0, top: tops[this.dataset?.fk] ?? 0, width: 50, height: 70 };
    });
  });
  const ui = (cards, flight) => <Flight {...flight}><PlayerHand {...handProps} hand={mkHand(cards, { tag: "row" })} /></Flight>;

  it("glides a card that was already there to its new place when another joins the row", () => {
    lefts[a.id] = 100;
    const { rerender } = renderUI(ui([a]));
    settleDeal();
    rerender(ui([a])); // measured at its settled place
    expect(glides()).toHaveLength(0);
    lefts[a.id] = 60; // the row re-centres around the new card
    rerender(ui([a, b]));
    expect(glides()).toHaveLength(1);
    expect(glides()[0].frames).toEqual([{ translate: "40px 0px" }, { translate: "0 0" }]);
    expect(glides()[0].options).toEqual({ duration: GLIDE, easing: EASING });
    expect(glides()[0].el.dataset.fk).toBe(a.id); // the new card does not glide: it flies
  });

  it("glides in y too (#147): a card that moved up or down as the row changed glides from where it was, x and y together", () => {
    lefts[a.id] = 100; tops[a.id] = 200;
    const { rerender } = renderUI(ui([a]));
    settleDeal();
    rerender(ui([a])); // measured at its settled place
    expect(glides()).toHaveLength(0);
    lefts[a.id] = 100; tops[a.id] = 150; // only y changed (the count changed: a card joined)
    rerender(ui([a, b]));
    expect(glides()).toHaveLength(1);
    expect(glides()[0].frames).toEqual([{ translate: "0px 50px" }, { translate: "0 0" }]);
    lefts[a.id] = 90; tops[a.id] = 170;
    rerender(ui([a, b, b]));
    expect(glides().at(-1).frames).toEqual([{ translate: "10px -20px" }, { translate: "0 0" }]);
  });

  it("no glide in y when the count has not changed (a scroll or resize moved the row), or the move is a pixel or less", () => {
    lefts[a.id] = 100; tops[a.id] = 200;
    const { rerender } = renderUI(ui([a]));
    settleDeal();
    rerender(ui([a]));
    tops[a.id] = 120; // moved, but no card joined
    rerender(ui([a]));
    expect(glides()).toHaveLength(0);
    tops[a.id] = 120.5; // a card joined, but y moved half a pixel and x not at all
    rerender(ui([a, b]));
    expect(glides()).toHaveLength(0);
  });

  it("does not glide when the row moves between renders but no card joined (a scroll or resize)", () => {
    lefts[a.id] = 100;
    const { rerender } = renderUI(ui([a]));
    settleDeal();
    rerender(ui([a]));
    lefts[a.id] = 40;
    rerender(ui([a]));
    expect(glides()).toHaveLength(0);
  });

  it("finishes a glide in progress before measuring, and ignores moves of a pixel or less", () => {
    lefts[a.id] = 100;
    const { rerender } = renderUI(ui([a]));
    settleDeal();
    const finish = vi.fn();
    vi.spyOn(Element.prototype, "getAnimations").mockReturnValue([{ finish }]);
    lefts[a.id] = 100.5;
    rerender(ui([a, b]));
    expect(finish).toHaveBeenCalled();
    expect(glides()).toHaveLength(0);
  });

  it("does not glide under reduced motion", () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    lefts[a.id] = 100;
    const { rerender } = renderUI(ui([a]));
    rerender(ui([a]));
    lefts[a.id] = 60;
    rerender(ui([a, b]));
    expect(animations).toHaveLength(0);
  });

  // #193: the seats row scrolls between renders (useSeatsScroll, with no re-render of the hand): every rect moves, no card does.
  describe("in a scrolled seats row (#193)", () => {
    let scrolled;
    const row = (cards) => <Flight><div className="seats"><PlayerHand {...handProps} hand={mkHand(cards, { tag: "row" })} /></div></Flight>;
    const settled = () => {
      scrolled = 0;
      vi.spyOn(Element.prototype, "scrollLeft", "get").mockImplementation(function left() { return this.classList.contains("seats") ? scrolled : 0; });
      lefts[a.id] = 300;
      const view = renderUI(row([a]));
      settleDeal();
      view.rerender(row([a]));
      return view;
    };

    it("a card added after the row scrolled glides nothing: rect and scrollLeft moved equal and opposite", () => {
      const { rerender } = settled();
      scrolled = 285;
      lefts[a.id] = 15;
      rerender(row([a, b]));
      expect(glides()).toHaveLength(0);
      expect(spots.get(a.id).x).toBe(300); // remembered without the scroll
    });

    it("a real layout move still glides, by the layout move alone", () => {
      const { rerender } = settled();
      scrolled = 285;
      lefts[a.id] = 15 - 30; // scrolled by 285, and the hand re-centred 30 px to the left
      rerender(row([a, b]));
      expect(glides().map((g) => g.frames[0].translate)).toEqual(["30px 0px"]);
    });
  });

  it("does not glide on the board's first render", () => {
    lefts[a.id] = 100;
    const { rerender } = renderUI(ui([a], { enabled: false }));
    rerender(ui([a], { enabled: false }));
    lefts[a.id] = 60;
    rerender(ui([a, b], { enabled: false }));
    expect(animations).toHaveLength(0);
  });
});

describe("GameBoard flights", () => {
  const playing = {
    phase: GamePhases.PLAYER_TURN,
    hands: [mkHand(stackedShoe(["8", "8"]), { tag: "a" })],
    dealer: { cards: stackedShoe(["10"]), dealerDisplayTotal: 10 },
    shoe: stackedShoe(["2", "3"]),
  };

  it("cards on the table at the board's first render never fly; a card added later does, at Rate of Play", () => {
    const { container, gameState, rerender } = renderUI(<GameBoard />, { game: { ...playing, settings: { ...initialGameState.settings, playTimeout: 250 } } });
    advance(5000);
    expect(animations).toHaveLength(0);
    expect(container.querySelector(".flight-layer").children).toHaveLength(0);
    Object.assign(gameState, { hands: [mkHand([...playing.hands[0].cards, ...stackedShoe(["3"])], { tag: "a" })] });
    rerender(<GameBoard />);
    advance(0);
    expect(flights()).toHaveLength(1);
    expect(flights()[0].options.duration).toBe(cardTiming(250).slide);
  });

  it("is busy while a card is on its way: the table says Dealing, the keys wait (aria-disabled, not hidden), then it frees up", () => {
    const { container } = renderUI(<GameBoard />, { game: playing });
    expect(container.querySelector(".board").classList.contains("busy")).toBe(false);
    expect(screen.getByText("Your move")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Hit" }).getAttribute("aria-disabled")).toBeNull();
    act(() => { reserve(performance.now() + 2000); });
    expect(container.querySelector(".board").classList.contains("busy")).toBe(true);
    expect(screen.getByText("Dealing")).toBeTruthy();
    expect(screen.queryByText("Your move")).toBeNull();
    for (const name of ["Hit", "Stand", "Double", "Split"]) expect(screen.getByRole("button", { name }).getAttribute("aria-disabled")).toBe("true"); // dimmed, still there
    expect(container.querySelector(".board.busy .options-wrap")).not.toBeNull(); // .board.busy .options-wrap { pointer-events: none }
    act(() => { reserve(performance.now() + 3000); }); // a later end replaces the check, it does not stack
    advance(2100);
    expect(container.querySelector(".board").classList.contains("busy")).toBe(true);
    advance(1000);
    expect(container.querySelector(".board").classList.contains("busy")).toBe(false);
    expect(screen.getByText("Your move")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Hit" }).getAttribute("aria-disabled")).toBeNull();
  });

  const busy = (c) => c.querySelector(".board").classList.contains("busy");
  // In small steps: an effect runs when its act ends, so one big jump would start a flip at the end of the jump.
  const run = (ms) => { for (let i = 0; i < ms / 50; i++) advance(50); };

  it("stays busy once the reserved time has passed, until the browser says the card is done (#72)", () => {
    const { container } = renderUI(<GameBoard />, { game: playing });
    let release;
    act(() => { release = hold(); });
    expect(queue.free).toBeLessThanOrEqual(performance.now()); // nothing reserved: the clock alone would say free
    expect(busy(container)).toBe(true);
    expect(screen.getByText("Dealing")).toBeTruthy();
    expect(screen.queryByText("Your move")).toBeNull();
    advance(60_000);
    expect(busy(container)).toBe(true);
    act(() => { release(); });
    expect(busy(container)).toBe(false);
    expect(screen.getByText("Your move")).toBeTruthy();
  });

  it("stays busy past the clock while a hold is open, and frees up when the last one goes", () => {
    const { container } = renderUI(<GameBoard />, { game: playing });
    let first, second;
    act(() => { reserve(performance.now() + 500); first = hold(); second = hold(); });
    advance(2000);
    expect(busy(container)).toBe(true);
    act(() => { first(); });
    expect(busy(container)).toBe(true);
    act(() => { second(); });
    expect(busy(container)).toBe(false);
  });

  it("a flying face-down card keeps the board busy after its reserved time, until it lands", () => {
    const [ten, up] = stackedShoe(["10", "7"]);
    const { container, gameState, rerender } = renderUI(<GameBoard />, { game: { ...playing, dealer: { cards: [ten], dealerDisplayTotal: 10 } } });
    advance(5000);
    expect(busy(container)).toBe(false);
    // The hole card joins (dealOrder 3): it reserves 3 staggers and its flight, but lands only 150 ms after its flight should have ended.
    Object.assign(gameState, { dealerHole: { cards: [up] } });
    rerender(<GameBoard />);
    expect(busy(container)).toBe(true);
    advance(3 * timing.stagger + timing.slide + 20);
    expect(queue.free).toBeLessThan(performance.now());
    expect(busy(container)).toBe(true);
    expect(screen.getByText("Dealing")).toBeTruthy();
    advance(150);
    expect(busy(container)).toBe(false);
  });

  it("a card that has flown but not finished flipping keeps the board busy past the clock; its onfinish frees it", () => {
    const { container, gameState, rerender } = renderUI(<GameBoard />, { game: playing });
    advance(5000);
    Object.assign(gameState, { hands: [mkHand([...playing.hands[0].cards, ...stackedShoe(["3"])], { tag: "a" })] });
    rerender(<GameBoard />);
    advance(0);
    expect(busy(container)).toBe(true);
    run(timing.slide + 150 + timing.flip + timing.gap + 1000); // the landing timer ran, the flip was started in place, the browser never reported the turn or the flip as finished
    expect(flips()).toHaveLength(1);
    expect(queue.free).toBeLessThan(performance.now());
    expect(busy(container)).toBe(true);
    expect(screen.getByText("Dealing")).toBeTruthy();
    finishAnimations();
    expect(busy(container)).toBe(false);
    expect(screen.getByText("Your move")).toBeTruthy();
  });

  describe.each([250, 1000, 5000])("opening deal at Rate of Play %i ms", (T) => {
    const t = cardTiming(T);
    const settings = { ...initialGameState.settings, playTimeout: T };

    it("is busy until every card has landed and flipped, however late the frames, then not", () => {
      const [pA, dUp, pB, hole] = stackedShoe(["9", "10", "7", "A"]);
      const { container, gameState, rerender } = renderUI(<GameBoard />, {
        game: { phase: GamePhases.PRE_DEAL, hands: [], dealer: { cards: [] }, dealerHole: { cards: [] }, settings, seenIds: ["seen"] }, // already in play: no shuffle on opening
      });
      advance(100);
      const spot = { phase: GamePhases.PLAYER_TURN, settings };
      Object.assign(gameState, {
        ...spot,
        hands: [mkHand([{ ...pA, dealOrder: 0 }, { ...pB, dealOrder: 2 }], { tag: "a" })],
        dealer: { cards: [{ ...dUp, dealOrder: 1 }], dealerDisplayTotal: 10 },
        dealerHole: { cards: [hole] },
      });
      rerender(<GameBoard />);
      expect(busy(container)).toBe(true);
      expect(screen.getByText("Dealing")).toBeTruthy();
      // Far past the last reservation (the hole card's slot, 3 staggers on), with no onfinish from the browser.
      run(3 * t.stagger + t.stagger + t.flip + t.gap + t.slide + 1000);
      expect(queue.free).toBeLessThan(performance.now());
      expect(flights()).toHaveLength(4);
      expect(busy(container)).toBe(true); // three faces are still turning
      expect(screen.getByText("Dealing")).toBeTruthy();
      run(60_000);
      expect(busy(container)).toBe(true);
      finishAnimations();
      expect(busy(container)).toBe(false);
      expect(queue.holds.size).toBe(0);
      expect(screen.getByText("Your move")).toBeTruthy();
    });
  });

  it("busy only changes the message during the player's turn", () => {
    const { container } = renderUI(<GameBoard />, { game: { ...playing, phase: GamePhases.DEALER_TURN } });
    act(() => { reserve(performance.now() + 2000); });
    expect(container.querySelector(".board").classList.contains("busy")).toBe(true);
    expect(screen.getByText("Dealer plays")).toBeTruthy();
  });

  it("leaving while busy stops the check (no update after unmount)", () => {
    const { unmount } = renderUI(<GameBoard />, { game: playing });
    act(() => { reserve(performance.now() + 2000); });
    unmount();
    expect(queue.listeners.size).toBe(0);
    expect(() => advance(5000)).not.toThrow();
  });

  it("clears the landed cards at PRE_DEAL", () => {
    renderUI(<GameBoard />, { game: { ...playing, phase: GamePhases.PRE_DEAL, hands: [], dealer: { cards: [] } } });
    landed.ids.add("left-over");
    const { rerender, gameState } = renderUI(<GameBoard />, { game: { ...playing, phase: GamePhases.PLAYER_TURN } });
    expect(landed.ids.has("left-over")).toBe(true);
    Object.assign(gameState, { phase: GamePhases.PRE_DEAL });
    rerender(<GameBoard />);
    expect(landed.ids.size).toBe(0);
  });

  it("keeps a hand's element when the hands before it change (hands are keyed by tag)", () => {
    const first = mkHand(stackedShoe(["8", "8"]), { tag: "a" });
    const second = mkHand(stackedShoe(["9", "9"]), { tag: "b" });
    const { container, gameState, rerender } = renderUI(<GameBoard />, { game: { ...playing, hands: [first, second] } });
    const [elA] = container.querySelectorAll(".player-hand");
    Object.assign(gameState, { hands: [second, first] });
    rerender(<GameBoard />);
    expect(container.querySelectorAll(".player-hand")[1]).toBe(elA);
  });
});

describe("offers and the peek (#91)", () => {
  const step = (state, action) => gameReducer(state, { refill: outOfCards, credits: 1000, ...action });
  const atOffers = (codes = ["10", "A", "6", "K"]) => [{ type: "ADD_BET", amount: 10 }, { type: "DEAL" }, { type: "DEAL_DONE" }].reduce(step, step(initialGameState, { type: "START_GAME", shoe: stackedShoe(codes) }));
  const busy = (c) => c.querySelector(".board").classList.contains("busy");

  it("while the dealt cards are still moving, OFFERS reads Dealing and its keys wait in the busy board (aria-disabled); then the question and the keys", () => {
    const { container } = renderUI(<GameBoard />, { game: atOffers() });
    expect(screen.getByText("Insurance?")).toBeTruthy();
    act(() => { reserve(performance.now() + 2000); });
    expect(busy(container)).toBe(true);
    expect(screen.getByText("Dealing")).toBeTruthy();
    expect(screen.queryByText("Insurance?")).toBeNull();
    expect(container.querySelector(".board.busy .options-wrap")).not.toBeNull(); // .board.busy .options-wrap { pointer-events: none }
    const keys = ["Insurance $5", "No thanks"].map((name) => screen.getByRole("button", { name }));
    expect(keys.map((k) => k.getAttribute("aria-disabled"))).toEqual(["true", "true"]);
    advance(2100);
    expect(busy(container)).toBe(false);
    expect(screen.getByText("Insurance?")).toBeTruthy();
    expect(keys.map((k) => k.getAttribute("aria-disabled"))).toEqual([null, null]);
  });

  it("the hole card keeps its element from OFFERS through the peek: it flips in place and does not fly again", () => {
    const offered = atOffers();
    const peeked = step(step(offered, { type: "DECLINE_OFFERS" }), { type: "PEEK" });
    expect(peeked.dealer.isBlackjack).toBe(true);
    const { container, rerender } = renderUI(<Flight><DealerArea dealer={offered.dealer} hiddenCount={offered.dealerHole.cards.length} /></Flight>);
    settleDeal();
    const [upEl, holeEl] = container.querySelectorAll(".fly-card");
    expect(holeEl.querySelector("img")).toBeNull();
    expect(flights()).toHaveLength(2);

    rerender(<Flight><DealerArea dealer={peeked.dealer} hiddenCount={peeked.dealerHole.cards.length} /></Flight>);
    const now = container.querySelectorAll(".fly-card");
    expect([now[0], now[1]]).toEqual([upEl, holeEl]);
    expect(flights()).toHaveLength(2); // nothing flew a second time
    finishAnimations();
    expect(screen.getByAltText("king of hearts")).toBeTruthy();
    expect(pill(container)).toBe("Blackjack!");
  });
});

// #193: a split can narrow the cards (tight seats) and turn scrolling on. Both must be in the DOM before any card measures itself, or the cards remember
// (and glide or fly to) a layout that is replaced in the same commit.
describe("GameBoard: the layout is final before the cards measure (#193)", () => {
  const SEAT_WIDTH = [0, 360, 180, 100]; // px, by seat count: only three seats are too narrow for the side stacks
  let offsetWidth;
  beforeEach(() => {
    offsetWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetWidth");
    Object.defineProperty(HTMLElement.prototype, "offsetWidth", { configurable: true, get() { return this.classList.contains("spot") ? 60 : this.classList.contains("stack") ? 30 : 0; } });
    vi.spyOn(Element.prototype, "clientWidth", "get").mockImplementation(function width() {
      return this.classList.contains("seat") ? SEAT_WIDTH[this.parentElement.children.length] : 375;
    });
  });
  afterEach(() => {
    if (offsetWidth) Object.defineProperty(HTMLElement.prototype, "offsetWidth", offsetWidth);
    else delete HTMLElement.prototype.offsetWidth;
  });

  const hands = ["a", "b", "c"].map((tag) => mkHand(stackedShoe(["8", "3"]), { tag }));
  const dealer = { cards: stackedShoe(["10"]), dealerDisplayTotal: 10 }; // like the reducer, a split keeps the dealer object: only the seat count tells DealerArea
  const table = (n) => ({ phase: GamePhases.PLAYER_TURN, hands: hands.slice(0, n), dealer, shoe: stackedShoe(["2", "3"]) });

  it("on a split that makes the seats tight and scrolling, every card measures with .tight, .scroll and the narrower --cw applied, and the dealer's card glides in that commit", () => {
    const measured = [];
    let record = false;
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function rect() {
      const box = { left: 0, top: 0, width: 50, height: 70, right: 100, bottom: 70 };
      const stage = this.closest(".stage-in");
      const seats = stage?.querySelector(".seats");
      if (this.classList.contains("cw-probe")) return { ...box, width: seats?.classList.contains("tight") ? 47 : 63 }; // GameBoard.css: tight seats narrow the cards
      if (this === seats) return { ...box, right: 375 };
      if (this.classList.contains("hand") && seats?.children.length === 3) return { ...box, right: 9999 }; // three seats spill past the row
      if (this.classList.contains("fan-slot")) {
        if (record && this.closest(".seats")) {
          measured.push({ tight: seats.classList.contains("tight"), scroll: seats.classList.contains("scroll"), cw: stage.style.getPropertyValue("--cw") });
        }
        if (this.closest(".dealer-area")) return { ...box, left: stage.style.getPropertyValue("--n") === "3" ? 170 : 200 };
      }
      return box;
    });
    const { container, gameState, rerender } = renderUI(<GameBoard />, { game: table(2) });
    advance(10_000);
    finishAnimations();
    const seats = container.querySelector(".seats");
    expect(seats.className).not.toMatch(/tight|scroll/);
    expect(container.querySelector(".stage-in").style.getPropertyValue("--cw")).toBe("63px");
    animations.length = 0;
    record = true;
    Object.assign(gameState, table(3));
    rerender(<GameBoard />);
    expect(seats.classList.contains("tight") && seats.classList.contains("scroll")).toBe(true);
    expect(measured.length).toBeGreaterThanOrEqual(2); // the split-off hand's cards at least (memoized hands with unchanged props do not re-render)
    expect(measured.filter((m) => !m.tight || !m.scroll || m.cw !== "47px")).toEqual([]);
    // the memoized dealer area measures in this commit too: its card glides now, not from a stale spot at the dealer's next card
    expect(glides().filter((g) => g.el.closest(".dealer-area")).map((g) => g.frames[0].translate)).toEqual(["30px 0px"]);
  });
});
