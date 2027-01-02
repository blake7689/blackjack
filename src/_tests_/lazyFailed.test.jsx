import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { Suspense, useState } from "react";
import { render, screen, fireEvent, act } from "@testing-library/react";
import { renderUI } from "./testUtils";
import { lazyReload } from "../utils/lazyReload";
import App from "../App";
import Home from "../pages/Home";
import TableMenu from "../components/TopBar/TableMenu";

// A lazy page or sheet that cannot be loaded while a reload would cost something (#256). The three chunks fail here as a dead network would.
vi.mock("../pages/Settings", () => { throw new Error("Failed to fetch dynamically imported module"); });
vi.mock("../pages/Stats/Stats", () => { throw new Error("Failed to fetch dynamically imported module"); });
vi.mock("../components/RulesSheet/RulesSheet", () => { throw new Error("Failed to fetch dynamically imported module"); });

let reload, online;
const realLocation = window.location;
const answered = () => act(async () => { await vi.dynamicImportSettled(); });

beforeEach(() => {
  sessionStorage.clear();
  reload = vi.fn();
  vi.stubGlobal("location", { pathname: realLocation.pathname, href: realLocation.href, origin: realLocation.origin, hash: "", search: "", reload });
  online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("lazyReload's stand-in (#256)", () => {
  let mounts;
  function Failed({ word }) {
    const [mount] = useState(() => ++mounts);
    return <p>failed {word} {mount}</p>;
  }
  beforeEach(() => { mounts = 0; });

  it("shows Failed with the chunk's props; an opening on show stays put, and the next one asks again and reloads once when that is safe", async () => {
    const load = vi.fn(() => Promise.reject(new Error("gone")));
    const Chunk = lazyReload(load, Failed);
    const ui = (word) => <Suspense fallback={<p>loading</p>}><Chunk word={word} /></Suspense>;

    const first = render(ui("one"));
    await answered();
    expect(screen.getByText("failed one 1")).toBeTruthy();
    online.mockReturnValue(true);
    first.rerender(ui("two")); // the same opening: not swapped under the player, nothing asked
    expect(screen.getByText("failed two 1")).toBeTruthy();
    expect(reload).not.toHaveBeenCalled();
    first.unmount();

    render(ui("three"));
    await answered();
    expect(reload).toHaveBeenCalledOnce();
    expect(screen.getByText("loading")).toBeTruthy(); // the page is on its way out
    expect(load).toHaveBeenCalledOnce();
  });

  it("an opening while it is still not safe says so again", async () => {
    const Chunk = lazyReload(() => Promise.reject(new Error("gone")), Failed);
    const ui = <Suspense fallback={<p>loading</p>}><Chunk word="one" /></Suspense>;
    render(ui).unmount();
    await answered();
    const second = render(ui);
    await answered();
    expect(screen.getByText(/^failed one/)).toBeTruthy();
    second.unmount();
    render(ui);
    await answered();
    expect(screen.getByText(/^failed one/)).toBeTruthy();
    expect(reload).not.toHaveBeenCalled();
  });
});

describe("a page or sheet that cannot be loaded (#256)", () => {
  it.each(["/settings", "/stats"])("%s says so and offers the way back to the table, without reloading", async (path) => {
    renderUI(<App />, { path });
    await answered();
    expect(screen.getByRole("alert").textContent).toBe("Couldn't load this page.");
    expect(screen.getByRole("link", { name: "Back to the table" }).getAttribute("href")).toBe("/game");
    expect(screen.queryByRole("button", { name: "Reload" })).toBeNull(); // offline: a reload would land on the browser's offline page (#260)
    expect(reload).not.toHaveBeenCalled();
  });

  it.each([
    ["the one reload is used up", () => sessionStorage.setItem("bj.chunkReload", "1")],
    ["no flag can be kept", () => vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("blocked"); })],
  ])("online with %s, the page and the sheet say they couldn't load instead of crashing (#260)", async (_, prepare) => {
    online.mockReturnValue(true);
    prepare();
    const page = renderUI(<App />, { path: "/settings" });
    await answered();
    expect(screen.getByRole("alert").textContent).toBe("Couldn't load this page.");
    expect(reload).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Reload" })); // the page's own way out (#260)
    expect(reload).toHaveBeenCalledOnce();
    reload.mockClear();
    page.unmount();
    renderUI(<TableMenu />);
    fireEvent.click(screen.getByRole("button", { name: "Menu" }));
    fireEvent.click(screen.getByRole("button", { name: "Table rules" }));
    await answered();
    expect(screen.getByRole("dialog", { name: "Couldn't load the table rules." })).toBeTruthy();
    expect(reload).not.toHaveBeenCalled();
  });

  it.each([
    ["Home", () => renderUI(<Home />, { player: { player: null } }), () => {}],
    ["the table menu", () => renderUI(<TableMenu />), () => fireEvent.click(screen.getByRole("button", { name: "Menu" }))],
  ])("the rules sheet opened from %s says so, and Close closes it", async (_, mount, openMenu) => {
    mount();
    openMenu();
    fireEvent.click(screen.getByRole("button", { name: "Table rules" }));
    await answered();
    const dialog = screen.getByRole("dialog", { name: "Couldn't load the table rules." });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Close" }));
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(reload).not.toHaveBeenCalled();
  });
});
