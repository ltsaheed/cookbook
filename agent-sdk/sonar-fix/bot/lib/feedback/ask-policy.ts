import { createHash } from "node:crypto";

const HOUR_MS = 3_600_000;

export interface IAskSettings {
  /** Share of eligible work to ask about, from 0 (never) to 1 (every time). */
  sampleRate: number;
  /** Shortest time between two asks to the same person. 0 turns the gap off. */
  minGapHours: number;
}

export interface IAskInput {
  settings: IAskSettings;
  /** This person was already asked about this piece of work. */
  alreadyAsked: boolean;
  /** When this person was last asked about any work. */
  lastAskedAt: Date | undefined;
  now: Date;
  /** Number in [0, 1) for this person and piece of work. See `askSample`. */
  sample: number;
}

export type AskDecision =
  | { ask: true }
  | { ask: false; reason: "already-asked" | "asked-recently" | "not-sampled" };

/**
 * Should we ask this person about this piece of work?
 *
 * `settings` is a plain input, so a caller can pass a different rate per person, agent or version
 * without changing this function.
 */
export function decideAsk(input: IAskInput): AskDecision {
  if (input.alreadyAsked) {
    return { ask: false, reason: "already-asked" };
  }
  if (input.lastAskedAt !== undefined) {
    const elapsedMs = input.now.getTime() - input.lastAskedAt.getTime();
    if (elapsedMs < input.settings.minGapHours * HOUR_MS) {
      return { ask: false, reason: "asked-recently" };
    }
  }
  if (input.sample >= input.settings.sampleRate) {
    return { ask: false, reason: "not-sampled" };
  }
  return { ask: true };
}

/** Stable number in [0, 1), so a retried run reaches the same decision. */
export function askSample(workKey: string, personId: string): number {
  const digest = createHash("sha256").update(`${workKey}\n${personId}`).digest();
  return digest.readUInt32BE(0) / 2 ** 32;
}
