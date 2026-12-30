// The one analysis worker (#15): made once, merged answers for the very same request only, and a game that carries on without it.
// Each test loads the hook afresh, as it remembers a failure.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act } from "@testing-library/react";

beforeEach(() => vi.resetModules());
afterEach(() => vi.unstubAllGlobals());

const made = [];
class FakeWorker {
  constructor() { this.sent = []; this.terminated = false; made.push(this); }
  postMessage(job) { this.sent.push(job); }
  terminate() { this.terminated = true; }
}
const load = () => import("../hooks/useAnalysis");
const REQUEST = JSON.stringify({ type: "hand", n: 1 });
const OTHER = JSON.stringify({ type: "hand", n: 2 });
async function hook(request = REQUEST) {
  const mod = await load();
  return { ...mod, ...renderHook((r) => mod.useAnalysis(r), { initialProps: request }) };
}

describe("useAnalysis", () => {
  beforeEach(() => { made.length = 0; vi.stubGlobal("Worker", FakeWorker); });
  const answer = (id, result) => act(() => made[0].onmessage({ data: { id, result } }));

  it("asks nothing and makes no worker without a request", async () => {
    const { result } = await hook(null);
    expect(result.current).toBeNull();
    expect(made).toEqual([]);
  });

  it("makes one worker, merges the answers to a request, and drops an earlier request's late answer", async () => {
    const { result, rerender, unmount } = await hook();
    const [first] = made[0].sent;
    answer(first.id, { stand: 1 });
    answer(first.id, { split: 2 });
    expect(result.current).toEqual({ stand: 1, split: 2 });
    rerender(OTHER);
    expect(result.current).toBeNull(); // the last answer was to another question
    const second = made[0].sent[1];
    expect(second.id).toBeGreaterThan(first.id);
    answer(first.id, { stand: 9 });
    expect(result.current).toBeNull();
    answer(second.id, { hit: 3 });
    expect(result.current).toEqual({ hit: 3 }); // nothing carried over from the first
    rerender(null);
    expect(result.current).toBeNull();
    unmount();
    expect(made).toHaveLength(1);
  });

  it("gives a worker that fails one chance only", async () => {
    const { result, rerender, startWorker } = await hook();
    const worker = made[0];
    act(() => worker.onerror(new Event("error")));
    expect(worker.terminated).toBe(true);
    rerender(OTHER);
    expect(result.current).toBeNull();
    expect(startWorker()).toBeNull();
    expect(made).toHaveLength(1);
  });

  it("carries on where a Worker cannot be made, and does not try again", async () => {
    let tries = 0;
    vi.stubGlobal("Worker", class { constructor() { tries += 1; throw new Error("blocked"); } });
    const { result, rerender, startWorker } = await hook();
    expect(result.current).toBeNull();
    rerender(OTHER);
    expect(startWorker()).toBeNull();
    expect(tries).toBe(1);
  });
});

// The table's own asks (#252, GameProvider). The table with a missing or failing worker is in oddsAnswers.test.jsx: the board no longer
// makes the worker, the provider does.
describe("askWorker", () => {
  beforeEach(() => { made.length = 0; vi.stubGlobal("Worker", FakeWorker); });
  const answer = (id, result) => made[0].onmessage({ data: { id, result } });

  it("sends the request's job with an id and hands every part of every answer to its own asker, however late", async () => {
    const { askWorker } = await load();
    const got = [];
    askWorker(REQUEST, (r) => got.push(["first", r]));
    askWorker(OTHER, (r) => got.push(["second", r]));
    expect(made).toHaveLength(1);
    const [one, two] = made[0].sent;
    expect([one, two]).toEqual([{ type: "hand", n: 1, id: one.id }, { type: "hand", n: 2, id: two.id }]);
    expect(two.id).toBeGreaterThan(one.id);
    answer(two.id, { stand: 1 });
    answer(one.id, { stand: 2 });
    answer(one.id, { split: 3 });
    answer(999, { stand: 4 });
    expect(got).toEqual([["second", { stand: 1 }], ["first", { stand: 2 }], ["first", { split: 3 }]]);
  });

  it("keeps the newest 20 waiting, letting the oldest go", async () => {
    const { askWorker } = await load();
    const got = [];
    for (let i = 0; i < 21; i += 1) askWorker(REQUEST, () => got.push(i));
    for (const { id } of made[0].sent) answer(id, {});
    expect(got).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
  });

  it("does nothing where there is no worker to ask", async () => {
    vi.stubGlobal("Worker", undefined);
    const { askWorker } = await load();
    expect(() => askWorker(REQUEST, () => {})).not.toThrow();
    expect(made).toEqual([]);
  });
});
