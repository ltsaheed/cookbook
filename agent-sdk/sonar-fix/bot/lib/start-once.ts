import type { HostKvApi } from "@grok/agent-sdk";
import { withLock } from "./lock.js";
import type { FixRun } from "./run.js";

type BuildAttempt = Pick<FixRun, "repo" | "buildId" | "attempt">;

/**
 * Start at most one fix per build attempt. GitHub can deliver the same event again, and the
 * `github.none/v2` channel gives every delivery a new session. Undefined when a fix already started.
 *
 * KV has no compare-and-set, so the lock covers one process: two hosts that share storage could
 * both start a fix if the same event reached them at the same moment.
 */
export async function startOnce<T>(
  kv: HostKvApi,
  run: BuildAttempt,
  start: () => Promise<T>,
): Promise<T | undefined> {
  const key = `fix/v1/started/${run.repo.toLowerCase()}/${run.buildId}/${run.attempt}`;
  const claimed = await withLock(key, async () => {
    if ((await kv.get(key)) !== undefined) {
      return false;
    }
    await kv.put(key, { startedAt: new Date().toISOString() });
    return true;
  });
  if (!claimed) {
    return undefined;
  }

  try {
    return await start();
  } catch (error) {
    // Nothing started, so a redelivery may try again.
    await kv.delete(key);
    throw error;
  }
}
