import type { IFeedbackSettings } from "./settings.js";
import type { ISlackClient } from "./slack.js";

/** Someone who may have asked for the design. `email` is used for the lookup and never stored. */
export type Requester =
  | { system: "slack"; id: string }
  | { system: "linear"; id: string; email(): Promise<string | undefined> };

/** Slack member ID of the first requester that has one. */
export async function findSlackUser(
  slack: ISlackClient,
  settings: Pick<IFeedbackSettings, "slackUserIds" | "lookupByEmail">,
  people: readonly Requester[],
): Promise<string | undefined> {
  for (const person of people) {
    if (person.system === "slack") {
      return person.id;
    }

    const mapped = settings.slackUserIds[person.id];
    if (mapped !== undefined) {
      return mapped;
    }

    const email = settings.lookupByEmail ? await person.email() : undefined;
    const found = email === undefined ? undefined : await lookupEmail(slack, email);
    if (found !== undefined) {
      return found;
    }
  }
  return undefined;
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
