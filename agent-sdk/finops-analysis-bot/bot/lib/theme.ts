export const theme = {
  title: "Grok Build FinOps Daily Report",
  coverEyebrow: "DAILY REPORT",
  coverTitle: "Grok Build FinOps",
  /** Document title in the PDF properties and title of the Slack file. The report date follows it. */
  documentTitle: "Grok Build FinOps daily",
  /** Stem of the Slack file name. The report date and ".pdf" follow it. */
  fileStem: "grok-build-finops",
  page: { width: 595, height: 842, margin: 48, contentTop: 66, bottomLimit: 780 },
  header: { logoWidth: 78, logoTop: 28, ruleY: 50 },
  footer: { ruleY: 796, textY: 806 },
  cover: { bandHeight: 268 },
  font: { regular: "Helvetica", bold: "Helvetica-Bold" },
  color: {
    ink: "#111827",
    muted: "#5B6472",
    rule: "#E5E7EB",
    band: "#F3F4F6",
    accent: "#005288",
    danger: "#B42318",
    white: "#FFFFFF",
    coverBand: "#0B0F14",
    coverMuted: "#A7A9AC",
    logoSwoosh: "#A7A9AC",
  },
} as const;

export const sections = [
  {
    id: "model_spend",
    title: "Breakdown of model spend",
    definition:
      "Average cost per turn, highest spending turn, average cost per session, and highest spending session. Ties break by id.",
  },
  {
    id: "cost_per_category",
    title: "Cost per category",
    definition: "Turn cost summed by category. Session cost is not included.",
  },
  {
    id: "cost_per_feature",
    title: "Cost per feature",
    definition: "Turn cost for category feature, summed by feature key.",
  },
  {
    id: "cost_per_bugfix",
    title: "Cost per bugfix",
    definition: "Turn cost for category bugfix, summed by bugfix key.",
  },
  {
    id: "breakdown_by_team",
    title: "Breakdown by team",
    definition: "Turn cost summed by team. Session cost is not included.",
  },
  {
    id: "expenditure_on_failures",
    title: "Expenditure on failures",
    definition:
      "Turn cost where outcome is failure. Session failure cost is shown beside it and is not added.",
  },
  {
    id: "tool_calls",
    title: "Tool calls spending breakdown",
    definition: "Recorded tool-call cost summed by tool name. This is not added to turn spend.",
  },
  {
    id: "ticket_in_progress_to_failure",
    title: "Ticket in-progress to failure cost",
    definition:
      "Turn cost for tickets that have both an in-progress turn and a failure turn on this day.",
  },
] as const;

export type SectionId = (typeof sections)[number]["id"];

/**
 * The name the report prints for a business id. The id itself is what the
 * rows are filtered by and what files and stored keys are named after, so
 * it does not change. An id with no entry here prints as it is.
 */
const businessLabels: Readonly<Record<string, string>> = {
  cursor: "Grok Build",
};

export function businessLabel(businessId: string): string {
  return Object.hasOwn(businessLabels, businessId) ? (businessLabels[businessId] ?? businessId) : businessId;
}
