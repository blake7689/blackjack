import { useEffect } from "react";
import { BettingContext, StrategiesContext } from "../context/StrategiesContext";
import { usePlayerItems } from "../hooks/usePlayerItems";
import { deleteBettingStrategy, deleteStrategy, getBettingStrategies, getStrategies, saveBettingStrategy, saveStrategy } from "../utils/playerEngine";
import { isPlanDirty, PRESETS } from "../utils/strategy/betting";
import { isDirty } from "../utils/strategy/draft";
import { planDrafts, strategyDrafts } from "../utils/strategy/savedDraft";
import { STRATEGIES } from "../utils/strategy/recommend";

const STRATEGY_KIND = {
  builtIn: Object.values(STRATEGIES), isDirty, drafts: strategyDrafts, fallback: { strategyId: "basic" },
  list: () => getStrategies(), put: (record) => saveStrategy(record), del: (id) => deleteStrategy(id),
};
const BETTING_KIND = {
  builtIn: PRESETS, isDirty: isPlanDirty, drafts: planDrafts, fallback: { bettingId: "strategy" },
  list: () => getBettingStrategies(), put: (record) => saveBettingStrategy(record), del: (id) => deleteBettingStrategy(id),
};

// The player's strategies (#3) and betting strategies (#252) with their editors' drafts (usePlayerItems), and the reducer's active two kept in step
// with the `strategyId` and `bettingId` settings (an unknown strategy id plays basic; an unknown or "strategy" betting id is no plan). It watches
// the records themselves too: SIGN_OUT puts basic and no plan back while the settings stay.
export function StrategyProvider({ strategyId, active, bettingId, betting = null, dispatch, children }) {
  const strategies = usePlayerItems(STRATEGY_KIND, strategyId);
  const plans = usePlayerItems(BETTING_KIND, bettingId);

  const wanted = strategies.all.find((s) => s.id === strategyId) ?? STRATEGIES.basic;
  useEffect(() => {
    if (active !== wanted) dispatch({ type: "SET_STRATEGY", strategy: wanted });
  }, [active, wanted, dispatch]);

  const plan = plans.all.find((p) => p.id === bettingId) ?? null;
  useEffect(() => {
    if (betting !== plan) dispatch({ type: "SET_BETTING", plan });
  }, [betting, plan, dispatch]);

  return (
    <StrategiesContext.Provider value={strategies}>
      <BettingContext.Provider value={plans}>{children}</BettingContext.Provider>
    </StrategiesContext.Provider>
  );
}
