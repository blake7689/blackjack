import { Suspense, useEffect, useId, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import { useGameState, useGameActions } from "../../hooks/useGame";
import { useNavActions } from "../../hooks/useNavActions";
import { lazyReload } from "../../utils/lazyReload";
import { FELTS } from "../../utils/theme";
import { selectArrows } from "../SettingsControls/radioArrows";
import "./TopBar.css";

const RulesSheet = lazyReload(() => import("../RulesSheet/RulesSheet")); // #169: loaded when first opened

export const Icon = ({ id }) => <svg aria-hidden="true" focusable="false"><use href={`#${id}`} /></svg>;

// The menu button and its menu (Home, Table rules, Analytics, Strategy, Settings, felt swatches, Log out), the same on the table's top bar and on the
// Settings and Analytics heads. `onRules`: the table opens its own rules sheet; elsewhere the menu does. `felt` / `onFelt`: Settings picks into its
// draft; elsewhere a pick saves at once. The items are only in the page while it is open, so they never double a page's own links and swatches.
export default function TableMenu({ onRules, felt, onFelt }) {
  const { settings } = useGameState();
  const { changeSettings } = useGameActions();
  const { goHome, goSettings, goStats, logOut, confirm } = useNavActions();
  const { pathname } = useLocation();
  const [open, setOpen] = useState(false);
  const [rules, setRules] = useState(false);
  const menuId = useId();
  const feltLabel = useId();
  const navRef = useRef(null);
  const menuBtnRef = useRef(null);

  useEffect(() => setOpen(false), [pathname]);
  useEffect(() => {
    if (!open) return;
    const onPointer = (e) => { if (!navRef.current.contains(e.target) && !menuBtnRef.current.contains(e.target)) setOpen(false); };
    const onKey = (e) => { if (e.key === "Escape") { setOpen(false); menuBtnRef.current.focus({ preventScroll: true }); } };
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const pick = (action) => () => { setOpen(false); menuBtnRef.current.focus({ preventScroll: true }); action(); }; // the menu is closing: any dialog it opens gives focus back to the menu button, not to a hidden item
  // The page already on show: its item only closes the menu (going there again would ask Settings to discard its draft).
  const item = (path, icon, name, action) => (
    <button type="button" className="menu-i" aria-current={pathname === path ? "page" : undefined} onClick={pick(pathname === path ? () => {} : action)}><Icon id={icon} />{name}</button>
  );
  const chosen = felt ?? settings.feltTheme;
  const setFelt = (feltTheme) => () => {
    if (onFelt) onFelt(feltTheme);
    else changeSettings({ feltTheme }).catch(() => {}); // a failed save keeps the felt the player picked
  };

  return (
    <>
      <button ref={menuBtnRef} type="button" className="icon-btn menu-btn" aria-label="Menu" aria-expanded={open} aria-controls={menuId} onClick={() => setOpen((v) => !v)}>
        <Icon id="i-menu" />
      </button>
      <nav ref={navRef} id={menuId} className="menu" aria-label="Menu" hidden={!open}>
        {open && (
          <>
            <button type="button" className="menu-i" onClick={pick(goHome)}><Icon id="i-back" />Home</button>
            <button type="button" className="menu-i" onClick={pick(onRules ?? (() => setRules(true)))}><Icon id="i-rules" />Table rules</button>
            {item("/stats", "i-chart", "Analytics", goStats)}
            <button type="button" className="menu-i" onClick={pick(() => goStats("strategy"))}><Icon id="i-check" />Strategy</button>
            {item("/settings", "i-settings", "Settings", () => goSettings())}
            <hr />
            <p className="menu-h" id={feltLabel}>Felt</p>
            <div className="felts" role="radiogroup" aria-labelledby={feltLabel} onKeyDown={selectArrows}>
              {FELTS.map(([key, name]) => (
                <button key={key} type="button" className="fs" role="radio" aria-checked={chosen === key} aria-label={name} data-felt={key} onClick={setFelt(key)}><i /></button>
              ))}
            </div>
            <hr />
            <button type="button" className="menu-i" onClick={pick(logOut)}><Icon id="i-logout" />Log out</button>
          </>
        )}
      </nav>
      {confirm}
      {rules && <Suspense fallback={null}><RulesSheet settings={settings} onClose={() => setRules(false)} /></Suspense>}
    </>
  );
}
