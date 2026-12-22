---
description: Use when the parent already has children. Covers how to refine an existing breakdown without duplicating or overwriting human work.
---

# Re-runs

A parent that already has children is a rework, not a no-op.

- Load the existing children and the parent's comments. Diff the parent
  and human comments since the last breakdown.
- Propose updates to existing children whose summary, description,
  estimate, priority or labels are stale. Propose only clear net-new
  slices. Split oversized children into new siblings and keep the
  original key as one remaining slice.
- Never duplicate a child that already covers the same slice. Never
  overwrite a deliberate human edit. Raise conflicts under Needs
  decision.
- Anything that would merge, fold or delete tickets goes under Needs
  decision only.
