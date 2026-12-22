import { defineConnection } from "@grok/agent-sdk/connections";
import { isSampleMode } from "../lib/sample-mode.js";

const tools = ["use_figma"];

// An account connection needs a Cursor sign-in to start. Sample mode never calls this
// connection, so the plain URL lets people try the tools without signing in.
export default isSampleMode()
  ? defineConnection({ url: "https://mcp.figma.com/mcp", tools })
  : defineConnection({ cursorAccount: true, servers: ["Figma"], tools });
