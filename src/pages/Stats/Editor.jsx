import { useEffect, useRef, useState } from "react";
import ConfirmDialog from "../../components/SettingsControls/ConfirmDialog";
import { Switch } from "../../components/SettingsControls/Controls";
import { useGameState } from "../../hooks/useGame";
import { useStrategies } from "../../hooks/useStrategies";
import { newRequestId } from "../../utils/ledgerCall";
import { basicChart } from "../../utils/strategy/charts";
import { copyName, draftOf, rampInvalid, recordOf } from "../../utils/strategy/draft";
import ChartGrid from "./ChartGrid";
import "./Editor.css";

const COUNTS = ["1 or less", "2", "3", "4", "5 or more"];

// A refused save or delete in plain words. The edits stay on screen either way.
function failure(err, verb) {
  if (!err.status) return `No connection, so this wasn't ${verb}d. Try again.`;
  if (err.status === 429) return "Too many requests. Wait a moment, then try again.";
  if (err.status === 404) return "This strategy can't be saved to your account. Use Duplicate to save a copy.";
  if (err.status === 400 || err.status === 409) return err.message;
  return `Couldn't ${verb} the strategy. Try again.`;
}

// The player's own strategies and the editor (#3). The draft is in StrategyProvider, so it outlives this component.
export default function Editor() {
  const { settings } = useGameState();
  const { custom, status, draft, dirty, writing, lost, dismissLost, setDraft, save, remove } = useStrategies();
  const [asking, setAsking] = useState(null); // { kind: "discard", go } | { kind: "delete" }
  const newButton = useRef(null);
  const heading = useRef(null);
  const toHeading = useRef(false); // only after a press: coming back to the section must not move focus
  useEffect(() => {
    if (!toHeading.current || !heading.current) return;
    heading.current.focus();
    toHeading.current = false;
  });

  const unlessDirty = (go) => (dirty ? setAsking({ kind: "discard", go }) : go());
  const show = (next) => unlessDirty(() => { toHeading.current = true; setDraft(next); });
  const create = () => show(draftOf({ id: newRequestId(), name: "My strategy", chart: basicChart(settings), deviations: false, betRamp: null }, false));
  const close = () => unlessDirty(() => { setDraft(null); newButton.current?.focus(); });
  const edit = (values) => setDraft((d) => ({ ...d, ...values, error: "", note: "" }));
  const duplicate = () => {
    toHeading.current = true;
    setDraft({ ...draft, id: newRequestId(), name: copyName(draft.name), exists: false, base: "", error: "", note: "" });
  };

  const unnamed = !!draft && !draft.name.trim();
  const badRamp = !!draft && rampInvalid(draft);
  const inFlight = draft ? writing[draft.id] : undefined;
  const canSave = !!draft && !inFlight && !unnamed && !badRamp && (dirty || !draft.exists);

  // The answer may land after this component has gone, or on another draft: it is written only to the draft it was sent from.
  const patch = (id, values) => setDraft((d) => (d?.id === id ? { ...d, ...values } : d));
  const onSave = async () => {
    if (!canSave) return;
    const record = recordOf(draft);
    patch(record.id, { error: "", note: "" });
    try {
      if (await save(record)) patch(record.id, { exists: true, base: JSON.stringify(record), note: "Saved" });
    } catch (err) {
      patch(record.id, { error: failure(err, "save") });
    }
  };
  const onDelete = async () => {
    const { id } = draft;
    try {
      if (await remove(id, draft.name.trim())) newButton.current?.focus();
    } catch (err) {
      patch(id, { error: failure(err, "delete"), note: "" });
    }
    setAsking((a) => (a?.kind === "delete" && a.id === id ? null : a)); // not a dialog opened since, if this one was closed while the delete waited
  };

  return (
    <>
      <div className="grp">
        <h3>Your strategies</h3>
        {status === "loaded" && !custom.length && <p className="note">None of your own yet</p>}
        {custom.length > 0 && (
          <ul className="ed-list">
            {custom.map((s) => (
              <li key={s.id} data-strategy={s.id}>
                <span>{s.name}</span>
                <button type="button" className="btn" aria-label={`Edit ${s.name}`} aria-disabled={!!writing[s.id]}
                  onClick={() => !writing[s.id] && draft?.id !== s.id && show(draftOf(s, true))}>Edit</button>
              </li>
            ))}
          </ul>
        )}
        <button ref={newButton} type="button" className="btn ed-new" onClick={create}>New strategy</button>
        {lost && (
          <div className="st-err" role="alert">
            <p>{`${lost.verb === "save" ? "Changes to" : "Deleting"} "${lost.name}" didn't go through. ${failure(lost.err, lost.verb)}`}</p>
            <button type="button" className="btn plain" onClick={dismissLost}>Dismiss</button>
          </div>
        )}
      </div>

      {draft && (
        <div className="grp ed" role="group" aria-labelledby="ed-title">
          <h3 id="ed-title" ref={heading} tabIndex={-1}>Strategy editor</h3>
          <div className="inputs">
            <div>
              <label>Name
                <input value={draft.name} maxLength={40} autoComplete="off" aria-invalid={unnamed} aria-describedby={unnamed ? "ed-name-err" : undefined}
                  onChange={(e) => edit({ name: e.target.value })} />
              </label>
              {unnamed && <span className="ferr" id="ed-name-err">Give the strategy a name.</span>}
            </div>
          </div>
          <Switch id="st-dev" label="Deviations" hint="Change the move when the count says so" checked={draft.deviations} onChange={(deviations) => edit({ deviations })} />
          <Switch id="st-bet" label="Suggest a bet" hint="Coach suggests a bet from the true count" checked={draft.bet} onChange={(bet) => edit({ bet })} />
          {draft.bet && (
            <>
              <div className="inputs">
                <label>Unit
                  <input value={draft.unit} inputMode="numeric" maxLength={5} aria-invalid={badRamp} aria-describedby={badRamp ? "ed-ramp-err" : undefined}
                    onChange={(e) => edit({ unit: e.target.value })} />
                </label>
              </div>
              <fieldset className="ed-units">
                <legend>Units at each true count</legend>
                {COUNTS.map((count, i) => (
                  <label key={count}><span>{count}</span>
                    <input value={draft.units[i]} inputMode="numeric" maxLength={3} aria-label={`Units at true count ${count}`} aria-invalid={badRamp}
                      aria-describedby={badRamp ? "ed-ramp-err" : undefined} onChange={(e) => edit({ units: draft.units.map((u, n) => (n === i ? e.target.value : u)) })} />
                  </label>
                ))}
              </fieldset>
              {badRamp && <p className="ferr" id="ed-ramp-err">The unit is a whole number from 1 to 99999, and each count takes 0 to 999 units.</p>}
            </>
          )}
          <ChartGrid key={draft.id} chart={draft.chart} basic={basicChart(settings)} deviations={draft.deviations} settings={settings} onChange={(chart) => edit({ chart })} />
          {draft.error && <p className="st-err" role="alert">{draft.error}</p>}
          <div className="btn-row ed-act">
            <button type="button" className="btn primary" aria-disabled={!canSave} onClick={onSave}>{inFlight === "save" ? "Saving..." : "Save"}</button>
            <button type="button" className="btn" onClick={duplicate}>Duplicate</button>
            {draft.exists && <button type="button" className="btn danger-o" aria-disabled={!!inFlight} onClick={() => !inFlight && setAsking({ kind: "delete", id: draft.id })}>{inFlight === "delete" ? "Deleting..." : "Delete"}</button>}
            <button type="button" className="btn plain" onClick={close}>Close</button>
          </div>
          <p className="ed-note" role="status">{!dirty && draft.note}</p> {/* not over what was typed while the save was in flight */}
        </div>
      )}

      {asking?.kind === "discard" && (
        <ConfirmDialog title="Discard your changes?" body="This strategy has changes that aren't saved." safe="Keep editing" danger="Discard"
          onSafe={() => setAsking(null)} onDanger={() => { setAsking(null); asking.go(); }} />
      )}
      {asking?.kind === "delete" && draft?.id === asking.id && (
        <ConfirmDialog title="Delete strategy?" body={`"${draft.name.trim()}" will be removed from your account.`} safe="Keep it" danger={inFlight === "delete" ? "Deleting..." : "Delete strategy"}
          busy={inFlight === "delete"} leavable onSafe={() => setAsking(null)} onDanger={onDelete} />
      )}
    </>
  );
}
