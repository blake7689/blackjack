import { describe, it, expect, vi } from "vitest";
import GameBoard from "../components/GameBoard/GameBoard";
import { renderUI } from "./testUtils";

// The table loads the deck ahead (#260). One file, in this order: the module loads the deck once for the life of the page.
const asked = [];
vi.stubGlobal("Image", class { set src(url) { asked.push(url); this.onload?.(); } });
const board = (player) => renderUI(<GameBoard />, { player, game: { seenIds: ["x"] } });

describe("GameBoard: the card pictures", () => {
  it("are not asked for by a signed-out visitor", () => {
    board({ player: null }).unmount();
    expect(asked).toEqual([]);
  });

  it("are asked for once a signed-in player's table is up, all 52, and once however often it mounts", () => {
    board().unmount();
    expect(new Set(asked).size).toBe(52);
    board().unmount();
    board();
    expect(asked).toHaveLength(52);
  });
});
