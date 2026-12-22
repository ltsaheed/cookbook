import assert from "node:assert/strict";
import test from "node:test";

import agent from "../bot/agent.js";
import { REPORT_CRON_UTC } from "../bot/lib/config.js";
import schedule from "../bot/schedules/daily-finops.js";

const HTTPS_HOSTS = ["slack.com", "files.slack.com"];

test("hosted egress lists the Slack hosts, and anything else as host:port", () => {
  const hosts = agent.hosting?.egressDomains ?? [];
  for (const host of HTTPS_HOSTS) {
    assert.ok(hosts.includes(host), `${host} is missing from hosting.egressDomains`);
  }
  for (const host of hosts.filter((entry) => !HTTPS_HOSTS.includes(entry))) {
    assert.match(
      host,
      /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?:[1-9]\d{0,4}$/,
      `${host} must be an exact host:port. Cursor hosting does not open Postgres for a bare or wildcard host.`,
    );
  }
});

test("the schedule uses the cron constant from bot/lib/config.ts", () => {
  assert.equal(schedule.cron, REPORT_CRON_UTC);
  assert.equal(REPORT_CRON_UTC.split(" ").length, 5);
});
