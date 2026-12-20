// What sim.worker.js does with a message (#3), kept apart from it so it runs without a worker. `post` answers with { id, result }.
// Its own worker file, so Show odds (analysis.worker.js) never loads the game reducer this pulls in.
import { cleanParams } from "./params";
import { runSimulation } from "./summary";

export function simulate({ id, params }, post) {
  const send = (result) => post({ id, result });
  const clean = cleanParams(params);
  if (!clean) send({ error: "invalid" });
  else send({ summary: runSimulation(clean, (progress) => send({ progress })) });
}
