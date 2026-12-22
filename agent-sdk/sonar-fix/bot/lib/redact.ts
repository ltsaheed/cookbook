interface ISecretPattern {
  name: string;
  pattern: RegExp;
  /** Text kept from the match, before the marker. */
  keep?: "$1";
}

const SECRETS: readonly ISecretPattern[] = [
  {
    name: "private-key",
    pattern:
      /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY-----[\s\S]{0,16384}?(?:-----END [A-Z0-9 ]{0,40}PRIVATE KEY-----|$)/g,
  },
  {
    name: "github-token",
    pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})\b/g,
  },
  { name: "sonar-token", pattern: /\bsq[apu]_[A-Za-z0-9]{30,}\b/g },
  { name: "aws-access-key", pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { name: "slack-token", pattern: /\bxox[abeoprs]-[A-Za-z0-9-]{10,}/g },
  {
    name: "slack-webhook",
    pattern: /https:\/\/hooks\.slack\.com\/(?:services|workflows|triggers)\/[A-Za-z0-9/_-]+/g,
  },
  { name: "api-key", pattern: /\b(?:sk|xai|key)-(?:ant-|proj-|live-)?[A-Za-z0-9_-]{24,}/g },
  {
    name: "jwt",
    pattern: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
  },
  {
    name: "url-credentials",
    pattern: /\b([a-z][a-z0-9+.-]{1,20}:\/\/)[^\s/:@]{1,80}:[^\s/@]{1,200}(?=@)/gi,
    keep: "$1",
  },
  {
    name: "authorization-header",
    pattern:
      /\b(authorization\s{0,4}[:=]\s{0,4}["']?(?:bearer|basic|token)\s+)[A-Za-z0-9._~+/=-]{8,}/gi,
    keep: "$1",
  },
  {
    name: "assigned-secret",
    pattern:
      /\b([A-Za-z0-9_.-]{0,40}(?:password|passwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|credential)[A-Za-z0-9_.-]{0,40}["']?\s{0,4}[:=]\s{0,4}["']?)[^\s"',;{}]{8,}/gi,
    keep: "$1",
  },
];

const ANSI_ESCAPES =
  /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-Z\\-_]/g;
const CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g;
const INVISIBLE_CHARS =
  /[\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufe00-\ufe0f\ufeff]|[\u{e0000}-\u{e007f}]|[\u{e0100}-\u{e01ef}]/gu;

/** Remove secrets and unsafe characters from text a person wrote. */
export function cleanUntrusted(text: string): string {
  // Characters go first, so that a token split by an invisible one is still found.
  let cleaned = text
    .replace(ANSI_ESCAPES, "")
    .replace(/\r\n?/g, "\n")
    .replace(CONTROL_CHARS, "")
    .replace(INVISIBLE_CHARS, "");

  for (const { name, pattern, keep } of SECRETS) {
    cleaned = cleaned.replace(pattern, `${keep ?? ""}[REDACTED:${name}]`);
  }
  return cleaned;
}
