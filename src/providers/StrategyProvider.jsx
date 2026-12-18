import { useEffect } from "react";
import { STRATEGIES } from "../utils/strategy/recommend";

// Keeps the reducer's active strategy (#3) in step with the `strategyId` setting; an unknown id plays basic. It watches the record itself too:
// SIGN_OUT puts basic back while the settings stay.
export function StrategyProvider({ strategyId, active, dispatch, children }) {
  const wanted = Object.hasOwn(STRATEGIES, strategyId) ? STRATEGIES[strategyId] : STRATEGIES.basic;
  useEffect(() => {
    if (active !== wanted) dispatch({ type: "SET_STRATEGY", strategy: wanted });
  }, [active, wanted, dispatch]);
  return children;
}
