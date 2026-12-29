import { useGameState } from "../../hooks/useGame";
import { GamePhases } from "../../utils/constants/gamePhases";

// What leaving does to the money. Read live: the round plays on behind the dialog. A round is paid only as it reaches POST_ROUND
// (FINISH_RESULTS), so anything dealt and not there yet is lost; a reset before the deal refunds the circle.
export default function LeaveWords() {
  const { phase } = useGameState();
  if (phase === GamePhases.PRE_DEAL) return "Any bet in the circle is returned to you.";
  if (phase === GamePhases.POST_ROUND || phase === GamePhases.END_ROUND) return "This round is already settled.";
  return "This hand ends and any bets on it are lost.";
}
