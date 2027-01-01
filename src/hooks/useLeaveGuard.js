import { useEffect } from "react";
import { useLocation } from "react-router-dom";
import { leaveGuard } from "../utils/leaveGuard";

// While a page has unsaved changes (`dirty`): the app's own links and the browser's Back ask with `ask(go)` (utils/leaveGuard.js), and a reload or a
// closed tab gets the browser's own warning (`warns`: less than `dirty` where something else already warns for part of it). `ask` must keep its identity.
export function useLeaveGuard(dirty, ask, warns = dirty) {
  const { pathname, key } = useLocation(); // a move within the page is a new entry to come back to
  useEffect(() => {
    if (!dirty) return undefined;
    leaveGuard.ask = ask;
    leaveGuard.at = { pathname, idx: window.history.state?.idx };
    const warn = (e) => { e.preventDefault(); e.returnValue = ""; };
    if (warns) window.addEventListener("beforeunload", warn);
    return () => { leaveGuard.ask = null; window.removeEventListener("beforeunload", warn); };
  }, [dirty, warns, ask, pathname, key]);
}
