import { useBetting, useStrategies } from "../../hooks/useStrategies";
import { APP_SETTINGS, loadingWords, strategyNote } from "../../utils/ruleCatalog";
import { planFor } from "../../utils/strategy/betting";
import { strategyFor, UNLOADED } from "../../utils/strategy/recommend";
import { Radio, Row } from "../SettingsControls/Controls";

// The active strategy's choice (#3), on /stats > Strategy. An id with no strategy shows Basic, which is what it plays; while
// the list is loading, none.
export default function StrategyPicker({ value, bettingId, suggest, onPick }) {
  const matching = planFor(useBetting(), bettingId) === null; // an unknown id matches the strategy too (#252)
  const strategies = useStrategies();
  const { all, custom, status } = strategies;
  const { label, hint } = APP_SETTINGS.strategyId;
  const chosen = strategyFor(strategies, value);
  return (
    <>
      <Row id="strategyId" label={label} hint={hint} note={chosen === UNLOADED ? undefined : strategyNote(chosen, matching, suggest)} layout={custom.length ? "picks" : undefined}>
        {all.map(({ id, name }) => <Radio key={id} checked={chosen.id === id} data-pick-strategy={id} onClick={() => onPick(id)}><span>{name}</span></Radio>)}
      </Row>
      {status !== "loaded" && <p className="note" role="status">{loadingWords(status, "strategies")}</p>}
    </>
  );
}
