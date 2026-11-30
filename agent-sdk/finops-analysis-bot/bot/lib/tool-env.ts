/** Eval sessions always read the sample file and never post to Slack. */
export function toolEnv(purpose: string | undefined): NodeJS.ProcessEnv {
  const env = { ...process.env };
  if (purpose === "eval") {
    env.FINOPS_ANALYSIS_BOT_DATA_SOURCE = "sample";
    env.FINOPS_ANALYSIS_BOT_DELIVERY = "file";
  }
  return env;
}
