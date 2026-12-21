import type { TrackerConfig } from "./types.js";

const tracker: TrackerConfig = {
  kind: "jira",
  readConnection: "tracker",
  writeConnection: "writes",
};

export default tracker;
