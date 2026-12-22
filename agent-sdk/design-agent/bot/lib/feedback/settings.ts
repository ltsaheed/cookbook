import type { IAskSettings } from "./ask-policy.js";

export interface IFeedbackSettings {
  /** False sends no messages and stores no records. */
  enabled: boolean;
  /** Linear user ID to Slack member ID. Checked before the email lookup. */
  slackUserIds: Readonly<Record<string, string>>;
  /** Look a Linear user up in Slack by email when the map has no entry. */
  lookupByEmail: boolean;
  ask: IAskSettings;
  /** Slack member IDs that may download every record by sending "export feedback". */
  exportUserIds: readonly string[];
}
