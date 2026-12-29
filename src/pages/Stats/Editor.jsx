import { Switch } from "../../components/SettingsControls/Controls";
import { useGameState } from "../../hooks/useGame";
import { useBetting, useStrategies } from "../../hooks/useStrategies";
import { newRequestId } from "../../utils/ledgerCall";
import { basicChart } from "../../utils/strategy/charts";
import { draftOf, rampInvalid, recordOf } from "../../utils/strategy/draft";
import ChartGrid from "./ChartGrid";
import { COUNTS } from "./codes";
import ItemEditor from "./ItemEditor";

const WORDS = { heading: "Your strategies", none: "None of your own yet", create: "New strategy", title: "Strategy editor", noun: "strategy", fresh: "Give the strategy a name." };

// The player's own strategies and the editor (#3, ItemEditor).
export default function Editor() {
  const { settings } = useGameState();
  const store = useStrategies();
  const otherBetting = useBetting().all.some((p) => p.id === settings.bettingId); // then this ramp suggests nothing (#252)
  const blank = () => draftOf({ id: newRequestId(), name: "My strategy", chart: basicChart(settings), deviations: false, betRamp: null }, false);

  return (
    <ItemEditor store={store} words={WORDS} kind={{ prefix: "ed", attr: "data-strategy", draftOf, recordOf, blank, invalid: rampInvalid }}>
      {(draft, edit) => {
        const badRamp = rampInvalid(draft);
        return (
          <>
            <Switch id="st-dev" label="Deviations" hint="Change the move when the count says so" checked={draft.deviations} onChange={(deviations) => edit({ deviations })} />
            <Switch id="st-bet" label="Suggest a bet" hint="Coach suggests a bet from the true count" checked={draft.bet} onChange={(bet) => edit({ bet })}
              note={otherBetting && draft.bet ? "Not used while another betting strategy is chosen." : undefined} />
            {draft.bet && (
              <>
                <div className="inputs">
                  <label>Unit
                    <input value={draft.unit} inputMode="numeric" maxLength={5} aria-invalid={badRamp} aria-describedby={badRamp ? "ed-ramp-err" : undefined}
                      onChange={(e) => edit({ unit: e.target.value })} />
                  </label>
                </div>
                <fieldset className="ed-units">
                  <legend>Units at each true count</legend>
                  {COUNTS.map((count, i) => (
                    <label key={count}><span>{count}</span>
                      <input value={draft.units[i]} inputMode="numeric" maxLength={3} aria-label={`Units at true count ${count}`} aria-invalid={badRamp}
                        aria-describedby={badRamp ? "ed-ramp-err" : undefined} onChange={(e) => edit({ units: draft.units.map((u, n) => (n === i ? e.target.value : u)) })} />
                    </label>
                  ))}
                </fieldset>
                {badRamp && <p className="ferr" id="ed-ramp-err">The unit is a whole number from 1 to 99999, and each count takes 0 to 999 units.</p>}
              </>
            )}
            <ChartGrid key={draft.id} chart={draft.chart} basic={basicChart(settings)} deviations={draft.deviations} countRules={draft.countRules} settings={settings}
              onChange={(chart) => edit({ chart })} onRules={(countRules) => edit({ countRules })} />
          </>
        );
      }}
    </ItemEditor>
  );
}
