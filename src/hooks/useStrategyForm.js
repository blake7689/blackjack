import { useEffect, useState } from "react";
import { useGameActions, useGameState } from "./useGame";
import { useBetting, useStrategies } from "./useStrategies";
import { leaveGuard } from "../utils/leaveGuard";
import { UNLOADED_SAVE } from "../utils/ruleCatalog";
import { planInvalid, planOf } from "../utils/strategy/betting";
import { rampInvalid, recordOf, writeFailure } from "../utils/strategy/draft";

const FAILED_SAVE = "Couldn't save your strategy settings to your account. They apply here until you reload.";
const without = (keys) => (values) => Object.fromEntries(Object.entries(values).filter(([key]) => !keys.includes(key)));

// Saves one editor's draft (usePlayerItems' store). The answer is written only to the draft it was sent from; a refusal shows in the editor.
async function saveItem({ draft, setDraft, save }, toRecord, noun) {
  const record = toRecord(draft);
  const patch = (values) => setDraft((d) => (d?.id === record.id ? { ...d, ...values } : d));
  patch({ error: "" });
  try {
    if (!await save(record)) return false; // already being written, or signed out meanwhile
    patch({ exists: true, base: JSON.stringify(record) });
    return true;
  } catch (err) {
    patch({ error: writeFailure(err, "save", noun) });
    return false;
  }
}

// The unsaved work of Analytics > Strategy (#256), saved and discarded as one, like Settings: the choices (`edits`, only what differs from the
// saved settings) and the two editors' drafts. Held by the page, so it outlives the section and the filters. `onRefused`: an editor's part did
// not save. While anything is unsaved, the app's own links ask first (`leaving`).
export function useStrategyForm(onRefused) {
  const { settings, settingsUnloaded } = useGameState();
  const { changeSettings, getSavedSettings } = useGameActions();
  const strategies = useStrategies();
  const betting = useBetting();
  const [edits, setEdits] = useState({});
  const [unsent, setUnsent] = useState({}); // choices whose save failed, with the value each replaced: they apply here already
  const [notice, setNotice] = useState(null); // the last save's message: [] is "Saved", else the parts that failed ({ part, text })
  const [saving, setSaving] = useState(false);
  const [leaving, setLeaving] = useState(null); // { go }

  // A strategy picked here and deleted before the save is not a choice any more.
  const gone = [["strategyId", strategies], ["bettingId", betting]]
    .filter(([key, { all }]) => edits[key] !== undefined && edits[key] !== "strategy" && !all.some((item) => item.id === edits[key]))
    .map(([key]) => key);
  if (gone.length) { setEdits(without(gone)); setUnsent(without(gone)); }

  const values = { ...settings, ...edits };
  // A failed choice is unsaved until the account holds what applies here (a later save of anything sends every setting).
  const account = getSavedSettings?.();
  const behind = (k) => k in unsent && (!account || account[k] !== settings[k]);
  const changed = Object.keys({ ...unsent, ...edits }).filter((k) => behind(k) || (k in edits && edits[k] !== settings[k]));
  // `pending`: not on the server (a new draft never saved counts, edited or not, or nothing could save it). `ready`: pending and fit to send.
  const editors = [[strategies, recordOf, rampInvalid, "strategy"], [betting, planOf, planInvalid, "betting strategy"]].map(([store, toRecord, invalid, noun]) => {
    const { draft, dirty } = store;
    const pending = !!draft && (dirty || !draft.exists);
    return { store, toRecord, noun, pending, ready: pending && !store.writing[draft.id] && !!draft.name.trim() && !invalid(draft) };
  });
  const count = changed.length + editors.filter((e) => e.pending).length;
  const canSave = changed.length > 0 || editors.some((e) => e.ready);
  // "Saved" goes with the next change, a failure with the work it names (saved, discarded or deleted).
  const waiting = { choices: changed.length > 0, strategy: editors[0].pending, "betting strategy": editors[1].pending };
  const left = notice?.filter((p) => waiting[p.part]);
  if (notice && (notice.length ? left.length < notice.length : count > 0)) setNotice(left.length ? left : null);

  const pick = (patch) => { setNotice(null); setEdits((e) => ({ ...e, ...patch })); };

  const save = async () => {
    if (!canSave || saving) return;
    setSaving(true);
    setNotice(null);
    // Everything is sent at once, so a Discard meanwhile cannot send what it just dropped.
    const sent = Object.fromEntries(changed.map((k) => [k, values[k]]));
    const request = changed.length ? changeSettings(sent) : null;
    request?.catch(() => {}); // its failure is told below
    setEdits({});
    setUnsent({});
    const answers = editors.filter((e) => e.pending).map(async (e) => (e.ready && await saveItem(e.store, e.toRecord, e.noun) ? null : { part: e.noun, text: `Your ${e.noun} isn't saved yet.` }));
    const problems = (await Promise.all(answers)).filter(Boolean);
    if (problems.length) onRefused();
    if (request) {
      try {
        if (await request === false) return setSaving(false); // signed out meanwhile (#212)
      } catch {
        // still unsaved, unless picked again while this was on its way
        setEdits((e) => ({ ...sent, ...e }));
        setUnsent((u) => ({ ...Object.fromEntries(changed.map((k) => [k, unsent[k] ?? settings[k]])), ...u }));
        problems.push({ part: "choices", text: settingsUnloaded ? UNLOADED_SAVE : FAILED_SAVE });
      }
    }
    setNotice(problems);
    setSaving(false);
  };

  const discard = () => {
    setNotice(null);
    setEdits({});
    // A failed choice goes back to the account's own value, sent too in case the failed save did arrive. Before the saved settings have loaded
    // nothing is sent (changeSettings refuses), so the value it replaced is put back here.
    const back = Object.fromEntries(Object.keys(unsent).filter(behind).map((k) => [k, account ? account[k] : unsent[k]]));
    if (Object.keys(back).length) changeSettings(back).catch(() => {});
    setUnsent({});
    editors.forEach((e) => e.pending && e.store.setDraft(null));
  };

  const dirty = changed.length > 0 || strategies.dirty || betting.dirty;
  useEffect(() => {
    if (!dirty) return undefined;
    leaveGuard.ask = (go) => setLeaving({ go });
    const warn = (e) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => { leaveGuard.ask = null; window.removeEventListener("beforeunload", warn); };
  }, [dirty]);

  const shownNotice = notice && (notice.length ? { text: notice.map((p) => p.text).join(" "), error: true } : { text: "Saved" });
  return { edits, pick, count, canSave, saving, save, discard, notice: shownNotice, leaving, stay: () => setLeaving(null) };
}
