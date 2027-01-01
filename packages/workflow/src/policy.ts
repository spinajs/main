import { createHash } from 'node:crypto';
import type { RetryDefaults } from '@spinajs/durable';

export const WORKFLOW_RETRY_DEFAULTS: RetryDefaults = { backoff: 'exponential', delayMs: 1000, maxDelayMs: 300_000 };

/** A number in [0, 1) derived from `seed`: replays and simulation seeds see the same value, `Math.random` would not. */
export function unitHash(seed: string): number {
  return createHash('sha256').update(seed).digest().readUInt32BE(0) / 0x1_0000_0000;
}
