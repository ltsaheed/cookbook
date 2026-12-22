import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { describeFixedIssues } from "../bot/lib/fixed-issues.js";

const ISSUE = {
  key: "AY1a2b3c",
  severity: "MAJOR",
  rule: "typescript:S1854",
  file: "src/paging.ts",
  line: 12,
};

function describeBlock(block: unknown): string {
  const body = `A fix.\n\n<!-- sonar-fix-issues\n${JSON.stringify(block)}\n-->\n`;
  return describeFixedIssues({ pull_request: { body } });
}

describe("describeFixedIssues", () => {
  it("shows the rule, severity, file and link of each issue", () => {
    assert.equal(
      describeBlock({ projectKey: "acme_api", issues: [ISSUE] }),
      "It addressed 1 SonarQube issue:\n" +
        "• <https://sonarcloud.io/project/issues?id=acme_api&open=AY1a2b3c|typescript:S1854> " +
        "(Major) in `src/paging.ts:12`",
    );
  });

  it("leaves out the link when the project or issue key is missing or malformed", () => {
    const plain = "• typescript:S1854 (Major) in `src/paging.ts:12`";
    assert.ok(describeBlock({ issues: [ISSUE] }).endsWith(plain));
    const badKey = { ...ISSUE, key: "x|<!channel>" };
    assert.ok(describeBlock({ projectKey: "acme_api", issues: [badKey] }).endsWith(plain));
  });

  it("keeps Slack markup in a value from taking effect", () => {
    const text = describeBlock({
      issues: [
        { ...ISSUE, file: "a`<!channel>\n<https://evil.example|b>.ts" },
        { ...ISSUE, rule: "<!here>" },
      ],
    });
    assert.ok(text.includes("`a &lt;!channel&gt; &lt;https://evil.example|b&gt;.ts:12`"), text);
    assert.ok(!text.includes("<!"), text);
    assert.ok(text.endsWith("• and 1 more, listed in the pull request"), text);
  });

  it("caps a long list so that the message fits in Slack", () => {
    const many = Array.from({ length: 30 }, () => ISSUE);
    const short = describeBlock({ projectKey: "acme_api", issues: many });
    assert.match(short, /^It addressed 30 SonarQube issues:/);
    assert.equal(short.match(/typescript:S1854/g)?.length, 10);
    assert.ok(short.endsWith("• and 20 more, listed in the pull request"));

    const long = many.map((issue) => ({ ...issue, file: "<".repeat(500) }));
    assert.ok(describeBlock({ projectKey: "p".repeat(400), issues: long }).length < 2_200);
  });

  it("says so when the list is missing or unreadable", () => {
    const unreadable = /^I could not read which SonarQube issues/;
    assert.match(describeFixedIssues({}), unreadable);
    assert.match(describeFixedIssues({ pull_request: { body: null } }), unreadable);
    assert.match(describeBlock({ issues: [] }), unreadable);
    assert.match(describeBlock({ issues: ["text"] }), unreadable);
    const body = "<!-- sonar-fix-issues {not json} -->";
    assert.match(describeFixedIssues({ pull_request: { body } }), unreadable);
  });
});
