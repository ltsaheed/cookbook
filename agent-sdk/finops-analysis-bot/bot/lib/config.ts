export type DataSource = "sample" | "supabase";
export type Delivery = "file" | "slack";

export type FinopsConfig = {
  businessId: string;
  source: DataSource;
  databaseUrl?: string;
  delivery: Delivery;
  slackBotToken?: string;
  slackChannel?: string;
  cron: string;
  timezone: "UTC";
};

export const ENV_PREFIX = "FINOPS_ANALYSIS_BOT_";
const DEFAULT_CRON = "0 20 * * *";
const DEFAULT_BUSINESS_ID = "cursor";
const CHANNEL_ID = /^[CGD][A-Z0-9]+$/;

function required(name: string): string {
  return `${ENV_PREFIX}${name}`;
}

function readSource(raw: string | undefined, databaseUrl: string | undefined): DataSource {
  if (raw === undefined || raw === "") {
    return databaseUrl ? "supabase" : "sample";
  }
  if (raw === "sample" || raw === "supabase") {
    return raw;
  }
  throw new Error(`${required("DATA_SOURCE")} must be sample or supabase.`);
}

function readDelivery(
  raw: string | undefined,
  token: string | undefined,
  channel: string | undefined,
): Delivery {
  if (raw === undefined || raw === "") {
    return token && channel ? "slack" : "file";
  }
  if (raw === "file" || raw === "slack") {
    return raw;
  }
  throw new Error(`${required("DELIVERY")} must be file or slack.`);
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): FinopsConfig {
  const timezone = env[required("TIMEZONE")] ?? "UTC";
  if (timezone !== "UTC" && timezone !== "GMT" && timezone !== "Etc/UTC") {
    throw new Error(`${required("TIMEZONE")} must be UTC. Agent SDK cron runs in UTC.`);
  }
  const cron = (env[required("CRON")] ?? DEFAULT_CRON).trim();
  if (cron.split(/\s+/).length !== 5) {
    throw new Error(`${required("CRON")} must be a 5-field UTC cron expression.`);
  }
  const databaseUrl = env[required("SUPABASE_DB_URL")] || undefined;
  const source = readSource(env[required("DATA_SOURCE")], databaseUrl);
  const slackBotToken = env[required("SLACK_BOT_TOKEN")] || undefined;
  const slackChannel = env[required("SLACK_CHANNEL")] || undefined;
  const delivery = readDelivery(env[required("DELIVERY")], slackBotToken, slackChannel);
  if (source === "supabase" && !databaseUrl) {
    throw new Error(`${required("SUPABASE_DB_URL")} is required when DATA_SOURCE is supabase.`);
  }
  if (delivery === "slack") {
    if (!slackBotToken || !slackChannel) {
      throw new Error(
        `${required("SLACK_BOT_TOKEN")} and ${required("SLACK_CHANNEL")} are required when DELIVERY is slack.`,
      );
    }
    if (!CHANNEL_ID.test(slackChannel)) {
      throw new Error(`${required("SLACK_CHANNEL")} must be a Slack channel ID such as C0123ABCDEF.`);
    }
  }
  return {
    businessId: env[required("BUSINESS_ID")] || DEFAULT_BUSINESS_ID,
    source,
    databaseUrl,
    delivery,
    slackBotToken,
    slackChannel,
    cron,
    timezone: "UTC",
  };
}
