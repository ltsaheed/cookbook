import { defineSchedule } from "@grok/agent-sdk/schedules";

import { REPORT_CRON_UTC } from "../lib/config.js";
import { previousUtcReportDate } from "../lib/dates.js";

const steps = ["load_turn_runs", "load_session_runs", "build_daily_report", "post_daily_report"] as const;

/**
 * Nothing here reads the environment at module load, because Cursor hosting
 * loads this file before secrets arrive. The tools read their config when called.
 * This handler calls the tools itself. It does not start a model turn, so the
 * charts and Slack text stay fixed.
 */
export default defineSchedule({
  cron: REPORT_CRON_UTC,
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
