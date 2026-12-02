import cursorCloudAgents from "@grok/agent-sdk/extensions/cursor-cloud-agents";
import { agentConfig } from "../../lib/config.js";

// Mount Cursor Cloud Agents for `launchCloudAgent` / `getCloudAgent` and its
// signed stop-watch webhook channel + wake reminder. Every model-facing tool
// (`cloud__launch`, `cloud__get`, ...) and the generic handoff skill are
// disabled via overlays in this directory so the model can only launch and
// finalize Cloud Agents through our gated `launch_fix` and `finalize_fix` tools.
export default cursorCloudAgents({
  cloud: {
    repos: agentConfig.repos.map((repo) => ({ url: `https://github.com/${repo}` })),
    autoCreatePR: false,
    workOnCurrentBranch: false,
  },
  channels: ["github"],
  needsApproval: false,
  watchStops: true,
});
