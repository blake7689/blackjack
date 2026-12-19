import { useContext } from "react";
import { StrategiesContext } from "../context/StrategiesContext";

export const useStrategies = () => useContext(StrategiesContext);
