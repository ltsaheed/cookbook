const MAX_COMMENT_CHARS = 4_000;

/** C0 and C1 controls except tab and newline, zero-width characters, and text direction marks. */
const UNSAFE_CHARS =
  /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;

const REDACTIONS: readonly { name: string; pattern: RegExp }[] = [
  {
    name: "private-key",
    pattern:
      /-----BEGIN [A-Z ]{0,40}PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]{0,40}PRIVATE KEY-----|$)/g,
  },
  { name: "database-url", pattern: /\bpostgres(?:ql)?:\/\/\S+/gi },
  { name: "slack-token", pattern: /\bx(?:ox[abeoprs]|app)-[A-Za-z0-9-]{10,}/g },
  { name: "github-token", pattern: /\b(?:gh[pousr]_|github_pat_)[A-Za-z0-9_]{30,}/g },
  { name: "aws-access-key", pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { name: "api-key", pattern: /\b(?:sk|xai|key)[-_][A-Za-z0-9_-]{24,}/g },
  { name: "jwt", pattern: /\beyJ[\w-]{8,}\.eyJ[\w-]{8,}\.[\w-]{8,}/g },
  {
    name: "secret",
    pattern:
      /\b(?:password|passwd|secret|token|api[_-]?key)["']?\s{0,4}[:=]\s{0,4}["']?[^\s"',;]{8,}/gi,
  },
  { name: "email", pattern: /[\w.+-]{1,64}@[\w-]{1,63}(?:\.[\w-]{1,63}){1,5}/g },
];

/** Remove secrets, email addresses and unsafe characters from text a person wrote in Slack. */
export function cleanComment(text: string): string {
  const safe = text.replace(/\r\n?/g, "\n").replace(UNSAFE_CHARS, "");
  const redacted = REDACTIONS.reduce(
    (current, { name, pattern }) => current.replace(pattern, `[REDACTED:${name}]`),
    safe,
  );
  return redacted.trim().slice(0, MAX_COMMENT_CHARS);
}
