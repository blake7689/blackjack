import { useBetting, useStrategies } from "../../hooks/useStrategies";
import { APP_SETTINGS, strategyNote } from "../../utils/ruleCatalog";
import { Radio, Row } from "../SettingsControls/Controls";

// The active strategy's choice (#3), in Settings > Gameplay (its draft) and on /stats (at once). An id with no strategy shows Basic, which is what it plays.
export default function StrategyPicker({ value, bettingId, suggest, onPick }) {
  const matching = !useBetting().all.some((p) => p.id === bettingId); // an unknown id matches the strategy too (#252)
  const { all, custom, status } = useStrategies();
  const { label, hint } = APP_SETTINGS.strategyId;
  const chosen = all.find((s) => s.id === value) ?? all[0];
  return (
    <>
      <Row id="strategyId" label={label} hint={hint} note={strategyNote(chosen, matching, suggest)} layout={custom.length ? "picks" : undefined}>
        {all.map(({ id, name }) => <Radio key={id} checked={chosen.id === id} data-pick-strategy={id} onClick={() => onPick(id)}><span>{name}</span></Radio>)}
      </Row>
      {status !== "loaded" && <p className="note" role="status">{status === "loading" ? "Loading your strategies..." : "Couldn't load your strategies. Trying again."}</p>}
    </>
  );
}
