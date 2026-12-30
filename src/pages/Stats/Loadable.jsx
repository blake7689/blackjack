import { useEffect, useRef, useState } from "react";
import "../../components/SettingsControls/Dialog.css"; // .btn

// One section's data and its four states. `load(stale)` must be stable; an answer that arrives after it changed or the section went is dropped. The box holds
// every state and takes the focus from Try again, which goes as it is pressed (#238). //
export default function Loadable({ load, isEmpty, children }) {
  const [result, setResult] = useState(null);
  const [tries, setTries] = useState(0);
  const box = useRef(null);
  useEffect(() => {
    let stale = false;
    setResult(null);
    load(() => stale).then(
      (data) => { if (!stale) setResult({ data }); },
      () => { if (!stale) setResult({ failed: true }); },
    );
    return () => { stale = true; };
  }, [load, tries]);

  const again = () => {
    setTries((n) => n + 1);
    box.current.focus({ preventScroll: true });
  };
  return (
    <div ref={box} tabIndex={-1}>
      {!result ? <p className="st-msg st-loading" role="status">Loading your stats...</p>
        : result.failed ? (
          <div className="st-msg">
            <p role="alert">Couldn&apos;t load your stats.</p>
            <button type="button" className="btn" onClick={again}>Try again</button>
          </div>
        ) : isEmpty(result.data) ? <p className="st-msg">Play a few rounds to see your stats</p> : children(result.data)}
    </div>
  );
}
