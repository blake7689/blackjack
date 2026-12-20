import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { StrategiesContext } from "../context/StrategiesContext";
import { useGameActions } from "../hooks/useGame";
import { usePlayer } from "../hooks/usePlayer";
import { deleteStrategy, getStrategies, saveStrategy } from "../utils/playerEngine";
import { retryWait } from "../utils/retryWait";
import { isDirty } from "../utils/strategy/draft";
import { dropDraft, keepDraft, takeDraft } from "../utils/strategy/savedDraft";
import { STRATEGIES } from "../utils/strategy/recommend";

const BUILT_IN = Object.values(STRATEGIES);
const EMPTY = { custom: [], status: "loading" };
const NONE = [];
// The 409 worth sending again; the other one is the 20-strategy limit.
const CLASH = "changed at the same time";
const CLASH_RETRIES = 2;
const byName = (list) => list.sort((a, b) => a.name.localeCompare(b.name));

// The player's strategies (#3) and the editor's draft, and the reducer's active strategy kept in step with the `strategyId` setting (an unknown id
// plays basic). It watches the record itself too: SIGN_OUT puts basic back while the settings stay.
// Accounts change only through a sign-out (#204): `session` counts them, and an answer from an earlier one is dropped (#212).
// An unsaved draft is kept in sessionStorage under the user name while it is dirty and handed back at the next sign-in of that same account, so an expired
// session loses no edits (savedDraft.js; a deliberate log out deletes it, another account never sees it). `lost` is a save or delete that failed after its
// draft was closed, which has no draft left to show the error on.
export function StrategyProvider({ strategyId, active, dispatch, children }) {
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
  const session = useRef(0);
  const changes = useRef(new Map()); // saved (record) and deleted (null) before the list arrived: they win over it
  const idRef = useRef(strategyId); // read after a delete answers
  useEffect(() => { idRef.current = strategyId; }, [strategyId]);

  useEffect(() => {
    if (!signedIn) return undefined;
    const mine = session.current;
    let timer;
    const kept = takeDraft(userRef.current);
    if (kept) setDraft(kept);
    const load = (attempt) => getStrategies().then(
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
      setWriting({});
      setStore(EMPTY);
      setDraft(null);
      setLost(null);
    };
  }, [signedIn]);

  const put = useCallback((id, record) => {
    changes.current.set(id, record);
    setStore((s) => {
      const others = s.custom.filter((item) => item.id !== id);
      return { ...s, custom: record ? byName([...others, record]) : others };
    });
  }, []);

  // One write per id at a time, held here so it outlives the page and a discarded draft. An ignored call resolves false.
  const once = useCallback(async (id, kind, write) => {
    const held = writes.current;
    if (held.has(id)) return false;
    held.set(id, kind);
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

  // Both resolve false when the session changed meanwhile: the answer is another account's.
  const save = useCallback((record) => once(record.id, "save", async () => {
    const mine = session.current;
    for (let attempt = 0; ; attempt += 1) {
      try {
        await saveStrategy(record);
        if (session.current !== mine) return false;
        put(record.id, record);
        return true;
      } catch (err) {
        if (session.current !== mine) return false;
        if (err.status !== 409 || !err.message.includes(CLASH) || attempt === CLASH_RETRIES) throw fail(record.id, record.name, "save", err);
        await new Promise((resolve) => setTimeout(resolve, 500 * (attempt + 1)));
        if (session.current !== mine) return false; // never re-sent with the next account's token
      }
    }
  }), [once, put, fail]);

  const remove = useCallback((id, name) => once(id, "delete", async () => {
    const mine = session.current;
    try {
      await deleteStrategy(id);
    } catch (err) {
      if (session.current !== mine) return false;
      if (err.status !== 404) throw fail(id, name, "delete", err); // 404: already gone
    }
    if (session.current !== mine) return false;
    put(id, null);
    setDraft((d) => (d?.id === id ? null : d));
    // The saved setting follows. A failed save is harmless: an id with no strategy plays basic.
    if (idRef.current === id) changeSettings({ strategyId: "basic" }).catch(() => {});
    return true;
  }), [once, put, changeSettings, fail]);

  const custom = signedIn ? store.custom : NONE;
  const shownDraft = signedIn ? draft : null;
  const dirty = isDirty(shownDraft);
  const all = useMemo(() => [...BUILT_IN, ...custom], [custom]);
  const value = useMemo(
    () => ({ all, custom, status: store.status, draft: shownDraft, dirty, writing, lost, dismissLost: () => setLost(null), setDraft, save, remove }),
    [all, custom, store.status, shownDraft, dirty, writing, lost, save, remove],
  );

  // Kept while dirty, dropped when it stops being (saved, discarded, closed). A sign-out wipes the draft on screen, never the kept copy.
  useEffect(() => {
    if (!signedIn) {
      wasDirty.current = false;
    } else if (dirty) {
      keepDraft(user, shownDraft);
      wasDirty.current = true;
    } else if (wasDirty.current) {
      dropDraft();
      wasDirty.current = false;
    }
  }, [signedIn, dirty, shownDraft, user]);

  useEffect(() => {
    if (!dirty) return undefined;
    const warn = (e) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const wanted = all.find((s) => s.id === strategyId) ?? STRATEGIES.basic;
  useEffect(() => {
    if (active !== wanted) dispatch({ type: "SET_STRATEGY", strategy: wanted });
  }, [active, wanted, dispatch]);

  return <StrategiesContext.Provider value={value}>{children}</StrategiesContext.Provider>;
}
