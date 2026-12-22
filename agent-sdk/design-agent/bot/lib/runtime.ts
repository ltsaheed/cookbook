import type { HostFilesApi, HostKvApi } from "@grok/agent-sdk";
import type { ToolContext } from "@grok/agent-sdk/tools";
import { hostFigmaClient, type IFigmaClient } from "./figma-client.js";
import { hostLinearClient, type ILinearClient } from "./linear-client.js";
import { FakeFigma, FakeLinear } from "./sample-clients.js";
import { isSampleMode } from "./sample-mode.js";

export type Deps = {
  figma: IFigmaClient;
  linear: ILinearClient;
  files: HostFilesApi;
  kv: HostKvApi;
};

export function openDeps(ctx: ToolContext): Deps {
  const { files, kv, mcp } = ctx.host;
  const isSample = ctx.session.purpose === "eval" || isSampleMode();
  return isSample
    ? { figma: new FakeFigma(), linear: new FakeLinear(), files, kv }
    : { figma: hostFigmaClient(mcp), linear: hostLinearClient(mcp), files, kv };
}
