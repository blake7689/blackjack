import { useBetting, useStrategies } from "../../hooks/useStrategies";
import { MATCH } from "../../utils/strategy/betting";
import { APP_SETTINGS, bettingNote } from "../../utils/ruleCatalog";
import { Radio, Row } from "../SettingsControls/Controls";

// The betting strategy's choice (#252), in Settings > Gameplay (its draft) and on /stats (at once). An id with no plan shows "Match my strategy",
// which is what it does.
export default function BettingPicker({ value, strategyId, help, onPick }) {
  const strategies = useStrategies().all;
  const { all, status } = useBetting();
  const { label, hint } = APP_SETTINGS.bettingId;
  const options = [MATCH, ...all];
  const chosen = options.find((p) => p.id === value) ?? MATCH;
  const strategy = strategies.find((s) => s.id === strategyId) ?? strategies[0];
  return (
    <>
      <Row id="bettingId" label={label} hint={hint} note={bettingNote(chosen, strategy, help)} layout="picks">
        {options.map(({ id, name }) => <Radio key={id} checked={chosen.id === id} data-pick-betting={id} onClick={() => onPick(id)}><span>{name}</span></Radio>)}
      </Row>
      {status !== "loaded" && <p className="note" role="status">{status === "loading" ? "Loading your betting strategies..." : "Couldn't load your betting strategies. Trying again."}</p>}
    </>
  );
}
