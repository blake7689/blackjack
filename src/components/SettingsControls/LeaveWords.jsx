import { useGameState } from "../../hooks/useGame";
import { GamePhases } from "../../utils/constants/gamePhases";

// What leaving does to the money. Read live: the round plays on behind the dialog. A round is paid once its results show (leaving then
// pays it on the way out), so anything dealt and not there yet is lost; a reset before the deal refunds the circle.
// `handOnly` (Log out): say only that a hand is lost, as a further sentence, and nothing in any other phase. Its results are lost
// too: the payout can't be sent once signed out.
export default function LeaveWords({ handOnly }) {
  const { phase } = useGameState();
  if (handOnly && phase === GamePhases.NONE) return null; // no table (Home, Settings)
  if (phase === GamePhases.PRE_DEAL) return handOnly ? null : "Any bet in the circle is returned to you.";
  if (phase === GamePhases.POST_ROUND || phase === GamePhases.END_ROUND || (phase === GamePhases.RESULTS && !handOnly)) return handOnly ? null : "This round is already settled.";
  return `${handOnly ? " " : ""}This hand ends and any bets on it are lost.`;
}
