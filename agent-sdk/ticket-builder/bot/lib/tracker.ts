import type { TrackerConfig } from "./types.js";

const tracker: TrackerConfig = {
  kind: "linear",
  readConnection: "tracker",
  writeConnection: "writes",
};

export default tracker;
