export const THEME = {
  /** Starts the title of each Slack file. The section title and report date follow it. */
  title: "Grok Build FinOps",
  /** Starts the name of each Slack file. The report date and section follow it. */
  fileStem: "grok-build-finops",
  chart: { width: 1200, margin: 48, scale: 1.5 },
  /** Every ink and fill colour has a contrast ratio of at least 4.5 on the background. */
  color: {
    background: "#FFFFFF",
    ink: "#111827",
    muted: "#4B5563",
    rule: "#D1D5DB",
    track: "#EEF1F5",
    accent: "#0B5CAD",
    danger: "#B42318",
    neutral: "#6B7280",
  },
} as const;

/** One threaded reply each, in this order. */
export const SECTIONS = [
  { id: "spend_by_team", title: "Spend by team" },
  { id: "spend_by_model", title: "Spend by model" },
  { id: "spend_by_work_type", title: "Spend by work type" },
  { id: "failures_and_tickets", title: "Failures and top tickets" },
  { id: "daily_trend", title: "Daily trend" },
  { id: "tool_calls", title: "Tool call breakdown" },
] as const;

export type SectionId = (typeof SECTIONS)[number]["id"];

/**
 * The name the report prints for a business id. The id itself is what the
 * rows are filtered by and what files and stored keys are named after, so
 * it does not change. An id with no entry here prints as it is.
 */
const BUSINESS_LABELS: Readonly<Record<string, string>> = {
  cursor: "Grok Build",
};

export function businessLabel(businessId: string): string {
  return Object.hasOwn(BUSINESS_LABELS, businessId)
    ? (BUSINESS_LABELS[businessId] ?? businessId)
    : businessId;
}
