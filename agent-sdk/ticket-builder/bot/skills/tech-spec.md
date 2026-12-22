---
description: Use when judging whether a ticket's description is specific enough to build. Covers what passes, what fails, and when the parent counts.
---

# Technical specification

- Look in the issue's description for a section whose purpose is
  technical detail, such as "Technical specification", "Tech spec" or
  "Implementation details". The heading does not need to match exactly.
  If there is none, accept the same section on the parent.
- It passes when it has documentation links that describe the technical
  need, concrete technical content (endpoints, fields, components,
  repos, modules or contracts), or an explicit note that no technical
  documentation is needed.
- It fails when it is missing, empty, a placeholder such as TBD, or only
  restates the acceptance criteria.
- On a pass, read every linked page and use it as the primary technical
  source.
