import type { NormalizedRetry } from '@spinajs/durable';
import { parseDuration } from '@spinajs/util';
import { InvalidArgument } from '@spinajs/exceptions';

export type OutboxMode = 'when-in-transaction' | 'always';

export interface IQueueOutboxBackoff {
  backoff: 'fixed' | 'exponential';
  delay: number | string;
  maxDelay: number | string;
}

export interface IQueueOutboxConfig {
  enabled: boolean;
  /** Whether this process runs the relay loop; emit-only replicas and the simulation set false. */
  relay: boolean;
  connections: string[];
  mode: OutboxMode;
  tick: number;
  batchSize: number;
  claimTtl: number;
  /** How long one publish is expected to take at most; a row its claim can no longer cover is released unpublished. Not a timeout. */
  maxPublishMs: number;
  /** A row whose publish fails once it is this old (since CreatedAt) becomes `dead`; younger rows are retried. */
  maxAge: string | number;
  backoff: IQueueOutboxBackoff;
  retention: string | number;
}

/** The rule the schema cannot express, checked on an enabled outbox only: a disabled one must not fail the Orm boot through the migration source. */
export function outboxConfig(config: IQueueOutboxConfig): IQueueOutboxConfig {
  if (config.enabled && config.maxPublishMs >= config.claimTtl) {
    throw new InvalidArgument(`queue.outbox.maxPublishMs (${config.maxPublishMs}) must be below claimTtl (${config.claimTtl})`);
  }
  return config;
}

export function outboxRetry(config: IQueueOutboxConfig): NormalizedRetry {
  return {
    // rows die by age (maxAge), never by attempt count
    attempts: Number.POSITIVE_INFINITY,
    backoff: config.backoff.backoff,
    delayMs: parseDuration(config.backoff.delay, 'queue.outbox.backoff.delay'),
    maxDelayMs: parseDuration(config.backoff.maxDelay, 'queue.outbox.backoff.maxDelay'),
  };
}
