import { defineConnection } from "@grok/agent-sdk/connections";

export default defineConnection({
  cursorAccount: true,
  servers: ["Jira"],
  tools: ["addCommentToJiraIssue", "editJiraIssue", "addTeamworkGraphContext"],
});
