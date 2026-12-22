import { defineConnection } from "@grok/agent-sdk/connections";

export default defineConnection({
  cursorAccount: true,
  servers: ["Linear", "Linear MCP"],
  tools: ["save_comment", "save_issue"],
});
