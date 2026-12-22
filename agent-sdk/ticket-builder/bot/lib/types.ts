export type BuildAction = "claim" | "record" | "abort";

export type AbortMode = "drop" | "restore";

export type LabelChange =
  | { action: "claim" }
  | { action: "record" }
  | { action: "abort"; abort: AbortMode };

export type TrackerConfig =
  | { kind: "none" }
  | { kind: "linear"; readConnection: string; writeConnection: string };

export type PullRequestLinkResult = "skipped" | "linked" | "failed";

export type ActuateResult =
  | { status: "skipped"; reason: "eval" }
  | { status: "not_connected" }
  | { status: "failed"; message: string }
  | {
      status: "acted";
      labels: string[];
      commented: boolean;
      pullRequestLink: PullRequestLinkResult;
    };
