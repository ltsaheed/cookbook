# Agent SDK Examples

Examples built with the [Agent SDK](https://cursor.com/docs/agent-sdk): standalone agents as code combining deterministic TypeScript gates, channels, tools, skills, and evals.

## Examples

### [CI remediation agent](ci-remediation)

Watches GitHub Actions `workflow_run` events on pull requests, triages failures, delegates fix writing and local test verification to an isolated Cursor Cloud Agent VM, and runs deterministic path, content, size, door, stacking, and merge gates in host code before opening fix pull requests against the failing PR branch.

```bash
cd ci-remediation
pnpm install
pnpm check
```

## Learn more

See the [Agent SDK documentation](https://cursor.com/docs/agent-sdk) for project layout, channels, extensions, evals, and deployment.
