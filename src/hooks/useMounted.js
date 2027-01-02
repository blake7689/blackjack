import { useLayoutEffect, useRef } from "react";

// `.current` is false once the component has gone: for an answer that arrives after it. Set in the effect, so StrictMode's second run finds it true.
// A layout effect: a passive cleanup runs after the next page is on screen, and a failure landing in between would tell nobody.
export function useMounted() {
  const mounted = useRef(true);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  return mounted;
}
