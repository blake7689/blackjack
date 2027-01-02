import { useMemo, useRef } from "react";
import { vi } from "vitest";
import { render, act } from "@testing-library/react";
import { animations } from "./setup";
import { FlightContext } from "../context/FlightContext";
import { cardTiming } from "../utils/cardAnimation";
import { MemoryRouter, Routes, Route, useLocation } from "react-router-dom";
import { PlayerContext } from "../context/PlayerContext";
import { GameStateContext, GameActionsContext } from "../context/GameContext";
import { useNavActions } from "../hooks/useNavActions";
import { initialGameState } from "../utils/gameReducer";
import { GamePhases } from "../utils/constants/gamePhases";

export const testPlayer = { playerId: 7, userName: "tester", email: "t@example.com", firstName: "Test", lastName: "Er", credits: 100 };

export function fakePlayer(overrides = {}) {
  return {
    player: testPlayer, creditChange: null, refusedResend: null, reconnecting: false,
    login: vi.fn(), addPlayer: vi.fn(), updatePlayer: vi.fn(), deletePlayer: vi.fn(), logout: vi.fn(),
    getCredits: vi.fn(() => 100), applyCreditEvent: vi.fn(), changePassword: vi.fn(), topUp: vi.fn(), readBalance: vi.fn(async () => 0), hasUnpaidPayout: vi.fn(() => false), hasUnpaidTopUp: vi.fn(() => false), holdUnsettled: vi.fn(), giveUpRound: vi.fn(),
    ...overrides,
  };
}

export function fakeActions(overrides = {}) {
  return {
    startGame: vi.fn(), resetGame: vi.fn(), addBet: vi.fn(), undoBet: vi.fn(), clearBet: vi.fn(), deal: vi.fn(),
    hit: vi.fn(), stand: vi.fn(), double: vi.fn(), triple: vi.fn(), split: vi.fn(), surrender: vi.fn(), takeInsurance: vi.fn(), evenMoney: vi.fn(), declineOffers: vi.fn(), continueRound: vi.fn(), pauseAutoDeal: vi.fn(), resumeAutoDeal: vi.fn(),
    changeSetting: vi.fn(() => Promise.resolve()), changeSettings: vi.fn(() => Promise.resolve()), getPhase: vi.fn(() => GamePhases.NONE), hasWaitingSave: vi.fn(() => false), sendWaitingSave: vi.fn(), saveFailureTeller: vi.fn(() => vi.fn()),
    ...overrides,
  };
}

function Location() {
  const { pathname, search, hash } = useLocation();
  return <div data-testid="location">{pathname + search + hash}</div>;
}

// Renders ui with fake player and game contexts at `path`; returns the fakes for assertions. `messages` is the Table messages setting (L2-1): "all" here, so a test that
// reads the message line sees every line as it happens; a test of the Hints or Celebrations only modes passes it.
export function renderUI(ui, { player = {}, game = {}, actions = {}, path = "/", messages = "all", reactStrictMode = false } = {}) {
  const playerCtx = fakePlayer(player);
  const gameActions = fakeActions(actions);
  const gameState = { ...initialGameState, ...game };
  let settings = { ...gameState.settings, tableMessages: messages };
  Object.defineProperty(gameState, "settings", { enumerable: true, get: () => settings, set: (next) => { settings = { ...next, tableMessages: messages }; } }); // a test that swaps the whole state in (Object.assign) keeps the setting
  // A wrapper (not inline JSX) so rerender() keeps the providers.
  const wrapper = ({ children }) => (
    <MemoryRouter initialEntries={[path]}>
      <PlayerContext.Provider value={playerCtx}>
        <GameActionsContext.Provider value={gameActions}>
          <GameStateContext.Provider value={gameState}>
            <Routes><Route path="*" element={<>{children}<Location /></>} /></Routes>
          </GameStateContext.Provider>
        </GameActionsContext.Provider>
      </PlayerContext.Provider>
    </MemoryRouter>
  );
  return { ...render(ui, { wrapper, reactStrictMode }), playerCtx, gameActions, gameState };
}

// A board's flight context, a shoe to fly from and the layer the copies fly in. `enabled` false is the board's first render.
const defaultTiming = cardTiming(1000);
export function Flight({ children, enabled = true, timing = defaultTiming }) {
  const layerRef = useRef(null);
  const value = useMemo(() => ({ enabled, layerRef, timing }), [enabled, timing]);
  return (
    <FlightContext.Provider value={value}>
      <div className="deck-stack" />
      <div className="flight-layer" ref={layerRef} />
      {children}
    </FlightContext.Provider>
  );
}

// Fires every animation's onfinish once (a flight that lands starts a flip, so repeat until nothing is left), inside act.
export function finishAnimations() {
  let fired;
  do {
    fired = false;
    act(() => {
      animations.filter((a) => a.onfinish && !a.fired && !a.cancelled).forEach((a) => { a.fired = true; a.onfinish(); fired = true; });
    });
  } while (fired);
}

// Lets every timer run, then every animation finish: the opening deal is over and all cards are on the table face up.
export function settleDeal(ms = 10_000) {
  act(() => { vi.advanceTimersByTime(ms); });
  finishAnimations();
  act(() => { vi.advanceTimersByTime(ms); });
}

// The three moves useNavActions gives Home, Settings and the table's menu (the global Header is gone, L1-12), as plain buttons with its confirm dialog.
export function NavButtons() {
  const { goHome, goSettings, logOut, confirm } = useNavActions();
  return <><button onClick={goHome}>Nav Home</button><button onClick={() => goSettings()}>Nav Settings</button><button onClick={logOut}>Nav Log out</button>{confirm}</>;
}
