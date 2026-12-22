import { slackChannel } from "@grok/agent-sdk/channels/slack";

export default slackChannel({
  evalCommands: false,
});
