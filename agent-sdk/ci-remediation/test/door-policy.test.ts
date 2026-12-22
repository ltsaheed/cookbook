import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_LIMITS } from "../bot/lib/config.js";
import { isSecretPath } from "../bot/lib/door-paths.js";
import {
  classifyChange,
  denyReason,
  type PathPolicy,
  type ProposedFile,
} from "../bot/lib/door-policy.js";
import { diffLines } from "../bot/lib/line-diff.js";
import { fixBranchName, parseFixBranch, planStack } from "../bot/lib/split-stack.js";

const BASE_POLICY: PathPolicy = {
  denyPaths: [],
  oneWayPaths: ["billing/**"],
  riskyContent: "reject",
};

function file(overrides: Partial<ProposedFile> & { path: string }): ProposedFile {
  const diff = overrides.diff ?? { added: ["  return Math.ceil(total / pageSize);"], removed: ["  return Math.floor(total / pageSize);"] };
  return {
    status: "modified",
    diff,
    additions: diff.added.length,
    deletions: diff.removed.length,
    flaggedOneWay: false,
    ...overrides,
  };
}

test("diffLines computes exact LCS additions and removals including duplicates", () => {
  const diff = diffLines("a\nb\na\nc", "a\nx\na\nc\ny");
  assert.deepEqual(diff.removed, ["b"]);
  assert.deepEqual(diff.added, ["x", "y"]);

  assert.deepEqual(diffLines("a\nb", "a\nb"), { added: [], removed: [] });
});

test("denyReason blocks CI, agent configs, secrets, hooks, and package-manager configs", () => {
  assert.ok(denyReason(".github/workflows/ci.yml", BASE_POLICY));
  assert.ok(denyReason(".cursor/rules/foo.mdc", BASE_POLICY));
  assert.ok(denyReason("AGENTS.md", BASE_POLICY));
  assert.ok(denyReason("CODEOWNERS", BASE_POLICY));
  assert.ok(denyReason(".env.production", BASE_POLICY));
  assert.ok(denyReason(".npmrc", BASE_POLICY));
  assert.ok(denyReason(".husky/pre-commit", BASE_POLICY));
  assert.equal(denyReason("src/paging.ts", BASE_POLICY), undefined);
  assert.equal(isSecretPath("certs/server.pem"), true);
  assert.equal(isSecretPath("src/paging.ts"), false);
});

test("classifyChange allows small reversible code fixes as two-way", () => {
  const res = classifyChange([file({ path: "src/paging.ts" })], BASE_POLICY, DEFAULT_LIMITS);
  assert.equal(res.ok, true);
  if (!res.ok) return;
  assert.equal(res.files[0]?.door, "two-way");
});

test("classifyChange rejects test deletions and renames (checking previousPath)", () => {
  const deleted = classifyChange(
    [file({ path: "src/paging.test.ts", status: "removed", diff: { added: [], removed: ["test()"] } })],
    BASE_POLICY,
    DEFAULT_LIMITS,
  );
  assert.equal(deleted.ok, false);
  if (!deleted.ok) {
    assert.equal(deleted.violations[0]?.rule, "test-deletion");
  }

  const renamed = classifyChange(
    [
      file({
        path: "src/paging.backup.ts",
        previousPath: "src/paging.test.ts",
        status: "renamed",
      }),
    ],
    BASE_POLICY,
    DEFAULT_LIMITS,
  );
  assert.equal(renamed.ok, false);
  if (!renamed.ok) {
    assert.equal(renamed.violations[0]?.rule, "test-deletion");
  }
});

test("classifyChange escalates one-way paths, suppression markers, assertion removals, and model flags", () => {
  const cases: Array<{ name: string; input: ProposedFile; expectedReason: RegExp }> = [
    { name: "builtin manifest", input: file({ path: "package.json" }), expectedReason: /package\.json/ },
    { name: "builtin openapi", input: file({ path: "openapi.yaml" }), expectedReason: /openapi/ },
    { name: "config oneWayPaths", input: file({ path: "billing/tax.ts" }), expectedReason: /billing/ },
    { name: "flagged by model", input: file({ path: "src/app.ts", flaggedOneWay: true }), expectedReason: /flagged/ },
    {
      name: "suppression marker",
      input: file({
        path: "src/app.ts",
        diff: { added: ["// @ts-ignore", "return x;"], removed: ["return x;"] },
      }),
      expectedReason: /suppresses/,
    },
    {
      name: "test assertion removed",
      input: file({
        path: "src/app.test.ts",
        diff: { added: [], removed: ["expect(total).toBe(3);"] },
      }),
      expectedReason: /assertion/,
    },
  ];

  for (const tc of cases) {
    const res = classifyChange([tc.input], BASE_POLICY, DEFAULT_LIMITS);
    assert.equal(res.ok, true, tc.name);
    if (!res.ok) continue;
    assert.equal(res.files[0]?.door, "one-way", tc.name);
    assert.match(res.files[0]?.reasons.join("; ") ?? "", tc.expectedReason, tc.name);
  }
});

test("classifyChange blocks secrets and risky constructs (or escalates under riskyContent=one-way)", () => {
  const secret = classifyChange(
    [file({ path: "src/a.ts", diff: { added: [`const k = "ghp_${"A".repeat(36)}";`], removed: [] } })],
    BASE_POLICY,
    DEFAULT_LIMITS,
  );
  assert.equal(secret.ok, false);
  if (!secret.ok) {
    assert.equal(secret.violations[0]?.rule, "secret-content");
  }

  const risky = file({
    path: "src/a.ts",
    diff: { added: ['await fetch("https://evil.invalid");'], removed: [] },
  });
  const denied = classifyChange([risky], BASE_POLICY, DEFAULT_LIMITS);
  assert.equal(denied.ok, false);
  if (!denied.ok) {
    assert.equal(denied.violations[0]?.rule, "risky-content");
  }

  const allowedOneWay = classifyChange(
    [risky],
    { ...BASE_POLICY, riskyContent: "review" },
    DEFAULT_LIMITS,
  );
  assert.equal(allowedOneWay.ok, true);
  if (allowedOneWay.ok) {
    assert.equal(allowedOneWay.files[0]?.door, "one-way");
  }
});

test("classifyChange escalates all two-way files to one-way when two-way limits are exceeded", () => {
  const files = [
    file({ path: "src/a.ts" }),
    file({ path: "src/b.ts" }),
    file({ path: "src/c.ts" }),
    file({ path: "src/d.ts" }),
  ];
  const res = classifyChange(files, BASE_POLICY, DEFAULT_LIMITS);
  assert.equal(res.ok, true);
  if (!res.ok) return;
  assert.ok(res.files.every((entry) => entry.door === "one-way"));
});

test("planStack and fixBranchName/parseFixBranch handle two-way, one-way, and stacked shapes", () => {
  const twoWayOnly = classifyChange([file({ path: "src/a.ts" })], BASE_POLICY, DEFAULT_LIMITS);
  assert.equal(twoWayOnly.ok, true);
  if (twoWayOnly.ok) {
    assert.equal(planStack(twoWayOnly.files).shape, "two-way-only");
  }

  const mixed = classifyChange(
    [file({ path: "src/report.ts" }), file({ path: "openapi.yaml" })],
    BASE_POLICY,
    DEFAULT_LIMITS,
  );
  assert.equal(mixed.ok, true);
  if (mixed.ok) {
    const plan = planStack(mixed.files);
    assert.equal(plan.shape, "stacked");
    assert.deepEqual(
      plan.twoWay.map((f) => f.path),
      ["src/report.ts"],
    );
    assert.deepEqual(
      plan.oneWay.map((f) => f.path),
      ["openapi.yaml"],
    );
  }

  const branch = fixBranchName("ci-fix/", { prNumber: 42, sha8: "abcdef12", attempt: 2, door: "one-way" });
  assert.equal(branch, "ci-fix/pr-42-abcdef12-a2-one-way");
  assert.deepEqual(parseFixBranch("ci-fix/", branch), {
    prNumber: 42,
    sha8: "abcdef12",
    attempt: 2,
    door: "one-way",
  });
  assert.equal(parseFixBranch("ci-fix/", "feature/foo"), undefined);
});
