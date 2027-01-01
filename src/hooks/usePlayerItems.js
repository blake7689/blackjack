import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { autoReloading } from "../utils/lazyReload";
import { retryWait } from "../utils/retryWait";
import { useGameActions } from "./useGame";
import { usePlayer } from "./usePlayer";

// The 409 worth sending again; the other one is the 20-item limit.
const CLASH = "changed at the same time";
const CLASH_RETRIES = 2;
const EMPTY = { custom: [], status: "loading" };
const NONE = [];
const byName = (list) => list.sort((a, b) => a.name.localeCompare(b.name));

// One kind of the player's saved items (#3 strategies, #252 betting strategies): the list, the editor's draft and the writes. `kind` (a module
// constant): { builtIn, list, put, del, isDirty, draftOf, fromServer (a 409's `current` as the list holds it), drafts, fallback }, `fallback` being the setting change after the chosen one (`chosenId`) is deleted.
// Accounts change only through a sign-out (#204): `session` counts them, and an answer from an earlier one is dropped (#212).
// An unsaved draft is kept in sessionStorage under the user name while it is dirty and handed back at the next sign-in of that same account, so an expired
// session loses no edits (savedDraft.js; a deliberate log out deletes it, another account never sees it). `lost` is a save or delete that failed after its
// draft was closed, which has no draft left to show the error on.
export function usePlayerItems(kind, chosenId) {
  const { player } = usePlayer();
  const { changeSettings } = useGameActions();
  const signedIn = player != null;
  const [store, setStore] = useState(EMPTY);
  const [draft, setDraft] = useState(null);
  const [writing, setWriting] = useState({}); // id -> "save" | "delete" while that write is in flight
  const [lost, setLost] = useState(null); // { name, err, verb }
  const user = player?.userName;
  const userRef = useRef(user);
  const open = useRef(null); // the open draft's id, read when an answer lands
  useEffect(() => { userRef.current = user; open.current = draft?.id; });
  const wasDirty = useRef(false);
  const writes = useRef(new Map());
  const unsure = useRef(new Map()); // id -> the records sent since the last answer that got none (JSON): any may be stored (#256)
  const session = useRef(0);
  const changes = useRef(new Map()); // saved (record) and deleted (null) before the list arrived: they win over it
  const idRef = useRef(chosenId); // read after a delete answers
  useEffect(() => { idRef.current = chosenId; }, [chosenId]);

  useEffect(() => {
    if (!signedIn) return undefined;
    const mine = session.current;
    let timer;
    const kept = kind.drafts.take(userRef.current);
    if (kept) setDraft(kept);
    const load = (attempt) => kind.list().then(
      (list) => {
        if (session.current !== mine) return;
        const kept = list.filter((s) => !changes.current.has(s.id));
        setStore({ status: "loaded", custom: byName([...kept, ...[...changes.current.values()].filter(Boolean)]) });
      },
      () => {
        if (session.current !== mine) return;
        setStore((s) => ({ ...s, status: "failed" }));
        timer = setTimeout(() => load(attempt + 1), retryWait(attempt));
      },
    );
    load(0);
    return () => {
      session.current += 1;
      clearTimeout(timer);
      changes.current = new Map();
      writes.current = new Map();
      unsure.current = new Map();
      setWriting({});
      setStore(EMPTY);
      setDraft(null);
      setLost(null);
    };
  }, [signedIn, kind]);

  const put = useCallback((id, record) => {
    changes.current.set(id, record);
    setStore((s) => {
      const others = s.custom.filter((item) => item.id !== id);
      return { ...s, custom: record ? byName([...others, record]) : others };
    });
  }, []);

  // One write per id at a time, held here so it outlives the page and a discarded draft. An ignored call resolves false.
  const once = useCallback(async (id, verb, write) => {
    const held = writes.current;
    if (held.has(id)) return false;
    held.set(id, verb);
    setLost(null);
    setWriting(Object.fromEntries(held));
    try {
      return await write();
    } finally {
      held.delete(id);
      if (writes.current === held) setWriting(Object.fromEntries(held)); // not after a sign-out
    }
  }, []);

  // The failure of a write whose draft is no longer open is kept for the editor to say; the caller still gets it to throw.
  const fail = useCallback((id, name, verb, err) => {
    if (open.current !== id) setLost({ name, err, verb });
    return err;
  }, []);

  // Both resolve false when the session changed meanwhile: the answer is another account's. `save` otherwise resolves the record as now stored.
  // `since` (#256): the updatedAt it was changed from; a 409 with a `reason` then means a newer change, or a delete, elsewhere. The list takes what
  // the server holds and the error goes on with `current`. `create`: never known to be stored, so "deleted" only means it is not there.
  const save = useCallback((record, { since, create } = {}) => once(record.id, "save", async () => {
    const mine = session.current;
    let expected = since;
    for (let clashes = 0; ;) {
      try {
        const answer = await kind.put(expected ? { ...record, expectedUpdatedAt: expected } : record);
        if (session.current !== mine) return false;
        unsure.current.delete(record.id);
        const stored = { ...record, updatedAt: answer?.updatedAt };
        put(record.id, stored);
        return stored;
      } catch (err) {
        if (session.current !== mine) return false;
        if (!err.status || err.status >= 500) unsure.current.set(record.id, [...(unsure.current.get(record.id) ?? []), JSON.stringify(record)]);
        if (err.reason) {
          if (err.reason === "deleted" && create) { expected = undefined; continue; }
          const current = err.current && kind.fromServer(err.current);
          // Our own write, its answer lost: nothing to ask. Kept until a save is answered: the send below can get lost too.
          if (current && current.updatedAt !== expected && unsure.current.get(record.id)?.includes(kind.draftOf(current, true).base)) {
            expected = current.updatedAt;
            continue;
          }
          unsure.current.delete(record.id);
          put(record.id, current ?? null);
          throw fail(record.id, record.name, "save", Object.assign(err, { current }));
        }
        if (err.status !== 409 || !err.message.includes(CLASH) || clashes === CLASH_RETRIES) throw fail(record.id, record.name, "save", err);
        await new Promise((resolve) => setTimeout(resolve, 500 * ++clashes));
        if (session.current !== mine) return false; // never re-sent with the next account's token
      }
    }
  }), [kind, once, put, fail]);

  const remove = useCallback((id, name) => once(id, "delete", async () => {
    const mine = session.current;
    try {
      await kind.del(id);
    } catch (err) {
      if (session.current !== mine) return false;
      if (err.status !== 404) throw fail(id, name, "delete", err); // 404: already gone
    }
    if (session.current !== mine) return false;
    put(id, null);
    setDraft((d) => (d?.id === id ? null : d));
    // The saved setting follows. A failed save is harmless: an id with nothing behind it means the fallback.
    if (idRef.current === id) changeSettings(kind.fallback).catch(() => {});
    return true;
  }), [kind, once, put, changeSettings, fail]);

  // Leaving the editor (#256): a draft with nothing unsaved is closed, one with edits stays.
  const closeClean = useCallback(() => setDraft((d) => (kind.isDirty(d) ? d : null)), [kind]);

  const custom = signedIn ? store.custom : NONE;
  const status = signedIn ? store.status : "loaded"; // signed out there is no list to wait for (#238)
  const shownDraft = signedIn ? draft : null;
  const dirty = kind.isDirty(shownDraft);
  const all = useMemo(() => [...kind.builtIn, ...custom], [kind, custom]);

  // Kept while dirty, dropped when it stops being (saved, discarded, closed). A sign-out wipes the draft on screen, never the kept copy.
  useEffect(() => {
    if (!signedIn) {
      wasDirty.current = false;
    } else if (dirty) {
      kind.drafts.keep(user, shownDraft);
      wasDirty.current = true;
    } else if (wasDirty.current) {
      kind.drafts.drop();
      wasDirty.current = false;
    }
  }, [kind, signedIn, dirty, shownDraft, user]);

  // Except for the chunk reload (utils/lazyReload.js, #256) when the kept copy is this very draft: it comes back, and /stats, where it is saved, may
  // be the page that needs the reload.
  useEffect(() => {
    if (!dirty) return undefined;
    const warn = (e) => {
      if ((e.autoReload || autoReloading) && kind.drafts.holds(user, shownDraft)) return;
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [kind, dirty, user, shownDraft]);

  return useMemo(
    () => ({ all, custom, status, draft: shownDraft, dirty, writing, lost, dismissLost: () => setLost(null), setDraft, closeClean, save, remove }),
    [all, custom, status, shownDraft, dirty, writing, lost, closeClean, save, remove],
  );
}
