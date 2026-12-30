import { simulate } from "./simulate";

self.onmessage = ({ data }) => simulate(data, (message) => self.postMessage(message));
