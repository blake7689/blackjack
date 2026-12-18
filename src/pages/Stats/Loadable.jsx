import { useEffect, useState } from "react";
import "../../components/SettingsControls/Dialog.css"; // .btn

// One section's data and its four states. `load(stale)` must be stable; an answer that arrives after it changed or the section went is dropped. //
export default function Loadable({ load, isEmpty, children }) {
  const [result, setResult] = useState(null);
  const [tries, setTries] = useState(0);
  useEffect(() => {
    let stale = false;
    setResult(null);
    load(() => stale).then(
      (data) => { if (!stale) setResult({ data }); },
      () => { if (!stale) setResult({ failed: true }); },
    );
    return () => { stale = true; };
  }, [load, tries]);

  if (!result) return <p className="st-msg st-loading" role="status">Loading your stats...</p>;
  if (result.failed) {
    return (
      <div className="st-msg">
        <p role="alert">Couldn&apos;t load your stats.</p>
        <button type="button" className="btn" onClick={() => setTries((n) => n + 1)}>Try again</button>
      </div>
    );
  }
  if (isEmpty(result.data)) return <p className="st-msg">Play a few rounds to see your stats</p>;
  return children(result.data);
}
