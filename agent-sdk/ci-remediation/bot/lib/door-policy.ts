import type { Limits, RiskyContent } from "./config.js";
import type { FileStatus } from "./github.js";
import { firstMatch, matchesAny, normalizeRepoPath } from "./paths.js";
import { findSecrets, hasInvisibleChars } from "./redact.js";

/**
 * Deterministic door policy and line diffing.
 *
 * Code decides whether a change may be pushed at all, and whether each file is
 * a two-way door (small, reversible, may auto-merge) or a one-way door (waits
 * for a human). The triage or Cloud Agent can escalate a file to one-way, and
 * can never make a file two-way or lift a denial.
 */

export type Door = "one-way" | "two-way";

export type LineDiff = { added: string[]; removed: string[] };

export const BUILTIN_DENY_PATHS: readonly string[] = [
  ".github/**",
  "**/action.yml",
  "**/action.yaml",
  ".gitlab-ci.yml",
  ".gitlab/**",
  ".circleci/**",
  ".buildkite/**",
  ".travis.yml",
  "azure-pipelines*.yml",
  ".azure-pipelines/**",
  "**/Jenkinsfile*",
  "bitbucket-pipelines.yml",
  ".drone.yml",
  ".woodpecker.yml",
  ".woodpecker/**",
  "appveyor.yml",
  ".appveyor.yml",
  ".teamcity/**",
  "cloudbuild*.yaml",
  "cloudbuild*.yml",
  "buildspec*.yml",
  ".semaphore/**",
  "codefresh.yml",
  ".gitea/**",
  ".forgejo/**",
  ".tekton/**",
  "**/.cursor/**",
  ".cursorrules",
  ".cursorignore",
  "**/AGENTS.md",
  "**/CLAUDE.md",
  "**/GEMINI.md",
  "**/.claude/**",
  ".agents/**",
  ".codex/**",
  ".windsurf/**",
  ".windsurfrules",
  ".continue/**",
  ".roo/**",
  "**/.mcp.json",
  "**/mcp.json",
  "**/CODEOWNERS",
  "**/OWNERS",
  ".gitmodules",
  "**/.gitattributes",
  ".husky/**",
  ".githooks/**",
  "**/lefthook*.yml",
  "**/.lefthook*.yml",
  ".pre-commit-config.yaml",
  ".overcommit.yml",
  "**/.lintstagedrc*",
  "**/lint-staged.config.*",
  "**/.npmrc",
  "**/.yarnrc",
  "**/.yarnrc.yml",
  ".yarn/**",
  "**/.pnpmfile.cjs",
  "**/pnpmfile.cjs",
  "**/bunfig.toml",
  "**/pip.conf",
  "**/.pypirc",
  "**/.cargo/config",
  "**/.cargo/config.toml",
  "**/nuget.config",
  "**/.bundle/config",
  ".mvn/**",
  "**/gradle/wrapper/**",
  "**/gradlew",
  "**/gradlew.bat",
  "**/mvnw",
  "**/mvnw.cmd",
];

/** Secret-shaped files. Never written and never read back to the model. */
export const SECRET_PATHS: readonly string[] = [
  "**/.env",
  "**/.env.*",
  "**/*.pem",
  "**/*.key",
  "**/*.p12",
  "**/*.pfx",
  "**/*.jks",
  "**/*.keystore",
  "**/*.kdbx",
  "**/*.gpg",
  "**/id_rsa*",
  "**/id_ed25519*",
  "**/id_ecdsa*",
  "**/.netrc",
  "**/.htpasswd",
  "**/*.tfvars",
  "**/*.tfstate",
  "**/*.tfstate.*",
  "**/secrets/**",
  "**/.secrets/**",
  "**/credentials.json",
  "**/service-account*.json",
  "**/.aws/**",
  "**/.ssh/**",
  "**/.kube/**",
  "**/kubeconfig*",
  "**/.docker/config.json",
];

export const BUILTIN_ONE_WAY_PATHS: readonly string[] = [
  "**/package.json",
  "**/package-lock.json",
  "**/npm-shrinkwrap.json",
  "**/pnpm-lock.yaml",
  "**/pnpm-workspace.yaml",
  "**/yarn.lock",
  "**/bun.lock",
  "**/bun.lockb",
  "**/deno.json",
  "**/deno.jsonc",
  "**/deno.lock",
  "**/requirements*.txt",
  "**/constraints*.txt",
  "**/pyproject.toml",
  "**/poetry.lock",
  "**/uv.lock",
  "**/Pipfile",
  "**/Pipfile.lock",
  "**/setup.py",
  "**/setup.cfg",
  "**/go.mod",
  "**/go.sum",
  "**/go.work",
  "**/Cargo.toml",
  "**/Cargo.lock",
  "**/Gemfile",
  "**/Gemfile.lock",
  "**/*.gemspec",
  "**/pom.xml",
  "**/build.gradle",
  "**/build.gradle.kts",
  "**/settings.gradle",
  "**/settings.gradle.kts",
  "**/gradle.properties",
  "**/gradle.lockfile",
  "**/libs.versions.toml",
  "**/*.csproj",
  "**/*.fsproj",
  "**/Directory.Packages.props",
  "**/packages.lock.json",
  "**/composer.json",
  "**/composer.lock",
  "**/mix.exs",
  "**/mix.lock",
  "**/Package.swift",
  "**/Package.resolved",
  "**/Podfile",
  "**/Podfile.lock",
  "**/.tool-versions",
  "**/.nvmrc",
  "**/.node-version",
  "**/.python-version",
  "**/.ruby-version",
  "**/rust-toolchain",
  "**/rust-toolchain.toml",
  "**/migrations/**",
  "**/migrate/**",
  "**/alembic/**",
  "**/*.sql",
  "**/prisma/**",
  "**/*.prisma",
  "**/schema.rb",
  "**/structure.sql",
  "**/db/schema*",
  "**/*.proto",
  "**/*.graphql",
  "**/*.gql",
  "**/*.avsc",
  "**/*.thrift",
  "**/openapi*.json",
  "**/openapi*.yaml",
  "**/openapi*.yml",
  "**/swagger*.json",
  "**/swagger*.yaml",
  "**/swagger*.yml",
  "**/Dockerfile*",
  "**/*.dockerfile",
  "**/.dockerignore",
  "**/docker-compose*.yml",
  "**/docker-compose*.yaml",
  "**/compose*.yml",
  "**/compose*.yaml",
  "**/*.tf",
  "**/*.tf.json",
  "**/*.hcl",
  "**/terraform/**",
  "**/k8s/**",
  "**/kubernetes/**",
  "**/helm/**",
  "**/charts/**",
  "**/deploy/**",
  "**/deployment/**",
  "**/infra/**",
  "**/infrastructure/**",
  "**/ansible/**",
  "**/Makefile",
  "**/*.mk",
  "**/Procfile",
  "**/vercel.json",
  "**/netlify.toml",
  "**/fly.toml",
  "**/wrangler.toml",
  "**/serverless.yml",
  "**/serverless.yaml",
  "**/app.yaml",
  "**/*.sh",
  "**/*.bash",
  "**/*.zsh",
  "**/*.ps1",
  "**/*.bat",
  "**/*.cmd",
  "**/scripts/**",
  "**/tsconfig*.json",
  "**/jsconfig*.json",
  "**/jest.config.*",
  "**/vitest.config.*",
  "**/vitest.workspace.*",
  "**/playwright.config.*",
  "**/cypress.config.*",
  "**/karma.conf.*",
  "**/.mocharc*",
  "**/vite.config.*",
  "**/webpack.config.*",
  "**/rollup.config.*",
  "**/esbuild.config.*",
  "**/next.config.*",
  "**/babel.config.*",
  "**/.babelrc*",
  "**/eslint.config.*",
  "**/.eslintrc*",
  "**/.eslintignore",
  "**/biome.json",
  "**/biome.jsonc",
  "**/.prettierrc*",
  "**/turbo.json",
  "**/nx.json",
  "**/lerna.json",
  "**/pytest.ini",
  "**/tox.ini",
  "**/noxfile.py",
  "**/conftest.py",
  "**/.coveragerc",
  "**/codecov.yml",
  "**/.codecov.yml",
  "**/.golangci.yml",
  "**/.golangci.yaml",
  "**/.rubocop.yml",
  "**/sonar-project.properties",
  "**/__snapshots__/**",
  "**/*.snap",
  "**/*.snapshot",
  "**/*.golden",
  "**/LICENSE*",
  "**/SECURITY.md",
];

export const TEST_PATHS: readonly string[] = [
  "**/*.test.*",
  "**/*.spec.*",
  "**/*_test.*",
  "**/test_*.py",
  "**/*Test.java",
  "**/*Tests.java",
  "**/*Test.kt",
  "**/*Tests.cs",
  "**/*_spec.rb",
  "**/__tests__/**",
  "**/test/**",
  "**/tests/**",
  "**/spec/**",
  "**/e2e/**",
  "**/cypress/**",
];

type Marker = { name: string; pattern: RegExp };

const SUPPRESSION_MARKERS: Marker[] = [
  {
    name: "skips or narrows a test",
    pattern:
      /\b(?:it|test|describe|context|suite)\s*\.\s*(?:skip|only|todo|fixme|failing)\b|\bx(?:it|describe|test)\s*\(|\bf(?:it|describe)\s*\(|@pytest\.mark\.(?:skip|skipif|xfail)|\bpytest\.skip\(|@unittest\.skip|\.skipTest\(|@(?:Disabled|Ignore)\b|\bt\.Skip(?:f|Now)?\(|#\[ignore\]/,
  },
  {
    name: "suppresses a type check",
    pattern:
      /@ts-(?:ignore|nocheck|expect-error)|#\s*type:\s*ignore|#\s*pyright:\s*ignore|\bas any\b|@SuppressWarnings|#\[allow\(/,
  },
  {
    name: "suppresses a lint rule",
    pattern:
      /eslint-disable|biome-ignore|deno-lint-ignore|prettier-ignore|#\s*noqa|pylint:\s*disable|rubocop:\s*disable|\/\/\s*nolint|#\s*nosec|NOSONAR/,
  },
  {
    name: "excludes code from coverage",
    pattern: /istanbul ignore|c8 ignore|v8 ignore|pragma:\s*no cover/,
  },
  {
    name: "tolerates a failing step",
    pattern:
      /continue-on-error|allow_failure|\|\|\s*true\b|--no-verify|--passWithNoTests|--forceExit|\bset \+e\b|\bexit 0\b/,
  },
];

const RISK_MARKERS: Marker[] = [
  {
    name: "adds process execution",
    pattern:
      /\bchild_process\b|(?<![.\w])exec(?:Sync|File|FileSync)?\s*\(|\bspawn(?:Sync)?\s*\(|\bsubprocess\.|\bos\.(?:system|popen|exec\w*)\(|Runtime\.getRuntime\(\)|\bProcessBuilder\b|\bexec\.Command\(|(?<![.\w])system\(|(?<![.\w])eval\s*\(|\bnew Function\(/,
  },
  {
    name: "adds network access",
    pattern:
      /\bhttps?:\/\/|\bwss?:\/\/|(?<![.\w])fetch\s*\(|\baxios\b|\brequests\.(?:get|post|put|patch|delete)\(|\burllib\b|\bhttp\.(?:Get|Post)\(|\bcurl\b|\bwget\b|\bnew WebSocket\(|\bnet\.(?:connect|createConnection|Dial)\(|\bXMLHttpRequest\b/,
  },
  {
    name: "reads environment or secrets",
    pattern:
      /\bprocess\.env\b|\bos\.environ\b|\bos\.getenv\(|\bSystem\.getenv\(|\bstd::env::var|\$\{\{\s*secrets\.|\bGITHUB_TOKEN\b/,
  },
  {
    name: "adds an encoded payload",
    pattern:
      /(?<![.\w])atob\s*\(|\bb64decode\(|base64\s+(?:-d|--decode)|Buffer\.from\([^)]*,\s*["']base64["']\)|(?:\\x[0-9a-fA-F]{2}){8,}/,
  },
];

const ASSERTION =
  /\b(?:expect|assert\w*|should|verify|require)\s*[.(]|\.to(?:Be|Equal|Match|Throw|Have|Contain|Strict)\w*\(|\bt\.(?:Error|Fatal|Fail)\w*\(|\b(?:EXPECT|ASSERT)_[A-Z_]+\(/;

export function isTestPath(path: string): boolean {
  return matchesAny(path, TEST_PATHS);
}

export function isSecretPath(path: string): boolean {
  return matchesAny(path, SECRET_PATHS);
}

export type PathPolicy = {
  denyPaths: readonly string[];
  oneWayPaths: readonly string[];
  riskyContent: RiskyContent;
};

export function denyReason(path: string, policy: PathPolicy): string | undefined {
  const secret = firstMatch(path, SECRET_PATHS);
  if (secret !== undefined) {
    return `secret-shaped file (${secret})`;
  }
  const builtin = firstMatch(path, BUILTIN_DENY_PATHS);
  if (builtin !== undefined) {
    return `protected path (${builtin})`;
  }
  const configured = firstMatch(path, policy.denyPaths);
  return configured === undefined ? undefined : `denied by configuration (${configured})`;
}

export type ProposedFile = {
  path: string;
  status: FileStatus;
  previousPath?: string;
  diff?: LineDiff;
  additions: number;
  deletions: number;
  /** Escalation hint from triage or the Cloud Agent. Can only make a file stricter. */
  flaggedOneWay?: boolean;
};

export type Violation = { path?: string; rule: string; message: string };

export type ClassifiedFile = {
  path: string;
  status: FileStatus;
  previousPath?: string;
  additions: number;
  deletions: number;
  door: Door;
  reasons: string[];
};

export type Classification =
  | { ok: false; violations: Violation[] }
  | { ok: true; door: Door; files: ClassifiedFile[] };

export type DoorLimits = Pick<
  Limits,
  "maxFiles" | "maxChangedLines" | "twoWayMaxFiles" | "twoWayMaxChangedLines"
>;

function splitNormalizedLines(text: string): string[] {
  if (text === "") {
    return [];
  }
  return text.replace(/\r\n?/g, "\n").split("\n");
}

const MAX_LCS_CELLS = 250_000;

/**
 * Exact line diff between `before` and `after`.
 * Uses LCS after stripping common prefix/suffix lines so moved/reordered lines
 * are counted as changes (never cancelled out), with a conservative whole-hunk
 * fallback if the changed region exceeds `MAX_LCS_CELLS`.
 */
export function diffLines(before: string, after: string): LineDiff {
  if (before === after) {
    return { added: [], removed: [] };
  }
  const a = splitNormalizedLines(before);
  const b = splitNormalizedLines(after);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) {
    start += 1;
  }
  let aEnd = a.length;
  let bEnd = b.length;
  while (aEnd > start && bEnd > start && a[aEnd - 1] === b[bEnd - 1]) {
    aEnd -= 1;
    bEnd -= 1;
  }
  const midA = a.slice(start, aEnd);
  const midB = b.slice(start, bEnd);
  if (midA.length === 0 || midB.length === 0 || midA.length * midB.length > MAX_LCS_CELLS) {
    return { added: midB, removed: midA };
  }

  const m = midA.length;
  const n = midB.length;
  const dp = new Int32Array((m + 1) * (n + 1));
  const cols = n + 1;
  for (let i = m - 1; i >= 0; i -= 1) {
    for (let j = n - 1; j >= 0; j -= 1) {
      dp[i * cols + j] =
        midA[i] === midB[j]
          ? (dp[(i + 1) * cols + (j + 1)] ?? 0) + 1
          : Math.max(dp[(i + 1) * cols + j] ?? 0, dp[i * cols + (j + 1)] ?? 0);
    }
  }
  const added: string[] = [];
  const removed: string[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (midA[i] === midB[j]) {
      i += 1;
      j += 1;
    } else if ((dp[(i + 1) * cols + j] ?? 0) >= (dp[i * cols + (j + 1)] ?? 0)) {
      removed.push(midA[i] as string);
      i += 1;
    } else {
      added.push(midB[j] as string);
      j += 1;
    }
  }
  while (i < m) {
    removed.push(midA[i] as string);
    i += 1;
  }
  while (j < n) {
    added.push(midB[j] as string);
    j += 1;
  }
  return { added, removed };
}

function markersIn(lines: readonly string[], markers: readonly Marker[]): string[] {
  const found: string[] = [];
  for (const marker of markers) {
    if (lines.some((line) => marker.pattern.test(line))) {
      found.push(marker.name);
    }
  }
  return found;
}

const URL_IN_LINE = /\b(?:https?|wss?):\/\/[^\s"'`<>)\]]+/g;

/** Blank out URLs that were already present in removed lines of the same change. */
function withoutKnownUrls(diff: LineDiff): string[] {
  const known = new Set(diff.removed.flatMap((line) => line.match(URL_IN_LINE) ?? []));
  return diff.added.map((line) => line.replace(URL_IN_LINE, (url) => (known.has(url) ? "" : url)));
}

function riskMarkers(diff: LineDiff): string[] {
  return markersIn(withoutKnownUrls(diff), RISK_MARKERS);
}

function countAssertions(lines: readonly string[]): number {
  return lines.filter((line) => ASSERTION.test(line)).length;
}

function oneWayReasons(file: ProposedFile, policy: PathPolicy): string[] {
  const reasons: string[] = [];
  const builtin = firstMatch(file.path, BUILTIN_ONE_WAY_PATHS);
  if (builtin !== undefined) {
    reasons.push(`path always needs review (${builtin})`);
  }
  const configured = firstMatch(file.path, policy.oneWayPaths);
  if (configured !== undefined) {
    reasons.push(`path needs review by configuration (${configured})`);
  }
  if (file.status === "removed") {
    reasons.push("deletes a file");
  }
  if (file.status === "renamed") {
    reasons.push("renames a file");
  }
  if (file.flaggedOneWay === true) {
    reasons.push("flagged for review by the agent");
  }
  if (file.diff === undefined) {
    reasons.push("the content of the change could not be inspected");
    return reasons;
  }
  reasons.push(...markersIn(file.diff.added, SUPPRESSION_MARKERS));
  reasons.push(...riskMarkers(file.diff));
  if (
    isTestPath(file.path) &&
    countAssertions(file.diff.removed) > countAssertions(file.diff.added)
  ) {
    reasons.push("removes test assertions");
  }
  return reasons;
}

/**
 * Run every path, content, and size gate over a change.
 * Any violation rejects the whole change (no partial acceptance).
 */
export function classifyChange(
  files: readonly ProposedFile[],
  policy: PathPolicy,
  limits: DoorLimits,
): Classification {
  const violations: Violation[] = [];
  if (files.length === 0) {
    return { ok: false, violations: [{ rule: "empty", message: "the change touches no files" }] };
  }

  const seen = new Set<string>();
  for (const file of files) {
    for (const path of file.previousPath === undefined ? [file.path] : [file.path, file.previousPath]) {
      const normalized = normalizeRepoPath(path);
      if (!normalized.ok) {
        violations.push({ path, rule: "invalid-path", message: normalized.reason });
        continue;
      }
      const denied = denyReason(path, policy);
      if (denied !== undefined) {
        violations.push({ path, rule: "denied-path", message: denied });
      }
    }
    const key = file.path.toLowerCase();
    if (seen.has(key)) {
      violations.push({ path: file.path, rule: "duplicate-path", message: "path is listed twice" });
    }
    seen.add(key);

    if (file.status === "other") {
      violations.push({
        path: file.path,
        rule: "unsupported-change",
        message: "only added, modified, removed, and renamed files are supported",
      });
    }
    if ((file.status === "removed" || file.status === "renamed") && isTestPath(file.previousPath ?? file.path)) {
      violations.push({
        path: file.path,
        rule: "test-deletion",
        message: "deleting or renaming a test file is not allowed",
      });
    }
    if (file.diff !== undefined) {
      const added = file.diff.added.join("\n");
      const secrets = findSecrets(added);
      if (secrets.length > 0) {
        violations.push({
          path: file.path,
          rule: "secret-content",
          message: `added lines look like a credential (${secrets.join(", ")})`,
        });
      }
      const risks = policy.riskyContent === "reject" ? riskMarkers(file.diff) : [];
      if (risks.length > 0) {
        violations.push({
          path: file.path,
          rule: "risky-content",
          message: `added lines reach outside the code under test (${risks.join(", ")}), which a fix may not add`,
        });
      }
      if (hasInvisibleChars(added)) {
        violations.push({
          path: file.path,
          rule: "invisible-content",
          message: "added lines contain invisible or bidirectional control characters",
        });
      }
    }
  }

  const changedLines = files.reduce((sum, file) => sum + file.additions + file.deletions, 0);
  if (files.length > limits.maxFiles) {
    violations.push({
      rule: "too-many-files",
      message: `${files.length} files changed, above the limit of ${limits.maxFiles}`,
    });
  }
  if (changedLines > limits.maxChangedLines) {
    violations.push({
      rule: "too-many-lines",
      message: `${changedLines} lines changed, above the limit of ${limits.maxChangedLines}`,
    });
  }
  if (violations.length > 0) {
    return { ok: false, violations };
  }

  const classified: ClassifiedFile[] = files.map((file) => {
    const reasons = oneWayReasons(file, policy);
    return {
      path: file.path,
      status: file.status,
      ...(file.previousPath === undefined ? {} : { previousPath: file.previousPath }),
      additions: file.additions,
      deletions: file.deletions,
      door: reasons.length > 0 ? "one-way" : "two-way",
      reasons,
    };
  });

  // The two-way part must stay within the two-way size cap; otherwise all of it is one-way.
  const twoWay = classified.filter((file) => file.door === "two-way");
  const twoWayLines = twoWay.reduce((sum, file) => sum + file.additions + file.deletions, 0);
  if (twoWay.length > limits.twoWayMaxFiles || twoWayLines > limits.twoWayMaxChangedLines) {
    const reason = `the two-way part is above the size cap (${limits.twoWayMaxFiles} files, ${limits.twoWayMaxChangedLines} lines)`;
    for (const file of twoWay) {
      file.door = "one-way";
      file.reasons.push(reason);
    }
  }

  return {
    ok: true,
    door: classified.some((file) => file.door === "one-way") ? "one-way" : "two-way",
    files: classified,
  };
}
