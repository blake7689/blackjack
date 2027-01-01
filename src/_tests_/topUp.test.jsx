import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { screen, fireEvent, act, within } from "@testing-library/react";
import { render } from "@testing-library/react";
import { renderUI, testPlayer, fakePlayer } from "./testUtils";
import { PlayerContext } from "../context/PlayerContext";
import TopBar from "../components/TopBar/TopBar";
import GameBoard from "../components/GameBoard/GameBoard";
import TopUpPrompt from "../components/TopUpPrompt/TopUpPrompt";
import { GamePhases } from "../utils/constants/gamePhases";

// Hidden top-up (#90). The real code is never written in this repo: every test types this arbitrary stand-in.
const CODE = "dummy-code-123";
const dialog = () => screen.queryByRole("dialog");
const input = () => screen.getByLabelText("Code");
const deferred = () => {
  let resolve;
  const promise = new Promise((res) => { resolve = res; });
  return { promise, resolve };
};

describe("The balance (TopBar): hidden taps", () => {
  const low = { player: { player: { ...testPlayer, credits: 50 } } };
  // The 7th tap asks the server first (#260): every tap run waits for that answer, so "no prompt" is never only "not yet".
  const tap = async (times, gapMs = 0) => {
    for (let i = 0; i < times; i++) {
      fireEvent.click(screen.getByText("Balance"));
      if (gapMs) act(() => { vi.advanceTimersByTime(gapMs); });
    }
    await act(async () => {});
  };
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("7 quick taps open the prompt; 6 do nothing", async () => {
    renderUI(<TopBar tapEnabled />, low);
    await tap(6);
    expect(dialog()).toBeNull();
    await tap(1);
    expect(dialog()).not.toBeNull();
  });

  it("the 7 taps must fit inside 3 s: a span of 2994 ms opens, 3000 ms does not", async () => {
    renderUI(<TopBar tapEnabled />, low);
    await tap(6, 499); // the 7th tap lands 6 x 499 = 2994 ms after the first
    await tap(1);
    expect(dialog()).not.toBeNull();
    fireEvent.click(screen.getByText("Cancel"));

    await tap(6, 500); // the 7th lands exactly 3000 ms after the first
    await tap(1);
    expect(dialog()).toBeNull();
  });

  it("taps spread over more than 3 s never add up, but the window slides", async () => {
    renderUI(<TopBar tapEnabled />, low);
    await tap(10, 1000);
    expect(dialog()).toBeNull();
    await tap(4);
    act(() => { vi.advanceTimersByTime(4000); }); // those 4 are now too old
    await tap(6);
    expect(dialog()).toBeNull();
    await tap(1);
    expect(dialog()).not.toBeNull();
  });

  it("does nothing when taps are not enabled (the default too)", async () => {
    const { rerender } = renderUI(<TopBar tapEnabled={false} />, low);
    await tap(20);
    expect(dialog()).toBeNull();
    rerender(<TopBar />);
    await tap(20);
    expect(dialog()).toBeNull();
  });

  it("the counter starts over after the prompt opens; clicks inside the prompt are not taps", async () => {
    renderUI(<TopBar tapEnabled />, low);
    await tap(7);
    expect(dialog()).not.toBeNull();
    for (let i = 0; i < 8; i++) fireEvent.click(screen.getByText("Enter code"));
    fireEvent.click(screen.getByText("Cancel"));
    expect(dialog()).toBeNull();
    await tap(6);
    expect(dialog()).toBeNull();
    await tap(1);
    expect(dialog()).not.toBeNull();
  });

  it("renders the overlay as a direct child of document.body, outside the panel; clicks inside it are not taps and 7 do not reopen it", async () => {
    const { container } = renderUI(<TopBar tapEnabled />, low);
    await tap(7);
    const overlay = document.querySelector(".dlg-overlay");
    expect(overlay.parentElement).toBe(document.body);
    expect(container.contains(overlay)).toBe(false);
    expect(screen.getByRole("dialog").closest(".dlg-overlay")).toBe(overlay);
    for (let i = 0; i < 7; i++) fireEvent.click(screen.getByLabelText("Code")); // would be a 2nd prompt if they counted
    fireEvent.click(screen.getByText("Cancel"));
    expect(document.querySelectorAll(".dlg-overlay")).toHaveLength(0);
    await tap(6);
    expect(dialog()).toBeNull(); // only 6 real taps since the reopen: the inside clicks did not add up
  });

  it("adds nothing to the DOM before the taps: same markup, no role, tabindex or aria on the balance", () => {
    const on = renderUI(<TopBar tapEnabled />, low);
    const markupOn = on.container.querySelector(".bal").outerHTML;
    on.unmount();
    const off = renderUI(<TopBar tapEnabled={false} />, low);
    expect(markupOn).toBe(off.container.querySelector(".bal").outerHTML);
    expect(off.container.querySelector(".bal [role], .bal [tabindex], .bal [aria-label], .bal [aria-describedby], .bal button, .bal input")).toBeNull();
    expect(off.container.querySelector(".bal").attributes).toHaveLength(1); // just its class
  });
});

describe("GameBoard tapEnabled", () => {
  const preDeal = { phase: GamePhases.PRE_DEAL, betCircle: 0, pendingBets: [] };
  const lowPlayer = { ...testPlayer, credits: 99 };
  const tapSeven = async (container) => { // the results dock also says Balance
    for (let i = 0; i < 7; i++) fireEvent.click(container.querySelector(".bal-lbl"));
    await act(async () => {}); // the server's balance is read first (#260)
  };
  // Seven quick taps on the balance: does the prompt open?
  const opens = async (game, player = lowPlayer) => {
    const { unmount, container } = renderUI(<GameBoard />, { game, player: { player } });
    await tapSeven(container);
    const open = dialog() !== null;
    unmount();
    return open;
  };

  it("opens when signed in, under $100, before the deal, with nothing on the table or awaiting the server", async () => {
    expect(await opens(preDeal)).toBe(true);
    expect(await opens(preDeal, { ...testPlayer, credits: 0 })).toBe(true);
  });

  it("not at $100 or more", async () => {
    expect(await opens(preDeal, { ...testPlayer, credits: 100 })).toBe(false);
    expect(await opens(preDeal, { ...testPlayer, credits: 5000 })).toBe(false);
  });

  it("not when signed out", async () => {
    expect(await opens(preDeal, null)).toBe(false);
  });

  it("not in any other phase", async () => {
    // A real table for every phase: a settled hand, the dealer's up card and the offers (OFFERS shows them in the dock).
    const table = {
      hands: [{ tag: "a", cards: [], hiddenCards: [], totals: [0], bet: 10, payout: 0, insurance: 0, status: "done", result: "None" }],
      dealer: { cards: [], dealerDisplayTotal: 0 },
      offers: { insurance: true, evenMoney: false, surrender: false },
    };
    for (const phase of Object.values(GamePhases).filter((p) => p !== GamePhases.PRE_DEAL)) {
      expect(await opens({ ...preDeal, ...table, phase }), phase).toBe(false);
    }
  });

  // #256: chips in the circle have not reached the server, so the server's balance is the shown one plus them. A correct code is refused at 100 or
  // more and counts toward the lockout, so the prompt must never open there.
  it.each([
    [74, 25, true], // 99
    [0, 25, true],
    [74.99, 25, true], // 99.99
    [75, 25, false], // 100
    [99, 10, false], // 109
    [50, 500, false],
  ])("chips in the bet circle count as balance: %s shown and %s in the circle opens: %s", async (credits, betCircle, open) => {
    expect(await opens({ ...preDeal, betCircle }, { ...testPlayer, credits })).toBe(open);
  });

  it("the sum is rounded to the cent: 74.99999999999999 + 25 is 100, not under it", async () => {
    expect(74.99999999999999 + 25).toBeLessThan(100); // the float the rounding is for
    expect(await opens({ ...preDeal, betCircle: 25 }, { ...testPlayer, credits: 74.99999999999999 })).toBe(false);
  });

  it("not while auto deal is about to deal the chips; an unarmed circle still opens", async () => {
    const kept = { ...preDeal, betCircle: 25 };
    const player = { ...testPlayer, credits: 50 };
    expect(await opens({ ...kept, autoDealPending: true }, player)).toBe(false);
    expect(await opens(kept, player)).toBe(true);
  });

  it("not while a ledger call is unanswered, asked at each tap (no render between)", async () => {
    let unanswered = true;
    const hasUnpaidPayout = vi.fn(() => unanswered);
    const { container } = renderUI(<GameBoard />, { game: preDeal, player: { player: lowPlayer, hasUnpaidPayout } });
    await tapSeven(container);
    expect(dialog()).toBeNull();
    expect(hasUnpaidPayout).toHaveBeenLastCalledWith(true); // any call, not only payouts
    unanswered = false;
    await tapSeven(container);
    expect(dialog()).not.toBeNull();
  });

  it("not while a bet awaits the server", async () => {
    expect(await opens({ ...preDeal, pendingBets: [{ seq: 1, handTag: 1, amount: 10, newRound: true }] })).toBe(false);
  });
});

// #260 (L6/L20): the shown balance can be behind the server's (another tab or device), and a correct code the server refuses counts toward the
// lockout. So the 7th tap reads the server's balance first, and the prompt opens only if that is low too and nothing changed meanwhile.
describe("the server's balance is read before the prompt opens (#260)", () => {
  const low = { ...testPlayer, credits: 50 };
  afterEach(() => document.getElementById("other")?.remove()); // the stand-in dialog below
  const tapSeven = async () => {
    for (let i = 0; i < 7; i++) fireEvent.click(document.querySelector(".bal-lbl"));
    await act(async () => {});
  };
  // A TopBar whose balance read waits for `answer(credits)`.
  const held = (extra = {}) => {
    const read = deferred();
    const readBalance = vi.fn(() => read.promise);
    const view = renderUI(<TopBar tapEnabled />, { player: { player: low, readBalance, ...extra } });
    return { ...view, readBalance, answer: (credits) => act(async () => { read.resolve(credits); }) };
  };

  it("is asked at the 7th tap only, and nothing opens until it answers", async () => {
    const { readBalance, answer } = held();
    for (let i = 0; i < 6; i++) fireEvent.click(screen.getByText("Balance"));
    expect(readBalance).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Balance"));
    expect(readBalance).toHaveBeenCalledTimes(1);
    expect(dialog()).toBeNull();
    await answer(50);
    expect(dialog()).not.toBeNull();
  });

  it.each([[0, true], [99.99, true], [100, false], [5000, false], [null, false]])("the server says %s: opens %s", async (credits, opens) => {
    const { answer } = held();
    await tapSeven();
    await answer(credits);
    expect(dialog() !== null).toBe(opens);
    expect(screen.queryByRole("alert")).toBeNull(); // a failed read (null) says nothing
  });

  it("taps during a read start no second one, and do not count towards the next", async () => {
    const { readBalance, answer } = held();
    await tapSeven();
    await tapSeven();
    await tapSeven();
    expect(readBalance).toHaveBeenCalledTimes(1);
    await answer(5000);
    for (let i = 0; i < 6; i++) fireEvent.click(screen.getByText("Balance"));
    expect(readBalance).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByText("Balance"));
    expect(readBalance).toHaveBeenCalledTimes(2); // the read that opened nothing is over
    await act(async () => {});
  });

  it("the table stops being idle while it is read: nothing opens", async () => {
    const read = deferred();
    const value = fakePlayer({ player: low, readBalance: () => read.promise });
    const ui = (tapEnabled) => <PlayerContext.Provider value={value}><TopBar tapEnabled={tapEnabled} /></PlayerContext.Provider>;
    const { rerender } = renderUI(ui(true), { player: { player: low } });
    await tapSeven();
    rerender(ui(false));
    await act(async () => { read.resolve(50); });
    expect(dialog()).toBeNull();
  });

  it("a ledger call goes out while it is read: nothing opens", async () => {
    let unanswered = false;
    const { answer } = held({ hasUnpaidPayout: () => unanswered });
    await tapSeven();
    unanswered = true;
    await answer(50);
    expect(dialog()).toBeNull();
  });

  it.each([
    ["the menu is opened", () => fireEvent.click(screen.getByRole("button", { name: "Menu" }))],
    ["a dialog is open", () => document.body.insertAdjacentHTML("beforeend", '<div role="dialog" id="other"></div>')],
  ])("%s while it is read: nothing opens over it", async (_, open) => {
    const { answer } = held();
    await tapSeven();
    open();
    await answer(50);
    expect(screen.queryByRole("dialog", { name: "Enter code" })).toBeNull();
  });
});

describe("TopUpPrompt", () => {
  let onClose, topUp, error, log;
  const show = (extra = {}) => renderUI(<TopUpPrompt onClose={onClose} />, { player: { topUp, ...extra } });
  const type = (value = CODE) => fireEvent.change(input(), { target: { value } });
  const submit = () => fireEvent.click(screen.getByRole("button", { name: "Submit" }));
  // Types the code, submits, and lets the (already resolved) answer land.
  const send = async () => {
    type();
    await act(async () => { submit(); });
  };

  beforeEach(() => {
    onClose = vi.fn();
    topUp = vi.fn().mockResolvedValue({ ok: false, locked: false });
    error = vi.spyOn(console, "error").mockImplementation(() => {});
    log = vi.spyOn(console, "log").mockImplementation(() => {});
  });
  afterEach(() => { error.mockRestore(); log.mockRestore(); });

  it("is a labelled modal dialog with a neutral heading, a password field and Submit / Cancel", () => {
    show();
    const d = screen.getByRole("dialog", { name: "Enter code" });
    expect(d.getAttribute("aria-modal")).toBe("true");
    expect(within(d).getByRole("heading", { name: "Enter code" })).toBeTruthy();
    expect(input().type).toBe("password");
    expect(input().getAttribute("autocomplete")).toBe("new-password"); // "off" is ignored by browsers: they would offer to save the code
    for (const a of ["data-lpignore", "data-1p-ignore", "data-bwignore"]) expect(input().getAttribute(a), a).toBe("true");
    expect(input().maxLength).toBe(200);
    const [cancel, submit] = within(d).getAllByRole("button"); // Cancel (plain), then Submit (primary), as in the mockup
    expect([cancel.textContent, submit.textContent]).toEqual(["Cancel", "Submit"]);
    expect([d.className, cancel.className, submit.className]).toEqual(["dlg topup", "btn plain", "btn primary"]); // the token-styled confirm classes (L1-13)
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("focuses the input on open and gives focus back to what had it when it closes", () => {
    const ui = (open) => <><button>Opener</button>{open && <TopUpPrompt onClose={onClose} />}</>;
    const { rerender } = renderUI(ui(false), { player: { topUp } });
    screen.getByText("Opener").focus();
    rerender(ui(true));
    expect(document.activeElement).toBe(input());
    rerender(ui(false));
    expect(document.activeElement).toBe(screen.getByText("Opener"));
  });

  it("closes on Escape and Cancel, and ignores other keys", () => {
    show();
    fireEvent.keyDown(document, { key: "a" });
    fireEvent.keyDown(document, { key: "Enter" });
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  describe("keeping Tab inside", () => {
    const tab = (shiftKey = false) => fireEvent.keyDown(document, { key: "Tab", shiftKey }); // false when the page default was prevented

    it("Tab on the last control wraps to the first, shift-Tab on the first wraps to the last", () => {
      show();
      screen.getByRole("button", { name: "Submit" }).focus(); // the last one: Cancel comes first, then Submit (the mockup's order)
      expect(tab()).toBe(false);
      expect(document.activeElement).toBe(input());
      expect(tab(true)).toBe(false);
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Submit" }));
    });

    it("leaves Tab alone between the ends", () => {
      show();
      expect(tab()).toBe(true); // input is first, not last
      screen.getByRole("button", { name: "Cancel" }).focus();
      expect(tab()).toBe(true);
      expect(tab(true)).toBe(true);
    });

    it("pulls focus back in from outside the dialog, either direction", () => {
      const ui = (open) => <><button>Outside</button>{open && <TopUpPrompt onClose={onClose} />}</>;
      const { rerender } = renderUI(ui(false), { player: { topUp } });
      rerender(ui(true));
      screen.getByText("Outside").focus();
      expect(tab()).toBe(false);
      expect(document.activeElement).toBe(input());
      screen.getByText("Outside").focus();
      expect(tab(true)).toBe(false);
      expect(document.activeElement).toBe(input());
    });

    it("while a request is out Submit is disabled and skipped: Tab stays between the input and Cancel", async () => {
      topUp.mockReturnValue(new Promise(() => {}));
      show();
      await send();
      const cancel = screen.getByRole("button", { name: "Cancel" });
      expect(screen.getByRole("button", { name: "Submit" }).disabled).toBe(true);
      expect(cancel.disabled).toBe(false);
      cancel.focus();
      expect(tab()).toBe(false);
      expect(document.activeElement).toBe(input());
      expect(tab(true)).toBe(false);
      expect(document.activeElement).toBe(cancel);
    });
  });

  describe("while a submit is busy", () => {
    const busy = async () => {
      show();
      await send();
    };
    beforeEach(() => { topUp.mockReturnValue(new Promise(() => {})); });

    it("Cancel and Escape still close it (#256)", async () => {
      await busy();
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      expect(onClose).toHaveBeenCalledTimes(1);
      fireEvent.keyDown(document, { key: "Escape" });
      expect(onClose).toHaveBeenCalledTimes(2);
    });

    it("signing out still closes the prompt", async () => {
      const ui = (player) => (
        <PlayerContext.Provider value={fakePlayer({ player, topUp })}><TopUpPrompt onClose={onClose} /></PlayerContext.Provider>
      );
      const view = render(ui(testPlayer));
      await send();
      expect(onClose).not.toHaveBeenCalled();
      view.rerender(ui(null));
      expect(onClose).toHaveBeenCalledTimes(1);
    });
  });

  it("ignores an empty submit", () => {
    show();
    submit();
    fireEvent.submit(screen.getByRole("dialog"));
    expect(topUp).not.toHaveBeenCalled();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("sends the typed code, clears the field at once and disables Submit while waiting; a second submit is ignored", async () => {
    const pending = deferred();
    topUp.mockReturnValue(pending.promise);
    show();
    type();
    expect(input().value).toBe(CODE);
    await act(async () => { submit(); });
    expect(topUp).toHaveBeenCalledTimes(1);
    expect(topUp).toHaveBeenCalledWith(CODE);
    expect(input().value).toBe("");
    expect(screen.getByRole("button", { name: "Submit" }).disabled).toBe(true);
    expect(input().readOnly).toBe(true);
    await act(async () => { fireEvent.submit(screen.getByRole("dialog")); });
    expect(topUp).toHaveBeenCalledTimes(1);
    await act(async () => { pending.resolve({ ok: true }); });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("closes on success", async () => {
    topUp.mockResolvedValue({ ok: true });
    show();
    await send();
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("shows the same generic message in an alert for every refusal, never a reason, and lets you try again", async () => {
    show();
    for (const answer of [
      { ok: false, locked: false }, { ok: false }, { ok: false, locked: false, retryAfter: "600" }, { ok: false, locked: false, retryAfter: null },
    ]) {
      topUp.mockResolvedValue(answer);
      await send();
      expect(screen.getByRole("alert").textContent).toBe("That didn't work.");
      expect(screen.getByRole("button", { name: "Submit" }).disabled).toBe(false);
      expect(document.activeElement).toBe(input());
      expect(input().value).toBe("");
    }
    expect(onClose).not.toHaveBeenCalled();
  });

  it("clears the old message when you submit again", async () => {
    show();
    await send();
    expect(screen.getByRole("alert")).toBeTruthy();
    topUp.mockReturnValue(new Promise(() => {}));
    await send();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  describe("lockout message", () => {
    const locked = async (retryAfter) => {
      topUp.mockResolvedValue({ ok: false, locked: true, retryAfter });
      show();
      await send();
      return screen.getByRole("alert").textContent;
    };
    const base = "Too many attempts. Try again later";

    it.each([
      ["600", "10 minutes"], ["60", "1 minute"], ["1", "1 minute"], ["61", "2 minutes"], ["90", "2 minutes"], ["119", "2 minutes"], ["3600", "60 minutes"],
    ])("Retry-After %s rounds up to %s", async (retryAfter, words) => {
      expect(await locked(retryAfter)).toBe(`${base} in about ${words}.`);
    });

    it.each([["0"], ["-5"], ["soon"], ["Wed, 21 Oct 2026 07:28:00 GMT"], [""], [null], [undefined]])(
      "Retry-After %j gives the plain message, no time", async (retryAfter) => {
        expect(await locked(retryAfter)).toBe(`${base}.`);
      },
    );
  });

  it("shows Reconnecting... in a status only while a submit is out and the player is reconnecting", async () => {
    topUp.mockReturnValue(new Promise(() => {}));
    show({ reconnecting: true });
    expect(screen.queryByRole("status")).toBeNull(); // nothing sent yet
    await send();
    expect(within(screen.getByRole("dialog")).getByRole("status").textContent).toBe("Reconnecting...");
  });

  it("shows no Reconnecting... while busy but connected", async () => {
    topUp.mockReturnValue(new Promise(() => {}));
    show({ reconnecting: false });
    await send();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("ignores an answer that arrives after it was closed", async () => {
    const pending = deferred();
    topUp.mockReturnValue(pending.promise);
    const first = show();
    await send();
    first.unmount();
    await act(async () => { pending.resolve({ ok: true }); });
    expect(onClose).not.toHaveBeenCalled();

    const late = deferred();
    topUp.mockReturnValue(late.promise);
    const second = show();
    await send();
    second.unmount();
    await act(async () => { late.resolve({ ok: false, locked: true, retryAfter: "60" }); });
    expect(onClose).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });

  describe("signing out while open", () => {
    // Re-renders the prompt under a new player value (null = signed out); the same onClose and topUp throughout.
    const harness = () => {
      const ui = (player) => (
        <PlayerContext.Provider value={fakePlayer({ player, topUp })}><TopUpPrompt onClose={onClose} /></PlayerContext.Provider>
      );
      const view = render(ui(testPlayer));
      return { signOut: () => view.rerender(ui(null)), view };
    };

    it("closes itself when the player becomes null, and not before", () => {
      const { signOut } = harness();
      expect(onClose).not.toHaveBeenCalled();
      signOut();
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it("calls onClose when opened with no player at all", () => {
      render(<PlayerContext.Provider value={fakePlayer({ player: null, topUp })}><TopUpPrompt onClose={onClose} /></PlayerContext.Provider>);
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it("an answer arriving after the sign-out is ignored once the prompt has gone", async () => {
      const pending = deferred();
      topUp.mockReturnValue(pending.promise);
      const { signOut, view } = harness();
      await send();
      signOut();
      expect(onClose).toHaveBeenCalledTimes(1);
      view.unmount(); // the parent closes it in response
      await act(async () => { pending.resolve({ ok: true }); });
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(error).not.toHaveBeenCalled();
    });
  });

  it("never leaves the typed code in the DOM or the console, on failure, success or close", async () => {
    const seen = () => document.body.innerHTML + document.body.textContent + [...document.querySelectorAll("input")].map((i) => i.value).join();
    const { unmount } = show();
    await send(); // refused
    expect(seen()).not.toContain(CODE);
    topUp.mockResolvedValue({ ok: true });
    await send();
    expect(seen()).not.toContain(CODE);
    unmount();
    expect(seen()).not.toContain(CODE);
    expect(topUp).toHaveBeenCalledTimes(2);
    [error, log].forEach((spy) => expect(JSON.stringify(spy.mock.calls)).not.toContain(CODE));
  });
});
