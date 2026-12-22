/**
 * Makes a value from a row safe inside a Slack message. Unescaped, a team
 * named `<!channel>` would notify the whole channel.
 */
export function slackText(value: string): string {
  return value
    .replace(/\s+/g, " ")
    .trim()
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}
