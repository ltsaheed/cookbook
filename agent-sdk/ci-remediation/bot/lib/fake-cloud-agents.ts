import type { CloudAgentStatus } from "@grok/agent-sdk/extensions/cursor-cloud-agents";
import type { FakeGitHub } from "./fake-github.js";
import type { CloudAgentClient, CloudAgentSnapshot } from "./runtime.js";

export type FakeCloudBehavior = {
  files?: Record<string, string | null>;
  branch?: string;
  baseSha?: string;
  status?: CloudAgentStatus;
  result?: string;
  error?: string;
  watching?: boolean;
};

export class FakeCloudAgents implements CloudAgentClient {
  readonly launches: Array<{
    agentId: string;
    name: string;
    prompt: string;
    repoUrl: string;
    startingRef: string;
  }> = [];

  private readonly snapshots = new Map<string, CloudAgentSnapshot>();
  private readonly queue: FakeCloudBehavior[] = [];
  private nextId = 1;

  constructor(
    private readonly github: FakeGitHub,
    behaviors: FakeCloudBehavior[] = [],
  ) {
    this.queue.push(...behaviors);
  }

  enqueue(behavior: FakeCloudBehavior): void {
    this.queue.push(behavior);
  }

  setSnapshot(agentId: string, snapshot: Partial<CloudAgentSnapshot>): void {
    const current = this.snapshots.get(agentId);
    if (current !== undefined) {
      this.snapshots.set(agentId, { ...current, ...snapshot });
    }
  }

  async launch(input: {
    name: string;
    prompt: string;
    repoUrl: string;
    startingRef: string;
  }) {
    const seq = this.nextId++;
    const agentId = `bc-00000000-0000-4000-8000-${String(seq).padStart(12, "0")}`;
    const url = `https://cursor.com/agents?id=${agentId}`;
    this.launches.push({ agentId, ...input });

    const behavior = this.queue.shift() ?? {};
    const branch = behavior.branch ?? `cursor/ci-fix-${seq}`;
    const baseSha = behavior.baseSha ?? input.startingRef;
    let pushedBranch: string | undefined;

    if (behavior.files !== undefined && Object.keys(behavior.files).length > 0) {
      this.github.commitOnBranch(branch, baseSha, behavior.files);
      pushedBranch = branch;
    }

    this.snapshots.set(agentId, {
      agentId,
      status: behavior.status ?? "finished",
      url,
      ...(pushedBranch === undefined ? {} : { branch: pushedBranch }),
      ...(behavior.result === undefined ? {} : { result: behavior.result }),
      ...(behavior.error === undefined ? {} : { error: behavior.error }),
    });

    return { agentId, url, watching: behavior.watching ?? true };
  }

  async get(agentId: string): Promise<CloudAgentSnapshot> {
    const snap = this.snapshots.get(agentId);
    if (snap === undefined) {
      throw new Error(`fake cloud agent ${agentId} not found`);
    }
    return snap;
  }
}
