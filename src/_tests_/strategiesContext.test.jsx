// Without a StrategyProvider (the fake contexts of other tests) there are just the built-ins, and a save or delete does nothing (#3).
import { describe, it, expect } from "vitest";
import { renderHook } from "@testing-library/react";
import { useStrategies } from "../hooks/useStrategies";
import { STRATEGIES } from "../utils/strategy/recommend";

describe("useStrategies outside the provider", () => {
  it("has the built-ins, loaded and clean, and resolves save and remove false", async () => {
    const { result } = renderHook(() => useStrategies());
    expect(result.current).toMatchObject({ all: Object.values(STRATEGIES), custom: [], status: "loaded", draft: null, dirty: false, lost: null });
    expect(result.current.setDraft(null)).toBeUndefined();
    expect(result.current.dismissLost()).toBeUndefined();
    await expect(result.current.save({})).resolves.toBe(false);
    await expect(result.current.remove("x")).resolves.toBe(false);
  });
});
