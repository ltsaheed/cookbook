/** Local trials only. It is not a declared hosting secret, so a deployed agent never sees it. */
export function isSampleMode(): boolean {
  return process.env.DESIGN_AGENT_SAMPLE_MODE === "1";
}
