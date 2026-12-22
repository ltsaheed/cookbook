import type { ISlackClient } from "./slack.js";

const EMAIL = /[\w.+-]{1,64}@[\w-]{1,63}(?:\.[\w-]{1,63}){1,5}/g;

export interface IAskCandidate {
  /** ID in the system that named this person, such as a Jira account ID. */
  id: string;
  /** Used for the lookup and never stored. */
  email: string | undefined;
}

export interface IPersonSettings {
  /** Requester ID, Jira account ID or email to Slack member ID. Checked first. */
  slackUserIds: Readonly<Record<string, string>>;
  /** Look a person up in Slack by email when the map has no entry. */
  lookupByEmail: boolean;
}

/** Slack member ID of the first candidate who is on Slack, or undefined when nobody is. */
export async function findSlackUser(
  slack: ISlackClient,
  settings: IPersonSettings,
  candidates: readonly IAskCandidate[],
): Promise<string | undefined> {
  const mapped = new Map(
    Object.entries(settings.slackUserIds).map(([name, id]) => [name.toLowerCase(), id]),
  );

  for (const { id, email } of candidates) {
    const known = mapped.get(id.toLowerCase()) ?? mapped.get(email?.toLowerCase() ?? "");
    if (known !== undefined) {
      return known;
    }
    if (settings.lookupByEmail && email !== undefined) {
      const found = await lookupEmail(slack, email);
      if (found !== undefined) {
        return found;
      }
    }
  }
  return undefined;
}

export function redactEmails(text: string): string {
  return text.replace(EMAIL, "[REDACTED:email]");
}

async function lookupEmail(slack: ISlackClient, email: string): Promise<string | undefined> {
  try {
    const { user } = await slack.users.lookupByEmail({ email });
    return user?.is_bot === true || user?.deleted === true ? undefined : user?.id;
  } catch (error) {
    if (error instanceof Error && error.message.includes("users_not_found")) {
      return undefined;
    }
    throw error;
  }
}
