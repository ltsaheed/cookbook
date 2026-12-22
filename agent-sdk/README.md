# Agent SDK

Templates for agents built with `@grok/agent-sdk`.

## [FinOps analysis bot](finops-analysis-bot)

A daily 20:00 UTC reporter. It reads one day of Cursor agent turn and session runs, renders a deterministic PDF from a computed report object, and posts that PDF to Slack with a fixed highlights message.
