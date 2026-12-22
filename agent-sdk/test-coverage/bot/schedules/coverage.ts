import { defineSchedule } from "@grok/agent-sdk/schedules";
import queue from "../channels/queue.js";
import { collectCoverage } from "../lib/collect.js";

export default defineSchedule({
  cron: "0 10 * * 1-5",
  async run(schedule) {
    const run = await collectCoverage(schedule.host);
    schedule.waitUntil(
      schedule.receive(queue, {
        message: run.prompt,
        auth: schedule.appAuth,
        target: run,
      }),
    );
  },
});
