import { useContext } from "react";
import { BettingContext, StrategiesContext } from "../context/StrategiesContext";

export const useStrategies = () => useContext(StrategiesContext);
export const useBetting = () => useContext(BettingContext);
