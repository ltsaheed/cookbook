---
description: Use when splitting a parent ticket into children. Covers slice shape, child count, and how to write each child.
---

# Slicing

## Slice the work

- Break the work feature by feature, not layer by layer. Each child
  should be one independently testable outcome.
- Do not create siblings that are only "all backend", "all frontend" or
  "all schema" when none of them is testable alone.
- Aim for 5 to 12 children per parent. Go below 5 only when the parent
  is genuinely smaller. Do not pad.
- Never exceed 12. If the scope needs more, propose the 12 most
  important slices and list the rest under Needs decision with a
  suggestion to split the parent.
- Under the top parent type in the `hierarchy` skill, children are
  product or capability slices. Leave one-endpoint granularity to a
  later run on each child.
- Call out any dependency that leaves the feature unusable until a
  later sibling lands.

## Write each child

- Summary: the outcome or capability, endpoint- or screen-clear.
- Description: objective, how completion is demonstrated, requirements,
  out of scope, dependencies, test notes and open questions.
- Do not copy the parent's acceptance criteria into children. Write
  which parent criteria the child covers.
- Clearly separate confirmed facts from the parent, its comments or the
  code from assumptions. Use TBD for anything unknown.
- Keep every child's description in the same section order so they are
  easy to review side by side.
- When a child needs a new or changed screen and the ticket links no
  design for it, suggest the label `ui-design-required`. Do not suggest
  it for backend work or small copy changes.
- Set priority from the parent's urgency, following the priority rule
  in the `hierarchy` skill. Never change the parent's priority.
- Propose dependency links only when the parent text or an obvious
  delivery order requires them.
