import { useStrategies } from "../../hooks/useStrategies";
import { APP_SETTINGS } from "../../utils/ruleCatalog";
import { Radio, Row } from "../SettingsControls/Controls";

// The active strategy's choice (#3), in Settings > Gameplay (its draft) and on /stats (at once). An id with no strategy shows Basic, which is what it plays.
export default function StrategyPicker({ value, onPick }) {
  const { all, custom, status } = useStrategies();
  const { label, hint } = APP_SETTINGS.strategyId;
  const checked = all.some((s) => s.id === value) ? value : "basic";
  return (
    <>
      <Row id="strategyId" label={label} hint={hint} layout={custom.length ? "picks" : undefined}>
        {all.map(({ id, name }) => <Radio key={id} checked={checked === id} data-pick-strategy={id} onClick={() => onPick(id)}><span>{name}</span></Radio>)}
      </Row>
      {status !== "loaded" && <p className="note" role="status">{status === "loading" ? "Loading your strategies..." : "Couldn't load your strategies. Trying again."}</p>}
    </>
  );
}
