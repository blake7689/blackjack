import { useCallback, useEffect, useRef, useState } from "react";
import { deleteSimRun, getSimRuns, patchSimRun, saveSimRun } from "../utils/playerEngine";

// The 409 worth sending again; the other one is "all 50 are pinned", which the player is told.
const CLASH = "changed at the same time";
const CLASH_RETRIES = 2;
export const RUN_GONE = "This run was deleted in another tab or device.";

function failure(err) {
  if (err.gone) return RUN_GONE;
  if (!err.status) return "No connection. Check your saved runs, then try again.";
  if (err.status === 429) return "Too many requests. Wait a moment, then try again.";
  if (err.status === 400 || err.status === 409) return err.message;
  return "That didn't work. Try again.";
}

// The player's saved simulator runs (#3): the list, and one write at a time (`busy`). `error` says why the last write failed, until the next one.
// `save` (create), `patch` (rename, pin: only what changed, #256) and `remove` resolve "" when done, the same words on a failure, or null when nothing should follow: another write
// is out, or the section has gone, which a sign-out does too, so no answer is applied and nothing is sent again after it.
export function useSavedRuns() {
  const [list, setList] = useState({ status: "loading", runs: [] });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const writing = useRef(false);
  const alive = useRef(true);
  const reads = useRef(0);

  const load = useCallback(() => {
    const mine = ++reads.current;
    const latest = () => alive.current && reads.current === mine;
    setList((l) => (l.status === "loaded" ? l : { ...l, status: "loading" }));
    return getSimRuns().then(
      (runs) => { if (latest()) setList({ status: "loaded", runs }); },
      () => { if (latest()) setList((l) => ({ ...l, status: "failed" })); },
    );
  }, []);

  useEffect(() => {
    alive.current = true;
    load();
    return () => { alive.current = false; };
  }, [load]);

  const write = useCallback(async (send) => {
    if (writing.current) return null;
    writing.current = true;
    setBusy(true);
    setError("");
    let words = "";
    let stale = false; // the list is to be read again: the server may have applied it (no status), or the run is gone
    for (let attempt = 0; ; attempt += 1) {
      try {
        await send();
        break;
      } catch (err) {
        if (!alive.current || err.status !== 409 || !err.message.includes(CLASH) || attempt === CLASH_RETRIES) {
          words = failure(err);
          stale = !err.status || !!err.gone;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 500 * (attempt + 1)));
        if (!alive.current) break; // never re-sent with the next account's token
      }
    }
    if (!alive.current) return null;
    setError(words); // before the read below, which may be slow or fail too
    if (!words || stale) await load(); // a save may also have dropped the oldest run to make room
    writing.current = false;
    setBusy(false);
    return alive.current ? words : null;
  }, [load]);

  const save = useCallback((id, run) => write(() => saveSimRun(id, run)), [write]);
  const patch = useCallback((id, changes) => write(() => patchSimRun(id, changes).catch((err) => {
    throw err.status === 404 ? Object.assign(err, { gone: true }) : err;
  })), [write]);
  const remove = useCallback((id) => write(() => deleteSimRun(id).catch((err) => {
    if (err.status !== 404) throw err; // 404: already gone
  })), [write]);

  return { ...list, busy, error, reload: load, save, patch, remove };
}
