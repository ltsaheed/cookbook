import { defineEval, includes } from "@grok/agent-sdk/evals";

const COMPLETED = [
  "GitHub Actions workflow run completed.",
  "",
  "BUILD_ID: 1001",
  "BUILD_RESULT: success",
  "ANALYZED_SHA: aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "SHORT_SHA: aaaaaaaa",
  "SOURCE_BRANCH: main",
  "PIPELINE: CI (12)",
  "REPO: acme/api",
  "BUILD_URL: https://github.com/acme/api/actions/runs/1001",
  "",
  "Sonar search returned no open issues on this branch.",
].join("\n");

export default defineEval({
  tags: ["smoke"],
  cases: [
    {
      id: "no-build",
      description: "Chat without a completed build does not open a pull request.",
      async test(t) {
        await t.send("What can you help with?");
        t.succeeded();
        t.check(t.reply, includes(/workflow run|completed build|sonar/i));
      },
    },
    {
      id: "no-issues",
      description: "A completed build with no issues opens nothing.",
      async test(t) {
        await t.send(COMPLETED);
        t.succeeded();
        t.check(
          t.reply,
          includes(/no open issues|nothing to fix|open no pull request|no pull request/i),
        );
      },
    },
  ],
});
