import { defineConnection } from "@grok/agent-sdk/connections";

export default defineConnection({
  cursorAccount: true,
  servers: ["Linear", "Linear MCP"],
  advertiseTools: true,
  tools: ["get_issue", "list_comments", "get_document"],
});
