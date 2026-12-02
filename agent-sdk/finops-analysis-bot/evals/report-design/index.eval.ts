import { defineEval, equals } from "@grok/agent-sdk/evals";

import { designCases } from "./cases.js";
import { runCase, type AreaResult } from "./checks.js";

const MAX_FINDINGS = 5;

/** `equals` prints the checked value on pass and on failure, so each gate names its area. */
function verdict(area: AreaResult): string {
  if (area.findings.length === 0) {
    return `${area.area}: ok`;
  }
  const more = area.findings.length > MAX_FINDINGS ? `; and ${area.findings.length - MAX_FINDINGS} more` : "";
  return `${area.area}: ${area.findings.slice(0, MAX_FINDINGS).join("; ")}${more}`;
}

/**
 * The PDF is rendered in code, so these cases send no model turn and need no
 * credential. Each one feeds a fixed day of rows through parse, compute, and
 * render, then gates one check per report section plus the checks that span
 * the report.
 */
export default defineEval({
  description:
    "Tables, charts, and tiles are right for each metric across correct, missing, distorted, and malformed data.",
  cases: designCases.map((designCase) => ({
    id: designCase.id,
    description: designCase.description,
    tags: ["design", designCase.group],
    async test(t) {
      const result = await runCase(designCase);
      for (const area of result.areas) {
        t.check(verdict(area), equals(`${area.area}: ok`));
      }
      for (const [name, value] of Object.entries(result.metrics)) {
        t.metric(name, value);
      }
    },
  })),
});
