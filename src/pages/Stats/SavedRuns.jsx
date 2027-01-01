import { useEffect, useRef, useState } from "react";
import ConfirmDialog from "../../components/SettingsControls/ConfirmDialog";
import { RUN_GONE } from "../../hooks/useSavedRuns";
import { cleanParams } from "../../utils/sim/params";
import { readSummary } from "../../utils/sim/summary";
import { timeLabel } from "../../utils/stats";
import SimResults, { Ev } from "./SimResults";

// A stored run opened: its stored summary at once, and the same params run again. Both are client-written JSON, read through their cleaners.
function Opened({ run, running, onRunAgain, scope }) {
  const summary = readSummary(run.summary);
  const params = cleanParams(run.params);
  const off = !params || running;
  return (
    <div className="run-open">
      {summary ? <SimResults params={params} summary={summary} scope={scope} /> : <p className="st-msg">This run&apos;s results can&apos;t be read.</p>}
      <div className="sim-act">
        <button type="button" className="btn" aria-disabled={off || undefined} aria-describedby={params ? undefined : `run-why-${run.id}`}
          onClick={() => !off && onRunAgain(params)}>Run again</button>
      </div>
      {!params && <p className="note" id={`run-why-${run.id}`}>These settings can&apos;t be run again.</p>}
    </div>
  );
}

// The saved runs (#3): `saved` is useSavedRuns(). One is open at a time. //
export default function SavedRuns({ saved, running, onRunAgain, scope }) {
  const { status, runs, busy, error, reload, patch, remove } = saved;
  const [open, setOpen] = useState(null);
  const [renaming, setRenaming] = useState(null); // { id, name, was: the name when opened, null once a rename of it has failed }
  const [asking, setAsking] = useState(null); // the run to delete
  const toFocus = useRef(null); // an element id, once the next render has it
  useEffect(() => {
    if (!toFocus.current) return;
    document.getElementById(toFocus.current)?.focus();
    toFocus.current = null;
  });

  const endRename = () => {
    toFocus.current = `run-rename-${renaming.id}`;
    setRenaming(null);
  };
  // A rename or pin of a run deleted elsewhere: its row goes with the reload, and the rename form with it.
  const gone = (id) => {
    setRenaming((r) => (r?.id === id ? null : r));
    document.getElementById("sim-saved")?.focus();
  };
  const rename = async (e, run) => {
    e.preventDefault();
    const name = renaming.name.trim();
    if (!name || busy) return;
    if (name === renaming.was?.trim()) return endRename(); // against the name at open: a stale one would undo another tab's rename
    const words = await patch(run.id, { name });
    if (words === "") endRename();
    else if (words === RUN_GONE) gone(run.id);
    else if (words) setRenaming((r) => (r?.id === run.id ? { ...r, was: null } : r)); // a lost answer may have stored it: send whatever comes next
  };
  const pin = async (run) => {
    if (await patch(run.id, { pinned: !run.pinned }) === RUN_GONE) gone(run.id);
  };
  // The dialog may be closed while the delete waits: the answer then closes and focuses nothing, and a failure shows in the section's own error line.
  const stillAsking = useRef(null);
  stillAsking.current = asking?.id;
  const onDelete = async () => {
    const { id } = asking;
    const words = await remove(id);
    if (words === "" && stillAsking.current === id) toFocus.current = "sim-saved";
    setAsking((a) => (a?.id === id ? null : a));
  };

  return (
    <div className="grp">
      <h3 id="sim-saved" tabIndex={-1}>Saved runs</h3>
      {status === "loading" && <p className="st-msg" role="status">Loading your saved runs...</p>}
      {status === "failed" && (
        <div className="st-msg">
          <p role="alert">Couldn&apos;t load your saved runs.</p>
          <button type="button" className="btn" onClick={() => { toFocus.current = "sim-saved"; reload(); }}>Try again</button>
        </div>
      )}
      {error && <p className="st-err" role="alert">{error}</p>}
      {status === "loaded" && !runs.length && <p className="note">No saved runs yet</p>}
      {runs.length > 0 && (
        <ul className="runs">
          {runs.map((run) => (
            <li key={run.id} data-run={run.id}>
              <p className="run-name">{run.name}</p>
              <p className="run-sum">{timeLabel(run.createdAt)}{run.pinned && " · Pinned"}</p>
              <p className="run-sum">EV <Ev figures={readSummary(run.summary)} /></p>
              {renaming?.id === run.id ? (
                <form className="sim-rename" onSubmit={(e) => rename(e, run)}>
                  <label htmlFor="sim-rename">New name</label>
                  <input id="sim-rename" value={renaming.name} maxLength={60} autoComplete="off" autoFocus aria-invalid={!renaming.name.trim()}
                    onChange={(e) => setRenaming({ ...renaming, name: e.target.value })} />
                  <div className="sim-act">
                    <button type="submit" className="btn" aria-disabled={busy || !renaming.name.trim() || undefined}>Save name</button>
                    <button type="button" className="btn plain" onClick={endRename}>Cancel rename</button>
                  </div>
                </form>
              ) : (
                <div className="sim-act">
                  <button type="button" className="btn" aria-expanded={open === run.id} aria-label={`${open === run.id ? "Close" : "Open"} ${run.name}`}
                    onClick={() => setOpen(open === run.id ? null : run.id)}>{open === run.id ? "Close" : "Open"}</button>
                  <button type="button" className="btn" id={`run-rename-${run.id}`} aria-label={`Rename ${run.name}`}
                    onClick={() => setRenaming({ id: run.id, name: run.name, was: run.name })}>Rename</button>
                  <button type="button" className="btn" aria-label={`${run.pinned ? "Unpin" : "Pin"} ${run.name}`} aria-disabled={busy || undefined}
                    onClick={() => !busy && pin(run)}>{run.pinned ? "Unpin" : "Pin"}</button>
                  <button type="button" className="btn danger-o" aria-label={`Delete ${run.name}`} aria-disabled={busy || undefined}
                    onClick={() => !busy && setAsking(run)}>Delete</button>
                </div>
              )}
              {open === run.id && <Opened run={run} running={running} onRunAgain={onRunAgain} scope={scope} />}
            </li>
          ))}
        </ul>
      )}
      {asking && (
        <ConfirmDialog title="Delete run?" body={`"${asking.name}" will be removed from your account.`} safe="Keep it" danger="Delete run"
          busy={busy} leavable onSafe={() => setAsking(null)} onDanger={onDelete} />
      )}
    </div>
  );
}
