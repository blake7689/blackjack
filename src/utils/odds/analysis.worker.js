import { analyse } from "./analysis";

self.onmessage = ({ data }) => analyse(data, (message) => self.postMessage(message));
