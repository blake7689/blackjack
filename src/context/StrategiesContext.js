import { createContext } from "react";
import { STRATEGIES } from "../utils/strategy/recommend";

// Provided by StrategyProvider. Without one (a test with fake contexts) there are just the built-ins, loaded.
const none = () => Promise.resolve(false);
export const StrategiesContext = createContext({
  all: Object.values(STRATEGIES), custom: [], status: "loaded", draft: null, dirty: false, lost: null, dismissLost: () => {}, setDraft: () => {}, save: none, remove: none,
});
