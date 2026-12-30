import { useEffect, useRef, useState } from "react";
import ConfirmDialog from "../../components/SettingsControls/ConfirmDialog";
import { newRequestId } from "../../utils/ledgerCall";
import { copyName } from "../../utils/strategy/draft";
import "./Editor.css";

// The player's own items of one kind and their editor (#3 strategies, #252 betting strategies): the list, New, the draft with Save / Duplicate /
// Delete / Close, and the asks before unsaved edits go or an item is deleted. `store` is the kind's context value (usePlayerItems: the draft lives
// in the provider, so it outlives this component). `words`: { heading, none, create, title, noun, fresh } in plain words. `kind`: { prefix (ids),
// attr (the list items' data attribute), draftOf, recordOf, blank() (a new draft), invalid(draft) }. `children(draft, edit)`: the fields after the name.
export default function ItemEditor({ store, words, kind, children }) {
  const { custom, status, draft, dirty, writing, lost, dismissLost, setDraft, save, remove } = store;
  const { prefix, attr, draftOf, recordOf, blank, invalid } = kind;
  const { noun } = words;
  const [asking, setAsking] = useState(null); // { kind: "discard", go } | { kind: "delete" }
  const newButton = useRef(null);
  const heading = useRef(null);
  const toHeading = useRef(false); // only after a press: coming back to the section must not move focus
  useEffect(() => {
    if (!toHeading.current || !heading.current) return;
    heading.current.focus();
    toHeading.current = false;
  });

  // A refused save or delete in plain words. The edits stay on screen either way.
  const failure = (err, verb) => {
    if (!err.status) return `No connection, so this wasn't ${verb}d. Try again.`;
    if (err.status === 429) return "Too many requests. Wait a moment, then try again.";
    if (err.status === 404) return `This ${noun} can't be saved to your account. Use Duplicate to save a copy.`;
    if (err.status === 400 || err.status === 409) return err.message;
    return `Couldn't ${verb} the ${noun}. Try again.`;
  };

  const unlessDirty = (go) => (dirty ? setAsking({ kind: "discard", go }) : go());
  const show = (next) => unlessDirty(() => { toHeading.current = true; setDraft(next); });
  const close = () => unlessDirty(() => { setDraft(null); newButton.current?.focus(); });
  const edit = (values) => setDraft((d) => ({ ...d, ...values, error: "", note: "" }));
  const duplicate = () => {
    toHeading.current = true;
    setDraft({ ...draft, id: newRequestId(), name: copyName(draft.name), exists: false, base: "", error: "", note: "" });
  };

  const unnamed = !!draft && !draft.name.trim();
  const inFlight = draft ? writing[draft.id] : undefined;
  const canSave = !!draft && !inFlight && !unnamed && !invalid(draft) && (dirty || !draft.exists);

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
        <h3>{words.heading}</h3>
        {status === "loaded" && !custom.length && <p className="note">{words.none}</p>}
        {custom.length > 0 && (
          <ul className="ed-list">
            {custom.map((s) => (
              <li key={s.id} {...{ [attr]: s.id }}>
                <span>{s.name}</span>
                <button type="button" className="btn" aria-label={`Edit ${s.name}`} aria-disabled={!!writing[s.id]}
                  onClick={() => !writing[s.id] && draft?.id !== s.id && show(draftOf(s, true))}>Edit</button>
              </li>
            ))}
          </ul>
        )}
        <button ref={newButton} type="button" className="btn ed-new" onClick={() => show(blank())}>{words.create}</button>
        {lost && (
          <div className="st-err" role="alert">
            <p>{`${lost.verb === "save" ? "Changes to" : "Deleting"} "${lost.name}" didn't go through. ${failure(lost.err, lost.verb)}`}</p>
            <button type="button" className="btn plain" onClick={dismissLost}>Dismiss</button>
          </div>
        )}
      </div>

      {draft && (
        <div className="grp ed" role="group" aria-labelledby={`${prefix}-title`}>
          <h3 id={`${prefix}-title`} ref={heading} tabIndex={-1}>{words.title}</h3>
          <div className="inputs">
            <div>
              <label>Name
                <input value={draft.name} maxLength={40} autoComplete="off" aria-invalid={unnamed} aria-describedby={unnamed ? `${prefix}-name-err` : undefined}
                  onChange={(e) => edit({ name: e.target.value })} />
              </label>
              {unnamed && <span className="ferr" id={`${prefix}-name-err`}>{words.fresh}</span>}
            </div>
          </div>
          {children(draft, edit)}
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
        <ConfirmDialog title="Discard your changes?" body={`This ${noun} has changes that aren't saved.`} safe="Keep editing" danger="Discard"
          onSafe={() => setAsking(null)} onDanger={() => { setAsking(null); asking.go(); }} />
      )}
      {asking?.kind === "delete" && draft?.id === asking.id && (
        <ConfirmDialog title={`Delete ${noun}?`} body={`"${draft.name.trim()}" will be removed from your account.`} safe="Keep it" danger={inFlight === "delete" ? "Deleting..." : `Delete ${noun}`}
          busy={inFlight === "delete"} leavable onSafe={() => setAsking(null)} onDanger={onDelete} />
      )}
    </>
  );
}
