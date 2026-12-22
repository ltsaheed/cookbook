---
description: Read first on every parent. Says which Jira parent types this agent breaks down and which child type each one gets.
---

# Jira hierarchy

Supported modes: Epic → Story, Story → Sub-task, Task → Sub-task. The
parent's type decides the child type. Any other type is unsupported.

- Parent: Jira's native Parent field (`parent`) holds the parent's key.
  An issue link such as "is child of" is not a substitute and must
  never be used to express the hierarchy.
- Estimate field: Story Points.
- Priority: use only the priority names configured in the project,
  exactly as written. If urgency is unclear, use the project default.
