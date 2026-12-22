import { defineConnection } from "@grok/agent-sdk/connections";

export default defineConnection({
  cursorAccount: true,
  servers: ["SonarQube"],
  advertiseTools: true,
  tools: [
    "list_organizations",
    "search_my_sonarqube_projects",
    "list_branches",
    "search_sonar_issues_in_projects",
    "show_rule",
  ],
});
