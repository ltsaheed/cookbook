import type { ISlackClient, ISlackUser } from "./slack.js";

const NOREPLY_EMAIL = /@users\.noreply\.github\.com$|^noreply@/i;
const EMAIL = /[\w.+-]{1,64}@[\w-]{1,63}(?:\.[\w-]{1,63}){1,5}/g;
const MEMBER_ID = /\b[UW](?=[A-Z0-9]*\d)[A-Z0-9]{7,20}\b/g;
/** What may come before a name on its line, such as "Hi, my Slack handle is" or "I'm". */
const NAME_LEAD_IN = new RegExp(
  "^(?:(?:hi|hey|hello)[,!.\\s]+)?(?:" +
    "(?:my\\s+)?(?:slack\\s+)?(?:full\\s+)?(?:name|handle|username|contact|slack)" +
    "(?:\\s+is\\s*:?\\s+|\\s*:)" +
    "|(?:i\\s+am|i['\u2019]m|it['\u2019]s|this\\s+is)\\s+)",
  "i",
);
const NAME_TAIL = /(?:\s+(?:on|in)\s+slack)?[\s.,!]*$/i;
const MAX_REPLY_CHARS = 1_000;
const MEMBERS_PER_PAGE = 1_000;
const MAX_MEMBER_PAGES = 20;

export interface IAskPerson {
  /** Login or user name in the system where the work lives. Keys the configured map. */
  login: string;
  /** Emails known to belong to `login`. Used for the lookup and never stored. */
  emails(): Promise<readonly string[]>;
}

export interface IPersonSettings {
  /** Login to Slack member ID. Checked before anything else. */
  slackUserIds: Readonly<Record<string, string>>;
  /** Look the person up in Slack by email when the map has no entry. */
  lookupByEmail: boolean;
  /** When nobody matches, comment on the work to ask the person for their Slack contact. */
  requestContact: boolean;
}

/** Slack member ID for a person, or undefined when nobody matches. */
export async function findSlackUser(
  slack: ISlackClient,
  settings: IPersonSettings,
  person: IAskPerson,
  /** Member ID this person gave in an earlier contact reply. */
  remembered: string | undefined,
): Promise<string | undefined> {
  const login = person.login.toLowerCase();
  const mapped = Object.entries(settings.slackUserIds).find(([key]) => key.toLowerCase() === login);
  const known = mapped?.[1] ?? remembered;
  if (known !== undefined || !settings.lookupByEmail) {
    return known;
  }

  for (const email of new Set(await person.emails())) {
    const id = NOREPLY_EMAIL.test(email) ? undefined : await lookupEmail(slack, email);
    if (id !== undefined) {
      return id;
    }
  }
  return undefined;
}

export function contactRequest(login: string): string {
  return [
    `@${login} I would like your feedback on this work, but I could not find you on Slack.`,
    "",
    "Please reply here with your name as it appears in Slack, on a line of its own. " +
      "Your Slack handle, member ID or email also works. " +
      "I will send you one short message there.",
  ].join("\n");
}

/**
 * Slack member ID for the contact given in a reply, or undefined unless exactly one person matches.
 *
 * The reply is untrusted. It is only compared with Slack's own user data, and a name must be the
 * whole line, so that a sentence that mentions a colleague does not match them.
 */
export async function findSlackUserInReply(
  slack: ISlackClient,
  reply: string,
): Promise<string | undefined> {
  const text = reply.slice(0, MAX_REPLY_CHARS);
  const ids = new Set(text.match(MEMBER_ID) ?? []);
  const emails = new Set(text.match(EMAIL) ?? []);

  const [id] = ids;
  if (id !== undefined) {
    return ids.size === 1 ? lookupMember(slack, id) : undefined;
  }

  const [email] = emails;
  if (email !== undefined) {
    return emails.size === 1 ? lookupEmail(slack, email) : undefined;
  }

  return lookupName(slack, namesInReply(text));
}

export function redactEmails(text: string): string {
  return text.replace(EMAIL, "[REDACTED:email]");
}

function namesInReply(text: string): Set<string> {
  const names = text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => !line.startsWith(">"))
    .map((line) => normalizeName(line.replace(NAME_LEAD_IN, "").replace(NAME_TAIL, "")));
  return new Set(names.filter((name) => name !== ""));
}

function normalizeName(name: string): string {
  return name.normalize("NFKC").trim().replace(/^@/, "").replace(/\s+/g, " ").toLowerCase();
}

async function lookupName(
  slack: ISlackClient,
  names: ReadonlySet<string>,
): Promise<string | undefined> {
  if (names.size === 0) {
    return undefined;
  }

  const matches = new Set<string>();
  let cursor: string | undefined;

  for (let page = 0; page < MAX_MEMBER_PAGES; page += 1) {
    const listed = await slack.users.list({ limit: MEMBERS_PER_PAGE, cursor });
    for (const user of listed.members ?? []) {
      const id = activePerson(user);
      const own = [user.name, user.real_name, user.profile?.display_name, user.profile?.real_name];
      if (id !== undefined && own.some((name) => name && names.has(normalizeName(name)))) {
        matches.add(id);
      }
    }

    cursor = listed.response_metadata?.next_cursor;
    if (!cursor) {
      const [match] = matches;
      return matches.size === 1 ? match : undefined;
    }
  }

  // Part of the workspace was not read, so a match might not be the only one.
  return undefined;
}

async function lookupMember(slack: ISlackClient, id: string): Promise<string | undefined> {
  return unlessNotFound(async () => activePerson((await slack.users.info({ user: id })).user));
}

async function lookupEmail(slack: ISlackClient, email: string): Promise<string | undefined> {
  return unlessNotFound(async () => {
    const found = await slack.users.lookupByEmail({ email });
    return activePerson(found.user);
  });
}

function activePerson(user: ISlackUser | undefined): string | undefined {
  const isPerson = user?.is_bot !== true && user?.deleted !== true && user?.id !== "USLACKBOT";
  return isPerson ? user?.id : undefined;
}

async function unlessNotFound(
  lookup: () => Promise<string | undefined>,
): Promise<string | undefined> {
  try {
    return await lookup();
  } catch (error) {
    if (error instanceof Error && /users?_not_found/.test(error.message)) {
      return undefined;
    }
    throw error;
  }
}
