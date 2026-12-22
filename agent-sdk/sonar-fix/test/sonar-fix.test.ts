import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  defaultBranchIsWatched,
  sizeLimit,
  watchedBranches,
} from "../bot/lib/config.js";
import { watches } from "../bot/lib/repos.js";
import type { TelemetryAttributes } from "@grok/agent-sdk/telemetry";
import {
  approvesWrite,
  fixDecision,
  fixPrompt,
  namesTag,
  recordRunTelemetry,
} from "../bot/lib/run.js";

function completedPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const workflowRunOverrides =
    typeof overrides.workflow_run === "object" && overrides.workflow_run !== null
      ? (overrides.workflow_run as Record<string, unknown>)
      : {};
  const repoOverrides =
    typeof overrides.repository === "object" && overrides.repository !== null
      ? (overrides.repository as Record<string, unknown>)
      : {};
  return {
    action: overrides.action ?? "completed",
    repository: {
      full_name: "owner/repo",
      default_branch: "main",
      ...repoOverrides,
    },
    workflow_run: {
      id: 1001,
      run_number: 42,
      name: "CI",
      workflow_id: 12,
      event: "push",
      conclusion: "success",
      head_sha: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      head_branch: "main",
      html_url: "https://github.com/owner/repo/actions/runs/1001",
      head_repository: { full_name: "owner/repo" },
      ...workflowRunOverrides,
    },
  };
}

describe("config and repos", () => {
  it("resolves default watched branches and size limit", () => {
    assert.deepEqual(watchedBranches(), []);
    assert.equal(defaultBranchIsWatched("main", []), true);
    assert.equal(defaultBranchIsWatched("main", ["main"]), true);
    assert.equal(defaultBranchIsWatched("main", ["develop"]), false);
    assert.equal(defaultBranchIsWatched(undefined, ["main"]), false);
    assert.deepEqual(sizeLimit(), { files: 15, lines: 400 });
  });

  it("matches watched repositories case-insensitively", () => {
    assert.equal(watches("owner/repo"), true);
    assert.equal(watches("OWNER/REPO"), true);
    assert.equal(watches("other/repo"), false);
  });
});

describe("fixDecision and fixPrompt", () => {
  it("accepts a completed push workflow run on a watched repository", () => {
    const decision = fixDecision(completedPayload(), watches);
    assert.ok(decision);
    assert.equal(decision.repo, "owner/repo");
    assert.equal(decision.buildId, 1001);
    assert.equal(decision.buildNumber, 42);
    assert.equal(decision.shortSha, "aaaaaaaa");
    assert.equal(decision.pipeline, "CI (12)");

    const prompt = fixPrompt(decision);
    assert.match(prompt, /BUILD_ID: 1001/);
    assert.match(prompt, /SEVERITY_FLOOR: major/);
    assert.match(prompt, /WATCHED_BRANCHES: all/);
    assert.match(prompt, /REPO: owner\/repo/);
  });

  it("ignores pull_request events, cancelled runs, automation branches, and tag refs", () => {
    assert.equal(
      fixDecision(completedPayload({ workflow_run: { event: "pull_request" } }), watches),
      undefined,
    );
    assert.equal(
      fixDecision(completedPayload({ workflow_run: { conclusion: "cancelled" } }), watches),
      undefined,
    );
    assert.equal(
      fixDecision(
        completedPayload({ workflow_run: { head_branch: "cursor-sonar/gha-build-1-abc" } }),
        watches,
      ),
      undefined,
    );
    assert.equal(
      fixDecision(completedPayload({ workflow_run: { head_branch: "refs/tags/v1.0.0" } }), watches),
      undefined,
    );
  });
});

describe("approvesWrite and namesTag", () => {
  it("approves writes when headRepo matches and commit is identical or behind defaultBranch", async () => {
    const ok = await approvesWrite(
      {
        request: async <T = unknown>() => ({
          ok: true,
          status: 200,
          headers: new Headers(),
          body: { status: "behind" } as T,
        }),
      },
      {
        repo: "owner/repo",
        headRepo: "owner/repo",
        defaultBranch: "main",
        sha: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      },
    );
    assert.equal(ok, true);

    const fork = await approvesWrite(
      {
        request: async () => {
          throw new Error("should not call API for fork");
        },
      },
      {
        repo: "owner/repo",
        headRepo: "fork/repo",
        defaultBranch: "main",
        sha: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      },
    );
    assert.equal(fork, false);
  });

  it("identifies bare tag builds when tag ref exists and head ref returns 404", async () => {
    const isTag = await namesTag(
      {
        request: async <T = unknown>({ path }: { path: string }) => {
          if (path.includes("/git/ref/tags/")) {
            return { ok: true, status: 200, headers: new Headers(), body: {} as T };
          }
          const err = Object.assign(new Error("Not Found"), {
            name: "GitHubApiError",
            status: 404,
          });
          throw err;
        },
      },
      { repo: "owner/repo", branch: "v1.0.0" },
    );
    assert.equal(isTag, true);
  });
});

describe("telemetry", () => {
  it("records trace, metric, and log attributes for a workflow run", () => {
    const traceAttrs: TelemetryAttributes[] = [];
    const metricAttrs: TelemetryAttributes[] = [];
    const logAttrs: TelemetryAttributes[] = [];

    recordRunTelemetry(
      {
        setTraceAttributes: (attrs) => traceAttrs.push(attrs),
        setMetricAttributes: (attrs) => metricAttrs.push(attrs),
        setLogAttributes: (attrs) => logAttrs.push(attrs),
      },
      {
        repo: "owner/repo",
        branch: "feature/x",
        defaultBranch: "main",
        buildId: 1001,
        conclusion: "success",
      },
    );

    assert.deepEqual(traceAttrs, [
      {
        "sonar.repo": "owner/repo",
        "sonar.branch": "main",
        "sonar.build_id": "1001",
        "sonar.conclusion": "success",
      },
    ]);
    assert.deepEqual(metricAttrs, [{ "sonar.conclusion": "success" }]);
    assert.deepEqual(logAttrs, [
      {
        "sonar.repo": "owner/repo",
        "sonar.branch": "main",
        "sonar.build_id": "1001",
        "sonar.conclusion": "success",
      },
    ]);
  });
});
