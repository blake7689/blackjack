import { useEffect, useState } from "react";

// The one analysis worker (#15), made on first use. It only adds figures: where there is no Worker, or it fails, the game carries on without.
let worker = null;
let broken = false; // it failed once: not started again
let lastId = 0;
const waiting = new Map(); // request id -> who wants the answers

export function startWorker() {
  if (worker || broken) return worker;
  try {
    worker = new Worker(new URL("../utils/odds/analysis.worker.js", import.meta.url), { type: "module" });
    worker.onmessage = ({ data }) => waiting.get(data.id)?.(data.result);
    worker.onerror = () => { worker.terminate(); worker = null; broken = true; };
  } catch {
    broken = true;
  }
  return worker;
}

// The table's asks (GameProvider): every answer to a request reaches `onAnswer`, however late (Split comes last, after newer asks too).
export function askWorker(request, onAnswer) {
  if (!startWorker()) return;
  const id = ++lastId;
  waiting.set(id, onAnswer);
  // The worker never says which answer is its last, so only the newest few are kept waiting: far more than can be unanswered at once.
  if (waiting.size > 20) waiting.delete(waiting.keys().next().value);
  worker.postMessage({ ...JSON.parse(request), id });
}

// `request`: a job as JSON, or null. Returns what the worker has answered to exactly this request (merged: Split arrives after the rest),
// else null, so a late answer to an earlier decision is never shown.
export function useAnalysis(request) {
  const [answer, setAnswer] = useState(null);
  useEffect(() => {
    if (!request || !startWorker()) return undefined;
    const id = ++lastId;
    waiting.set(id, (result) => setAnswer((prev) => ({ request, result: { ...(prev?.request === request && prev.result), ...result } })));
    worker.postMessage({ ...JSON.parse(request), id });
    return () => { waiting.delete(id); };
  }, [request]);
  return request && answer?.request === request ? answer.result : null;
}
