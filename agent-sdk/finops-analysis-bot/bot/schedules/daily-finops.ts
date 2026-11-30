import { defineSchedule } from "@grok/agent-sdk/schedules";

import { loadConfig } from "../lib/config.js";
import { previousUtcReportDate } from "../lib/dates.js";

const config = loadConfig();
const steps = ["load_turn_runs", "load_session_runs", "build_daily_report", "post_daily_report"] as const;

/**
 * 20:00 UTC by default. This handler calls the tools itself.
 * It does not start a model turn, so the PDF and Slack text stay fixed.
 */
export default defineSchedule({
  cron: config.cron,
  async run({ callTool }) {
    const reportDate = previousUtcReportDate(new Date());
    for (const name of steps) {
      const outcome = await callTool(name, { reportDate });
      if (outcome.isError) {
        throw new Error(`${name} failed: ${JSON.stringify(outcome.result)}`);
      }
    }
  },
});
