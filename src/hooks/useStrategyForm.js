import { useCallback, useState } from "react";
import { useGameActions, useGameState } from "./useGame";
import { useBetting, useStrategies } from "./useStrategies";
import { useLeaveGuard } from "./useLeaveGuard";
import { useMounted } from "./useMounted";
import { UNLOADED_SAVE } from "../utils/ruleCatalog";
import { planDraftOf, planInvalid, planOf } from "../utils/strategy/betting";
import { draftOf, rampInvalid, recordOf, writeFailure } from "../utils/strategy/draft";

const FAILED_SAVE = "Couldn't save your strategy settings to your account. They apply here until you reload.";
// Never a stored version: a save naming it learns whether the item is there, and overwrites nothing (#256).
const LONG_AGO = "2000-01-01T00:00:00Z";
const without = (keys) => (values) => Object.fromEntries(Object.entries(values).filter(([key]) => !keys.includes(key)));

// Saves one editor's draft (usePlayerItems' store). The answer is written only to the draft it was sent from; a refusal shows in the editor, and a
// newer change elsewhere is put on the draft (`conflict`) for the page to ask about. `anyway`: save over it.
// `tried` stays on a draft that has been sent: a lost answer may have stored it, so it is then never sent without a version.
async function saveItem({ draft, setDraft, save }, toRecord, noun, anyway) {
  const record = toRecord(draft);
  const patch = (values) => setDraft((d) => (d?.id === record.id ? { ...d, ...values } : d));
  const since = anyway ? undefined : draft.updatedAt ?? (draft.exists || draft.tried ? LONG_AGO : undefined);
  patch({ error: "", conflict: undefined, tried: true });
  try {
    const stored = await save(record, { since, create: !draft.exists });
    if (!stored) return false; // already being written, or signed out meanwhile
    patch({ exists: true, base: JSON.stringify(record), updatedAt: stored.updatedAt });
    return true;
  } catch (err) {
    patch(err.reason ? { conflict: { message: err.message, current: err.current } } : { error: writeFailure(err, "save", noun) });
    return false;
  }
}

// The unsaved work of Analytics > Strategy (#256), saved and discarded as one, like Settings: the choices (`edits`, only what differs from the
// saved settings) and the two editors' drafts. Held by the page, so it outlives the section and the filters. `onRefused`: an editor's part did
// not save. While anything is unsaved, the app's own links and the browser's Back ask first (`leaving`).
export function useStrategyForm(onRefused) {
  const { settings, settingsUnloaded, savedSettings: account } = useGameState();
  const { changeSettings, saveFailureTeller } = useGameActions();
  const mounted = useMounted();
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
  // A failed save's keys go with the next one: a failed choice the account now holds is saved.
  const held = account ? Object.keys(unsent).filter((k) => account[k] === settings[k]) : [];
  if (held.length) setUnsent(without(held));
  const changed = Object.keys({ ...unsent, ...edits }).filter((k) => k in unsent || edits[k] !== settings[k]);
  // `pending`: not on the server (a new draft never saved too, edited or not, or nothing could save it). `ready`: pending and fit to send.
  // `untouched`: a new draft as it was opened (#260): savable, but not counted as a change.
  const editors = [
    { store: strategies, toRecord: recordOf, toDraft: draftOf, invalid: rampInvalid, noun: "strategy", title: "Strategy editor" },
    { store: betting, toRecord: planOf, toDraft: planDraftOf, invalid: planInvalid, noun: "betting strategy", title: "Betting strategy editor" },
  ].map((editor) => {
    const { store, invalid } = editor;
    const { draft, dirty } = store;
    const pending = !!draft && (dirty || !draft.exists);
    const sendable = !!draft && !store.writing[draft.id] && !!draft.name.trim() && !invalid(draft);
    return { ...editor, pending, sendable, ready: pending && sendable, untouched: !!draft && !draft.exists && !dirty };
  });
  const count = changed.length + editors.filter((e) => e.pending && !e.untouched).length;
  const canSave = changed.length > 0 || editors.some((e) => e.ready);
  // What the bar says when untouched new drafts are all there is.
  const untouched = editors.filter((e) => e.untouched);
  const note = !count && untouched.length ? `New ${untouched.length > 1 ? "strategies" : untouched[0].noun} not saved` : null;
  // "Saved" goes with the next change, a failure with the work it names (saved, discarded or deleted).
  const waiting = { choices: changed.length > 0, strategy: editors[0].pending, "betting strategy": editors[1].pending };
  const left = notice?.filter((p) => waiting[p.part]);
  if (notice && (notice.length ? left.length < notice.length : count > 0 || !!note)) setNotice(left.length ? left : null);

  const pick = (patch) => { setNotice(null); setEdits((e) => ({ ...e, ...patch })); };

  // Resolves the notice's part for an editor that did not save, null when it did.
  // `anyway` overwrites the other copy, so it goes even when the draft was typed back to its base while the save was out.
  const sendEditor = async (e, anyway) => ((anyway ? e.sendable : e.ready) && await saveItem(e.store, e.toRecord, e.noun, anyway) ? null : { part: e.noun, text: `Your ${e.noun} isn't saved yet.`, unsent: !e.ready });

  const save = async () => {
    if (!canSave || saving) return;
    setSaving(true);
    setNotice(null);
    // Everything is sent at once, so a Discard meanwhile cannot send what it just dropped.
    const sent = Object.fromEntries(changed.map((k) => [k, values[k]]));
    const request = changed.length ? changeSettings(sent) : null;
    const tellFailure = saveFailureTeller(); // for this sign-in: the editors' answers are awaited first
    request?.catch(() => {}); // its failure is told below
    setEdits({});
    setUnsent({});
    const answers = editors.filter((e) => e.pending).map((e) => sendEditor(e));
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
    // The player has left the page (#260): what was sent and failed is told in a dialog, not a draft that was never sent.
    const untold = problems.filter((p) => !p.unsent).map((p) => p.text).join(" ");
    if (!mounted.current && untold) tellFailure(untold); // an empty one would clear another save's dialog
    setNotice(problems);
    setSaving(false);
  };

  const discard = () => {
    setNotice(null);
    setEdits({});
    // A failed choice goes back to the account's own value, sent too in case the failed save did arrive. Before the saved settings have loaded
    // nothing is sent (changeSettings refuses), so the value it replaced is put back here.
    const back = Object.fromEntries(Object.entries(unsent).map(([k, was]) => [k, account ? account[k] : was]));
    if (Object.keys(back).length) changeSettings(back).catch(() => {});
    setUnsent({});
    editors.forEach((e) => e.pending && e.store.setDraft(null));
  };

  // The first draft with a newer change elsewhere (#256), one at a time: what the page's dialog says and does. `current` null: it was deleted.
  const stuck = editors.find((e) => e.store.draft?.conflict);
  let conflict = null;
  if (stuck) {
    const { store, toDraft, noun, title } = stuck;
    const { message, current } = store.draft.conflict;
    const settle = (values) => store.setDraft((d) => d && { ...d, conflict: undefined, ...values });
    conflict = {
      noun, title, message, deleted: !current,
      take: () => store.setDraft(current ? (d) => ({ ...toDraft(current, true), fromNew: d?.fromNew }) : null),
      keepMine: async () => {
        settle();
        const tellFailure = saveFailureTeller();
        const problem = await sendEditor(stuck, true);
        if (problem && !mounted.current) tellFailure(problem.text); // the player has left the page (#260)
        setNotice((n) => [...(n ?? []).filter((p) => p.part !== noun), ...(problem ? [problem] : [])]);
      },
      later: () => settle({ error: message }), // Escape destroys nothing: the next save asks again
    };
  }

  const askLeave = useCallback((go) => setLeaving({ go }), []);
  // The page's own unload warning is for the choices only: a draft has its own (usePlayerItems), which lets the chunk reload through when the
  // kept copy is this draft (#260).
  useLeaveGuard(changed.length > 0 || strategies.dirty || betting.dirty, askLeave, changed.length > 0);

  const shownNotice = notice && (notice.length ? { text: notice.map((p) => p.text).join(" "), error: true } : { text: "Saved" });
  return { edits, pick, count, note, canSave, saving, save, discard, notice: shownNotice, conflict, leaving, stay: () => setLeaving(null) };
}
