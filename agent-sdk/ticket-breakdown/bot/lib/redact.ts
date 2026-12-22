interface ISecretPattern {
  name: string;
  pattern: RegExp;
}

const SECRET_PATTERNS: readonly ISecretPattern[] = [
  {
    name: "private-key",
    pattern:
      /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY-----[\s\S]{0,16384}?(?:-----END [A-Z0-9 ]{0,40}PRIVATE KEY-----|$)/g,
  },
  {
    name: "github-token",
    pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})\b/g,
  },
  { name: "aws-access-key", pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { name: "slack-token", pattern: /\bx(?:ox[abeoprs]|app)-[A-Za-z0-9-]{10,}/g },
  { name: "atlassian-token", pattern: /\bATATT[A-Za-z0-9_=-]{20,}/g },
  { name: "api-key", pattern: /\b(?:sk|xai|key)-(?:ant-|proj-|live-)?[A-Za-z0-9_-]{24,}/g },
  {
    name: "jwt",
    pattern: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
  },
  {
    name: "assigned-secret",
    pattern:
      /\b(?:password|passwd|secret|token|api[_-]?key|access[_-]?key)["']?\s{0,4}[:=]\s{0,4}["']?[^\s"',;{}]{8,}/gi,
  },
];

const CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g;
const INVISIBLE_CHARS =
  /[\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufe00-\ufe0f\ufeff]|[\u{e0000}-\u{e007f}]|[\u{e0100}-\u{e01ef}]/gu;

/** Remove control and invisible characters, then secrets, from text a person wrote. */
export function cleanUntrusted(text: string): string {
  let clean = text
    .replace(/\r\n?/g, "\n")
    .replace(CONTROL_CHARS, "")
    .replace(INVISIBLE_CHARS, "");
  for (const { name, pattern } of SECRET_PATTERNS) {
    clean = clean.replace(pattern, `[REDACTED:${name}]`);
  }
  return clean;
}
