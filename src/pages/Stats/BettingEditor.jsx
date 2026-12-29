import { Switch } from "../../components/SettingsControls/Controls";
import { useBetting } from "../../hooks/useStrategies";
import { newRequestId } from "../../utils/ledgerCall";
import { planDraftOf, planOf, planProblems } from "../../utils/strategy/betting";
import { COUNTS } from "./codes";
import ItemEditor from "./ItemEditor";

const WORDS = {
  heading: "Your betting strategies", none: "No betting strategies of your own yet", create: "New betting strategy", title: "Betting strategy editor",
  noun: "betting strategy", fresh: "Give the betting strategy a name.",
};
const MOVES = [["next", "Next step"], ["first", "First step"], ["back", "One step back"], ["stay", "Same step"]];
const AT_END = [["first", "Start again"], ["stay", "Stay there"]];
const ERRORS = {
  unit: "A whole number from 1 to 99999.",
  maxBet: "A whole number, from the unit up to 1,000,000.",
  steps: "1 to 10 whole numbers from 1 to 999, with commas between them.",
  count: "Each count takes a whole number from 0 to 999.",
};
const invalid = (draft) => Object.values(planProblems(draft)).some(Boolean);
const blank = () => planDraftOf({ id: newRequestId(), name: "My betting", unit: 25, maxBet: 200, steps: "1,2,4", onWin: "next", onLoss: "first", atEnd: "first", count: null }, false);
const KIND = { prefix: "bed", attr: "data-betting", draftOf: planDraftOf, recordOf: planOf, blank, invalid };

// The player's own betting strategies and the editor (#252, ItemEditor).
export default function BettingEditor() {
  const store = useBetting();
  return (
    <ItemEditor store={store} words={WORDS} kind={KIND}>
      {(draft, edit) => {
        const bad = planProblems(draft);
        const field = (key, label, props) => (
          <div>
            <label>{label}
              <input value={draft[key]} autoComplete="off" aria-invalid={bad[key]} aria-describedby={bad[key] ? `bed-${key}-err` : undefined}
                onChange={(e) => edit({ [key]: e.target.value })} {...props} />
            </label>
            {bad[key] && <span className="ferr" id={`bed-${key}-err`}>{ERRORS[key]}</span>}
          </div>
        );
        const choice = (key, label, options) => (
          <label>{label}
            <select value={draft[key]} onChange={(e) => edit({ [key]: e.target.value })}>
              {options.map(([value, name]) => <option key={value} value={value}>{name}</option>)}
            </select>
          </label>
        );
        return (
          <>
            <div className="inputs">
              {field("unit", "Unit", { inputMode: "numeric", maxLength: 5 })}
              {field("maxBet", "Maximum bet per spot", { inputMode: "numeric", maxLength: 7 })}
            </div>
            <div className="inputs">
              {field("steps", "Bet steps, in units (such as 1,3,2,6)", { maxLength: 60 })}
            </div>
            <div className="inputs">
              {choice("onWin", "After a win", MOVES)}
              {choice("onLoss", "After a loss", MOVES)}
              {choice("atEnd", "Next, from the last step", AT_END)}
            </div>
            <p className="note">A win or a loss is the whole round&apos;s total. A push stays on the same step.</p>
            <Switch id="bed-count" label="Bet by the true count" hint="Multiplies the step's bet by a figure for the true count" checked={draft.byCount} onChange={(byCount) => edit({ byCount })} />
            {draft.byCount && (
              <>
                <fieldset className="ed-units">
                  <legend>Times the bet at each true count (0 sits out)</legend>
                  {COUNTS.map((count, i) => (
                    <label key={count}><span>{count}</span>
                      <input value={draft.count[i]} inputMode="numeric" maxLength={3} aria-label={`Times the bet at true count ${count}`} aria-invalid={bad.count}
                        aria-describedby={bad.count ? "bed-count-err" : undefined} onChange={(e) => edit({ count: draft.count.map((u, n) => (n === i ? e.target.value : u)) })} />
                    </label>
                  ))}
                </fieldset>
                {bad.count && <p className="ferr" id="bed-count-err">{ERRORS.count}</p>}
              </>
            )}
          </>
        );
      }}
    </ItemEditor>
  );
}
