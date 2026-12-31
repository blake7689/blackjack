import { createElement, lazy, useEffect, useState } from "react";

const KEY = "bj.chunkReload";

// A reload is safe when the app itself would not warn about leaving (#256): its beforeunload listeners say so for a round in play, a payout not
// answered or kept, and unsaved work. Offline it would land on the browser's offline page.
const canReload = () => navigator.onLine && window.dispatchEvent(new Event("beforeunload", { cancelable: true }));

// A lazy chunk that will not load (a tab left open across a deploy, or offline) would white-screen the app (no error boundary). Reload once to get the
// new build's chunk names; the flag in sessionStorage stops a second failure (still offline) from looping, and a successful load clears it (#169).
// While a reload is not safe the answer is `stuck()` instead. A chunk that failed once is not asked for again by this page: a browser may keep the
// failure, and Vite would skip its CSS the second time.
export function guardImport(load, stuck) {
  let failed;
  const recover = () => {
    if (!canReload()) return stuck();
    let reload = false;
    try {
      if (sessionStorage.getItem(KEY) !== "1") { sessionStorage.setItem(KEY, "1"); reload = true; }
    } catch { /* no flag can be kept, so a reload could loop: fail instead */ }
    if (!reload) throw failed;
    window.location.reload();
    return new Promise(() => {}); // never settles: the page is reloading
  };
  return () => (failed ? Promise.resolve().then(recover) : load().then(
    (mod) => { try { sessionStorage.removeItem(KEY); } catch { /* storage blocked: nothing to clear */ } return mod; },
    (err) => { failed = err; return recover(); },
  ));
}

// `Failed` stands in for the chunk while a reload is not safe, with the same props. React.lazy keeps what it resolved to, so once that has shown the
// next opening gets a fresh one, which asks again. Each opening holds on to the one it started with.
export function lazyReload(load, Failed) {
  const guarded = guardImport(load, () => ({ default: Stuck }));
  let current = lazy(guarded);
  function Stuck(props) {
    useEffect(() => { current = lazy(guarded); }, []);
    return createElement(Failed, props);
  }
  return function Chunk(props) {
    const [Loaded] = useState(() => current);
    return createElement(Loaded, props);
  };
}
