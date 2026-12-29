// The reported round (#252): split 3s against a 2 with Basic + deviations. The first hand (3, 9) is a hit; the second (3, king) is a stand
// at count -1. Through the real table, the tip never says Hit while the second hand is played, and the after-round line says the same.
import { Profiler } from "react";
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { GameProvider } from "../providers/GameProvider";
import GameBoard from "../components/GameBoard/GameBoard";
import { PlayerContext } from "../context/PlayerContext";
import { fakePlayer, finishAnimations } from "./testUtils";

// Round 1 (to move the count): 10, 10 against 10, 9 = -3. Round 2: 3, 2 up, 3, hole 7; split: 9 to hand 1, its hit 8, king to hand 2,
// its hit 10, the dealer's draw 10. With the king out the count is -1.
const CODES = vi.hoisted(() => ["10", "10", "10", "9", "3", "2", "3", "7", "9", "8", "king", "10", "10"]);
vi.mock("../utils/cards", async (importOriginal) => {
  const actual = await importOriginal();
  const deck = actual.buildDeck(0);
  let n = 0;
  return { ...actual, createShoe: () => CODES.map((rank) => ({ ...deck.find((c) => c.rank === rank), id: `split-${n++}` })) };
});
const settings = { v: 5, deckCount: 6, dealerHitsSoft17: false, surrender: "none", showOdds: true, strategyHelp: "coach", strategyId: "basic-dev", tableMessages: "all", currency: "USD" };
vi.mock("../utils/playerEngine", () => ({ getSettings: () => Promise.resolve(settings), saveSettings: () => Promise.resolve(), getStrategies: () => Promise.resolve([]), getBettingStrategies: () => Promise.resolve([]) }));
vi.mock("../utils/api", () => ({ getToken: () => "token" }));

const flush = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); });
const tipText = () => document.querySelector(".tip-text")?.textContent ?? "";
const key = (hotkey) => document.querySelector(`.dock button[aria-keyshortcuts="${hotkey}"]`);
const open = (button) => !!button && button.getAttribute("aria-disabled") !== "true";
const inPlay = () => document.querySelector(".seat.active .player-hand")?.getAttribute("aria-label") ?? "";
// Lets the automatic steps and the flights run until `done` holds.
function until(done, what) {
  for (let i = 0; i < 400 && !done(); i++) {
    act(() => { vi.advanceTimersByTime(100); });
    finishAnimations();
  }
  expect(done(), what).toBe(true);
}

afterEach(() => vi.useRealTimers());

describe("split 3s against a 2, the reported round", () => {
  it("says Stand, never Hit, at every moment Hit is open on the second hand, and the round tip agrees", async () => {
    vi.useFakeTimers();
    const seen = []; // [hand in play, tip words] at every commit with the Hit key open
    const record = () => {
      if (open(key("H"))) seen.push([document.querySelector(".seat.active .player-hand").getAttribute("aria-label"), tipText()]);
    };
    const player = fakePlayer({ getCredits: () => 100, applyCreditEvent: (event, answer) => { if (event.kind === "bet") answer(event.seq, "confirmed"); } });
    render(
      <MemoryRouter initialEntries={["/game"]}><PlayerContext.Provider value={player}><GameProvider>
        <Profiler id="table" onRender={record}><GameBoard /></Profiler>
      </GameProvider></PlayerContext.Provider></MemoryRouter>,
    );
    await flush();
    const press = (hotkey) => {
      until(() => open(key(hotkey)), `${hotkey} open`);
      fireEvent.click(key(hotkey));
    };
    const bet = () => {
      until(() => !!document.querySelector('.dock-in[data-face="betting"] .rack-wrap:not(.off)'), "betting");
      fireEvent.click(screen.getByRole("button", { name: /^Bet spot 1/ }));
      press("Space"); // Deal
    };

    bet();
    press("S"); // 20
    press("Space"); // Next hand
    bet();
    press("P");
    until(() => open(key("H")) && inPlay().startsWith("Hand 1:"), "hand 1's turn");
    expect(tipText()).toBe("Hit");
    press("H"); // 3, 9 + 8 = 20
    press("S");
    until(() => open(key("H")) && inPlay().startsWith("Hand 2:"), "hand 2's turn");
    expect(tipText()).toBe("Stand");
    press("H"); // against the tip: 3, king, 10 busts
    until(() => tipText().includes("count"), "the round's line");

    const second = seen.filter(([hand]) => hand.startsWith("Hand 2:"));
    expect(second.length).toBeGreaterThan(0);
    for (const [hand, tip] of second) {
      expect(hand).toMatch(/^Hand 2: 3 of \w+, king of \w+, 13$/);
      expect(tip).toBe("Stand");
    }
    // nothing said while hand 1 was open belonged to hand 2: Hit on its 12, Stand on its 20
    const first = seen.filter(([hand]) => /^Hand 1: .*, (12|20)$/.test(hand));
    expect(first.some(([hand]) => hand.endsWith(", 12"))).toBe(true);
    for (const [hand, tip] of first) expect(tip, hand).toBe(hand.endsWith(", 12") ? "Hit" : "Stand");
    expect(tipText()).toMatch(/at count -1, stand on 13 against a 2\./i);
  });
});
