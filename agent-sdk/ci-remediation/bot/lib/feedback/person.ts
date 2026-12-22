import type { ISlackClient } from "./slack.js";

const NOREPLY_EMAIL = /@users\.noreply\.github\.com$|^noreply@/i;

export interface IAskPerson {
  /** Login or user name in the system where the work lives. Keys the configured map. */
  login: string;
  /** Emails known to belong to `login`. Used for the lookup and never stored. */
  emails(): Promise<readonly string[]>;
}

export interface IPersonSettings {
  /** Login to Slack member ID. Checked before the email lookup. */
  slackUserIds: Readonly<Record<string, string>>;
  /** Look the person up in Slack by email when the map has no entry. */
  lookupByEmail: boolean;
}

/** Slack member ID for a person, or undefined when nobody matches. */
export async function findSlackUser(
  slack: ISlackClient,
  settings: IPersonSettings,
  person: IAskPerson,
): Promise<string | undefined> {
  const login = person.login.toLowerCase();
  const mapped = Object.entries(settings.slackUserIds).find(([key]) => key.toLowerCase() === login);
  if (mapped !== undefined) {
    return mapped[1];
  }
  if (!settings.lookupByEmail) {
    return undefined;
  }
  const emails = new Set(await person.emails());
  for (const email of emails) {
    if (NOREPLY_EMAIL.test(email)) {
      continue;
    }
    const id = await lookupEmail(slack, email);
    if (id !== undefined) {
      return id;
    }
  }
  return undefined;
}

async function lookupEmail(slack: ISlackClient, email: string): Promise<string | undefined> {
  try {
    const found = await slack.users.lookupByEmail({ email });
    return found.user?.id;
  } catch (error) {
    if (error instanceof Error && error.message.includes("users_not_found")) {
      return undefined;
    }
    throw error;
  }
}
