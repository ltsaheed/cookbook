import { defineConnection } from "@grok/agent-sdk/connections";

export default defineConnection({
  cursorAccount: true,
  servers: ["Jira"],
  advertiseTools: true,
  tools: [
    "getAccessibleAtlassianResources",
    "getJiraIssue",
    "searchJiraIssuesUsingJql",
    "getJiraIssueRemoteIssueLinks",
    "getJiraProjectIssueTypesMetadata",
    "getJiraIssueTypeMetaWithFields",
  ],
});
