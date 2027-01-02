import { useRef, useState } from "react";
import "../../components/SettingsControls/Dialog.css"; // .btn
import { useGameState } from "../../hooks/useGame";
import { useSavedRuns } from "../../hooks/useSavedRuns";
import { useSimRun } from "../../hooks/useSimRun";
import { useBetting, useStrategies } from "../../hooks/useStrategies";
import { APP_SETTINGS, bettingNote, loadingWords, strategyNote } from "../../utils/ruleCatalog";
import { RULE_PRESETS } from "../../utils/rulePresets";
import { cleanParams } from "../../utils/sim/params";
import { bettingChoices, planFor, sized, unitFor, UNLOADED_PLAN } from "../../utils/strategy/betting";
import { strategyFor, UNLOADED } from "../../utils/strategy/recommend";
import { defaultName, LENGTHS } from "../../utils/sim/view";
import SavedRuns from "./SavedRuns";
import SimResults from "./SimResults";
import "./Simulator.css";

const DEFAULT_BET = 10;
const BAD_INPUT = "Check the numbers: a bankroll up to 1,000,000,000, a bet up to 1,000,000 and a whole number from 0 to 4294967295 for the seed.";

// A typed number, with or without the thousands commas and spaces BAD_INPUT is written with (#238). "1,5" is not 15. Empty is not 0.
const numberOf = (text) => Number(text.replace(/\s|,(?=\d{3}\b)/g, "") || NaN);
const randomSeed = () => String(crypto.getRandomValues(new Uint32Array(1))[0]); // never Math.random: the e2e seeds count its draws

// Saves the run on show: once saved, or `stored` (the answer to the save was lost but the list has it: a second PUT would undo a rename or pin
// made since), the button says so. A failure is said under Saved runs, which outlives this form: a new run takes the form away.
function SaveRun({ done, stored, busy, save }) {
  const [name, setName] = useState(() => defaultName(done.params));
  const [saved, setSaved] = useState(false);
  const nameless = !name.trim();
  const off = busy || nameless || saved || stored;
  const submit = async (e) => {
    e.preventDefault();
    if (off) return;
    const words = await save(done.id, { name: name.trim(), pinned: false, params: done.params, summary: done.summary });
    if (words !== null) setSaved(!words);
  };
  return (
    <form className="sim-save" onSubmit={submit}>
      <label htmlFor="sim-name">Run name</label>
      <input id="sim-name" value={name} maxLength={60} autoComplete="off" aria-invalid={nameless} aria-describedby={nameless ? "sim-name-err" : undefined}
        onChange={(e) => setName(e.target.value)} />
      {nameless && <span className="ferr" id="sim-name-err">Give the run a name.</span>}
      <div className="sim-act">
        <button type="submit" className="btn" aria-disabled={off || undefined}>{saved || stored ? "Saved" : "Save run"}</button>
      </div>
    </form>
  );
}

// The simulator (#3): a form, one run at a time in its own worker, the results, and the saved runs. It plays its own shoes and never touches the
// ledger or the balance. Closing the section ends a run.
export default function Simulator({ scope }) {
  const { settings } = useGameState();
  const strategies = useStrategies();
  const plans = useBetting();
  const saved = useSavedRuns();
  const { running, progress, done, error, start, cancel } = useSimRun();
  const [form, setForm] = useState(() => ({
    strategyId: settings.strategyId, bettingId: settings.bettingId, preset: "", decks: "", spots: "1", rounds: String(LENGTHS[0][0]), bankroll: "1000", bet: String(DEFAULT_BET), seed: randomSeed(),
  }));
  const [invalid, setInvalid] = useState(false);
  const runButton = useRef(null);

  const strategy = strategyFor(strategies, form.strategyId);
  const { options: bets, chosen } = bettingChoices(strategy, plans.all, form.bettingId);
  const noPlan = planFor(plans, form.bettingId) === UNLOADED_PLAN;
  const bankroll = numberOf(form.bankroll);
  // null: the strategy's own bets (#252). A preset is sized from the bankroll (#260).
  // shortcut: the unit is fixed for the whole run, unlike the table's; move it in sim/driver.js (and store that in the params) if runs should follow the money.
  const betting = noPlan || chosen.id === "strategy" ? null : sized(chosen, unitFor(bankroll));
  const off = running || noPlan || strategy === UNLOADED; // never run as basic strategy, or with other bets, in place of one that has not loaded (#238)
  const rules = form.preset ? RULE_PRESETS[form.preset] : settings;
  const decks = form.decks || String(rules.deckCount); // follows the rules until picked
  const field = (key) => ({ id: `sim-${key}`, value: form[key], onChange: (e) => setForm((f) => ({ ...f, [key]: e.target.value })) });

  const submit = (e) => {
    e.preventDefault();
    if (off) return;
    const params = cleanParams({
      v: 1, rules: { ...rules, deckCount: Number(decks) }, spots: Number(form.spots), rounds: Number(form.rounds), bankroll,
      bet: betting || strategy.betRamp ? DEFAULT_BET : numberOf(form.bet), seed: numberOf(form.seed), strategy, betting,
    });
    setInvalid(!params);
    if (params) start(params);
  };
  // Focus goes up to the form, where the progress and then the results are.
  const runAgain = (params) => {
    setInvalid(false);
    start(params);
    runButton.current.focus();
  };
  const stop = () => {
    cancel();
    runButton.current.focus();
  };
  const percentDone = Math.round(progress * 100);

  return (
    <>
      <form className="sim-form" onSubmit={submit} noValidate>
        <div className="wide">
          <label htmlFor="sim-strategyId">Strategy</label>
          <select {...field("strategyId")} value={strategy.id} aria-describedby={strategy === UNLOADED ? undefined : "sim-strategy-note"}>
            {strategy === UNLOADED && <option value={UNLOADED.id}>{loadingWords(strategies.status, "strategies")}</option>}
            {strategies.all.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
          </select>
          {strategy !== UNLOADED && <p className="note" id="sim-strategy-note">{strategyNote(strategy, !betting)}</p>}
        </div>
        <div className="wide">
          <label htmlFor="sim-bettingId">{APP_SETTINGS.bettingId.label}</label>
          <select {...field("bettingId")} value={noPlan ? UNLOADED_PLAN.id : betting?.id ?? "strategy"} aria-describedby={betting ? "sim-betting-note" : undefined}>
            {noPlan && <option value={UNLOADED_PLAN.id}>{loadingWords(plans.status, "betting strategies")}</option>}
            {bets.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
          </select>
          {betting && <p className="note" id="sim-betting-note">{bettingNote(betting, strategy, undefined, true, { bankroll })}</p>}
        </div>
        <div className="wide">
          <label htmlFor="sim-preset">Rules to play</label>
          {/* new rules bring their own deck count */}
          <select id="sim-preset" value={form.preset} onChange={(e) => setForm((f) => ({ ...f, preset: e.target.value, decks: "" }))}>
            <option value="">Current table</option>
            {Object.keys(RULE_PRESETS).map((name) => <option key={name} value={name}>{name}</option>)}
          </select>
        </div>
        <div>
          <label htmlFor="sim-decks">Decks</label>
          <select {...field("decks")} value={decks}>
            {[1, 2, 3, 4, 5, 6, 7, 8].map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        </div>
        <div>
          <label htmlFor="sim-spots">Spots</label>
          <select {...field("spots")}>
            {[1, 2, 3].map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        </div>
        <div className="wide">
          <label htmlFor="sim-rounds">Length</label>
          <select {...field("rounds")}>
            {LENGTHS.map(([value, name]) => <option key={value} value={value}>{name}</option>)}
          </select>
        </div>
        <div>
          <label htmlFor="sim-bankroll">Bankroll</label>
          <input {...field("bankroll")} inputMode="decimal" autoComplete="off" />
        </div>
        {betting || strategy.betRamp ? <p className="note">{betting ? "Bets follow the betting strategy." : "Bets follow the strategy's bet ramp."}</p> : (
          <div>
            <label htmlFor="sim-bet">Bet</label>
            <input {...field("bet")} inputMode="decimal" autoComplete="off" />
          </div>
        )}
        <div className="wide">
          <label htmlFor="sim-seed">Seed</label>
          <input {...field("seed")} inputMode="numeric" autoComplete="off" aria-describedby="sim-seed-note" />
          <p className="note" id="sim-seed-note">The same seed and rules deal the same shoes, so runs can be compared.</p>
        </div>
        <div className="sim-act wide">
          <button ref={runButton} type="submit" className="btn primary" aria-disabled={off || undefined}>Run</button>
          {running && <button type="button" className="btn" onClick={stop}>Cancel</button>}
        </div>
      </form>
      {invalid && <p className="st-err" role="alert">{BAD_INPUT}</p>}
      {error && <p className="st-err" role="alert">{error}</p>}
      {running && (
        <div className="sim-progress">
          <label htmlFor="sim-progress">Simulating... {percentDone}%</label>
          <progress id="sim-progress" max={100} value={percentDone} />
        </div>
      )}
      <p className="sr-only" role="status">{done ? "Simulation finished" : ""}</p>
      {done && (
        <div className="grp">
          <h3>Results</h3>
          <SimResults params={done.params} summary={done.summary} scope={scope} />
          <SaveRun key={done.id} done={done} stored={saved.runs.some((run) => run.id === done.id)} busy={saved.busy} save={saved.save} />
        </div>
      )}
      <SavedRuns saved={saved} running={running} onRunAgain={runAgain} scope={scope} />
    </>
  );
}
