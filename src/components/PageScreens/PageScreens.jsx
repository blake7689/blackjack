import { useId, useRef } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router-dom";
import { useDialogFocus } from "../../hooks/useDialogFocus";
import Wordmark from "../Wordmark/Wordmark";
import "../../pages/pages.css";
import "../SettingsControls/Dialog.css";

// The standalone screens (#87, DESIGN section 8): the page frame Home, Log in and Create an account share, Loading ("Shuffling up...", while a saved
// session is restored, which can take a cold API start) and Error ("Can't reach the table"). Each screen puts the (decorative) wordmark first and names itself. //
export function Page({ className = "", children }) {
  return (
    <div className="page-screen">
      <main className={`page ${className}`.trim()}>{children}</main>
    </div>
  );
}

// Settings and Analytics without a sign-in. There is no global header: a visitor still needs a way out. //
export function SignedOut({ notice, to }) {
  return (
    <div className="page-bg">
      <div className="page-message">
        {notice && <p className="alert" role="alert">{notice}</p>}
        <p>Please log in to {to}.</p>
        <p className="signed"><Link to="/login">Log in</Link> · <Link to="/">Home</Link></p>
      </div>
    </div>
  );
}

export function LoadingScreen() {
  return (
    <Page>
      <Wordmark className="wm" />
      <div role="status" className="loading">
        <div className="deal-load" aria-hidden="true">
          {[0, 1, 2].map((n) => <i key={n} style={{ "--n": n }}><svg viewBox="0 0 250 363" focusable="false"><use href="#cardback" /></svg></i>)}
        </div>
        <p>Shuffling up...</p>
      </div>
    </Page>
  );
}

// The Error screen, in two wordings. The default (the session restore got no answer): Try again asks it once more; Home gives up on it and shows the signed-out Home
// (the saved sign-in stays until a new one replaces it). `crash` (the error boundary, L2-13, L1-41): the app itself failed, so it says so and offers Reload. //
export function ErrorScreen({ onRetry, onHome, crash = false }) {
  return (
    <Page>
      <Wordmark className="wm" />
      <h1>{crash ? "Something went wrong" : "Can't reach the table"}</h1>
      <p>{crash ? "The table hit an error. Reload to keep playing; your balance is safe on your account." : "Check your connection and try again. Your balance is safe."}</p>
      <div className="btn-col">
        <button type="button" className="btn primary" onClick={onRetry}>{crash ? "Reload" : "Try again"}</button>
        <Link className="btn" to="/" onClick={onHome}>Home</Link>
      </div>
    </Page>
  );
}

// A lazy page or sheet that could not be loaded while a reload would cost something (#256), or after the one automatic reload (#260, utils/lazyReload.js).
// The page offers Reload itself (an installed app window may have none), but not offline; the app's unload warnings still apply. //
export function PageFailed() {
  return (
    <Page>
      <Wordmark className="wm" />
      <div role="alert"><h1>Couldn&apos;t load this page.</h1></div>
      <div className="btn-col">
        <Link className="btn primary" to="/game">Back to the table</Link>
        {navigator.onLine && <button type="button" className="btn" onClick={() => window.location.reload()}>Reload</button>}
      </div>
    </Page>
  );
}

export function SheetFailed({ onClose }) {
  return <NoticeDialog title="Couldn't load the table rules." onClose={onClose} />;
}

// One sentence and Close: also a settings save that failed after its page had gone (providers/GameProvider.jsx). //
export function NoticeDialog({ title, onClose }) {
  const ref = useRef(null);
  const titleId = useId();
  useDialogFocus(ref, onClose);
  return createPortal(
    <div className="dlg-overlay">
      <div ref={ref} className="dlg" role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <h2 id={titleId}>{title}</h2>
        <div className="dlg-act"><button type="button" className="btn plain" onClick={onClose}>Close</button></div>
      </div>
    </div>,
    document.body,
  );
}
