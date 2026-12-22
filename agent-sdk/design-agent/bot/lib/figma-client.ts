import type { HostMcpCallResult, HostMcpRegistry } from "@grok/agent-sdk";

/** Arguments of Figma's `use_figma` tool. */
export type FigmaPayload = {
  fileKey: string;
  description: string;
  skillNames: string;
  code: string;
};

export type FigmaResult = { ok: true; value: unknown } | { ok: false; message: string };

export interface IFigmaClient {
  readonly simulated: boolean;
  run(payload: FigmaPayload): Promise<FigmaResult>;
}

const CONNECTION = "figma";
const MAX_ERROR_CHARS = 600;

export function hostFigmaClient(mcp: HostMcpRegistry): IFigmaClient {
  return {
    simulated: false,
    async run(payload) {
      if (!mcp.names().includes(CONNECTION)) {
        return { ok: false, message: "Figma is not connected. Connect it in Cursor first." };
      }

      try {
        const result = await mcp.callTool(CONNECTION, "use_figma", payload);
        return readResult(result);
      } catch (error) {
        return { ok: false, message: errorText(error) };
      }
    },
  };
}

function readResult(result: HostMcpCallResult): FigmaResult {
  const text = result.content
    .map((part) => ("text" in part && typeof part.text === "string" ? part.text : ""))
    .join("\n")
    .trim();
  if (result.isError === true) {
    return { ok: false, message: text.slice(0, MAX_ERROR_CHARS) || "Figma returned an error" };
  }

  // Figma answers some failures as plain text without setting isError.
  try {
    const value: unknown = JSON.parse(text);
    return { ok: true, value };
  } catch {
    return { ok: false, message: text.slice(0, MAX_ERROR_CHARS) || "Figma returned nothing" };
  }
}

function errorText(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, MAX_ERROR_CHARS);
}
