import type { LineDiff } from "./line-diff.js";

type Marker = { name: string; pattern: RegExp };

export const SUPPRESSION_MARKERS: Marker[] = [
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

const URL_IN_LINE = /\b(?:https?|wss?):\/\/[^\s"'`<>)\]]+/g;

export function markersIn(lines: readonly string[], markers: readonly Marker[]): string[] {
  const found: string[] = [];
  for (const marker of markers) {
    if (lines.some((line) => marker.pattern.test(line))) {
      found.push(marker.name);
    }
  }
  return found;
}

export function riskMarkers(diff: LineDiff): string[] {
  return markersIn(withoutKnownUrls(diff), RISK_MARKERS);
}

export function countAssertions(lines: readonly string[]): number {
  return lines.filter((line) => ASSERTION.test(line)).length;
}

/** Blank out URLs that were already present in removed lines of the same change. */
function withoutKnownUrls(diff: LineDiff): string[] {
  const known = new Set(diff.removed.flatMap((line) => line.match(URL_IN_LINE) ?? []));
  return diff.added.map((line) => line.replace(URL_IN_LINE, (url) => (known.has(url) ? "" : url)));
}
