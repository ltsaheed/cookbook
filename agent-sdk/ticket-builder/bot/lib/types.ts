export type BuildAction = "claim" | "record" | "abort";

export type AbortMode = "drop" | "restore";

export type LabelChange =
  | { action: "claim" }
  | { action: "record" }
  | { action: "abort"; abort: AbortMode };

export type TrackerConfig =
  | { kind: "none" }
  | { kind: "jira"; readConnection: string; writeConnection: string };

export type RemoteLinkResult = "skipped" | "linked" | "failed";

export type ActuateResult =
  | { status: "skipped"; reason: "eval" }
  | { status: "not_connected" }
  | { status: "failed"; message: string }
  | {
      status: "acted";
      labels: string[];
      commented: boolean;
      remoteLink: RemoteLinkResult;
    };
