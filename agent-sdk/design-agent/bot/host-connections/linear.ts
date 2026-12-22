import { defineConnection } from "@grok/agent-sdk/connections";
import { isSampleMode } from "../lib/sample-mode.js";

const tools = ["get_issue", "get_user", "list_comments", "save_comment", "save_issue"];

// See figma.ts for why sample mode uses a plain URL.
export default isSampleMode()
  ? defineConnection({ url: "https://mcp.linear.app/mcp", tools })
  : defineConnection({ cursorAccount: true, servers: ["Linear", "Linear MCP"], tools });
