import type { IFeedbackSettings } from "./feedback/settings.js";

export type Styling = "stylex" | "tailwind" | "css-variables";

export type RepoConfig = {
  /** GitHub repository the design is for, as owner/name. */
  repo: string;
  /** Linear team keys whose issues belong to this repository. */
  linearTeams: string[];
  /** Figma link to the page that holds the brand's variables, styles and components. */
  brandPageUrl: string;
  /** Figma link to the file new screens are drawn in. It can be the brand file. */
  screensFileUrl: string;
  /** Shapes the token names in the handoff notes. It does not change what is drawn. */
  stack: { framework: string; styling: Styling };
};

export type DesignConfig = {
  repos: RepoConfig[];
  labels: { required: string; ready: string };
  /** Page the agent adds to the screens file. It draws only there. */
  screensPage: string;
  feedback: IFeedbackSettings;
};

export const designConfig: DesignConfig = {
  repos: [
    {
      repo: "acme/storefront",
      linearTeams: ["ACME"],
      brandPageUrl:
        "https://www.figma.com/design/REPLACE_WITH_BRAND_FILE_KEY/Brand?node-id=0-1",
      screensFileUrl: "https://www.figma.com/design/REPLACE_WITH_BRAND_FILE_KEY/Brand",
      stack: { framework: "React with TypeScript", styling: "stylex" },
    },
  ],
  labels: { required: "ui-design-required", ready: "ui-design-ready" },
  screensPage: "Agent screens",
  feedback: {
    enabled: true,
    slackUserIds: {},
    lookupByEmail: true,
    ask: { sampleRate: 1, minGapHours: 24 },
    exportUserIds: [],
  },
};

export function findRepo(repo: string): RepoConfig | undefined {
  return designConfig.repos.find((entry) => entry.repo === repo);
}

export function repoForIssue(issueKey: string): RepoConfig | undefined {
  const team = issueKey.slice(0, issueKey.lastIndexOf("-"));
  return designConfig.repos.find((entry) => entry.linearTeams.includes(team));
}

export function configuredRepos(): string {
  return designConfig.repos.map((entry) => entry.repo).join(", ");
}
