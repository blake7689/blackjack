import { createContext } from "react";
import { PRESETS } from "../utils/strategy/betting";
import { STRATEGIES } from "../utils/strategy/recommend";

// Provided by StrategyProvider: the playing strategies, and the betting strategies (#252). Without one (a test with fake contexts) there are just
// the built-ins, loaded.
const none = () => Promise.resolve(false);
const builtIn = (all) => ({ all, custom: [], status: "loaded", draft: null, dirty: false, writing: {}, lost: null, dismissLost: () => {}, setDraft: () => {}, save: none, remove: none });
export const StrategiesContext = createContext(builtIn(Object.values(STRATEGIES)));
export const BettingContext = createContext(builtIn(PRESETS));
