import { githubChannel } from "@grok/agent-sdk/channels/github";
import { REPOS } from "../lib/config.js";

export default githubChannel({
  cursorAccount: {
    repos: REPOS,
    permissions: "read",
  },
  onPullRequest: () => null,
});
