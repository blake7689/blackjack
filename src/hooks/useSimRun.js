import { useCallback, useEffect, useRef, useState } from "react";
import { newRequestId } from "../utils/ledgerCall";

const FAILED = "The simulation couldn't run. Reload the page and try again.";
const IDLE = { running: false, progress: 0, done: null, error: "" };

// One simulator run at a time (#3), in a worker of its own: it never waits on the odds, and Cancel is just ending it. `params` as cleanParams
// returns it. `done`: { id (the run's, should it be saved), params, summary }.
export function useSimRun() {
  const [state, setState] = useState(IDLE);
  const worker = useRef(null);
  const end = useCallback(() => {
    worker.current?.terminate();
    worker.current = null;
  }, []);
  useEffect(() => end, [end]);

  const start = useCallback((params) => {
    end();
    const fail = () => {
      end();
      setState({ ...IDLE, error: FAILED });
    };
    setState({ ...IDLE, running: true });
    try {
      const mine = new Worker(new URL("../utils/sim/sim.worker.js", import.meta.url), { type: "module" });
      worker.current = mine;
      mine.onmessage = ({ data: { result } }) => {
        if (worker.current !== mine) return; // an answer already on its way when the run was ended
        if (result.progress !== undefined) return setState((s) => ({ ...s, progress: result.progress }));
        if (!result.summary) return fail();
        end();
        setState({ ...IDLE, done: { id: newRequestId(), params, summary: result.summary } });
      };
      mine.onerror = () => { if (worker.current === mine) fail(); };
      mine.postMessage({ id: 1, type: "simulate", params });
    } catch {
      fail();
    }
  }, [end]);

  const cancel = useCallback(() => {
    end();
    setState(IDLE);
  }, [end]);

  return { ...state, start, cancel };
}
