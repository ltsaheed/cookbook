import { defineSchedule } from "@grok/agent-sdk/schedules";
import { openFeedback } from "../lib/feedback-setup.js";

// Runs in host code only. It starts no model turn.
export default defineSchedule({
  cron: "0 6 * * *",
  run: (args) => openFeedback(args).checkJira(),
});
