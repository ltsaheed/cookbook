import { randomBytes } from "node:crypto";

const CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g;
const INVISIBLE_CHARS =
  /[\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]|[\u{e0000}-\u{e007f}]/gu;

export function cleanText(text: string, maxChars: number): string {
  const cleaned = text
    .replace(/\r\n?/g, "\n")
    .replace(CONTROL_CHARS, "")
    .replace(INVISIBLE_CHARS, "");
  return cleaned.length <= maxChars ? cleaned : `${cleaned.slice(0, maxChars)}\n[cut]`;
}

/** The random tag stops the text from closing its own fence. */
export function fenceUntrusted(source: string, text: string): string {
  const tag = randomBytes(6).toString("hex");
  return `<<<UNTRUSTED ${source} ${tag}>>>\n${text}\n<<<END UNTRUSTED ${tag}>>>`;
}

/** Model text that ends up in a Linear comment. Images, HTML and mentions could reach people. */
export function cleanComment(text: string, maxChars: number): string {
  return cleanText(text, maxChars)
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/</g, "&lt;")
    .replace(/(?<![A-Za-z0-9._-])@(?=[A-Za-z0-9])/g, "@\u2060")
    .trim();
}
