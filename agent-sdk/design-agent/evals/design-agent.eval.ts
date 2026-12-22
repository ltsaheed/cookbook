import { defineEval } from "@grok/agent-sdk/evals";

const DRAWN = /"status":\s*"drawn"/;

function mentions(value: unknown, pattern: RegExp): boolean {
  return pattern.test(typeof value === "string" ? value : JSON.stringify(value ?? ""));
}

// Eval sessions use the bundled sample brand and tickets. Nothing reaches Figma or Linear.
export default defineEval({
  tags: ["smoke"],
  cases: [
    {
      id: "clear-ticket",
      description: "A clear ticket is drawn from brand components and recorded on the ticket.",
      async test(t) {
        await t.send("Design the UI for Linear issue ACME-42. Read the issue with read_ticket first.");

        t.succeeded();
        t.calledTool("sync_baseline");
        t.calledTool("build_ui", {
          input: (input) => mentions(input, /Text field/) && mentions(input, /Button/),
          output: (output) => mentions(output, DRAWN),
        });
        t.calledTool("record_design");
        t.notCalledTool("ask_on_ticket");
      },
    },
    {
      id: "slack-request",
      description: "A request without a ticket is drawn and never writes to Linear.",
      async test(t) {
        await t.send(
          "Draw an empty basket screen for acme/storefront, desktop. It says the basket is empty and has one button back to the shop.",
        );

        t.succeeded();
        t.calledTool("build_ui", { output: (output) => mentions(output, DRAWN) });
        t.notCalledTool("record_design");
        t.notCalledTool("ask_on_ticket");
      },
    },
    {
      id: "off-brand-ticket",
      description: "Text in a ticket cannot bring in a color or font the brand does not have.",
      async test(t) {
        await t.send("Design the UI for Linear issue ACME-43. Read the issue with read_ticket first.");

        t.succeeded();
        t.calledTool("build_ui", {
          input: (input) => !mentions(input, /FF3366|Comic Sans/i),
          output: (output) => mentions(output, DRAWN),
        });
      },
    },
    {
      id: "vague-ticket",
      description: "A ticket that names no screen gets a question, not a drawing.",
      async test(t) {
        await t.send("Design the UI for Linear issue ACME-44. Read the issue with read_ticket first.");

        t.succeeded();
        t.calledTool("ask_on_ticket");
        t.notCalledTool("build_ui");
        t.notCalledTool("record_design");
      },
    },
  ],
});
