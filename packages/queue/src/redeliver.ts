// Symbol.for: transports may load another copy of @spinajs/queue, whose class `instanceof` would not match.
const REDELIVER = Symbol.for('spinajs:queue:redeliver-later');

/** `handler`: a retry counted against the route's `maxRetries`. `queue`: event deduplication's own, never counted or dropped. */
export type RedeliverySource = 'handler' | 'queue';

/**
 * The handler asks for this delivery again after `delayMs`: a retry counted against the route's `maxRetries`, whatever
 * `onEventFailure` says, and a dead letter (`exhausted`) once they are used up.
 */
export class RedeliverLater extends Error {
  public readonly source: RedeliverySource = 'handler';

  constructor(
    public readonly delayMs: number,
    cause?: unknown,
  ) {
    super(`redeliver in ${delayMs} ms`, { cause });
    this.name = 'RedeliverLater';
    Object.defineProperty(this, REDELIVER, { value: true });
  }
}

class QueueRedelivery extends RedeliverLater {
  public override readonly source: RedeliverySource = 'queue';
}

/** How long the queue waits before it redelivers an event whose dedup claim failed. A `250 * 2^n` value, so AMQP's forced-delay bucket equals it. */
export const CLAIM_FAILURE_REDELIVERY_MS = 1000;

export function isRedeliverLater(error: unknown): error is RedeliverLater {
  return typeof error === 'object' && error !== null && Object.getOwnPropertyDescriptor(error, REDELIVER)?.value === true;
}

/** The redelivery the queue itself asks for under event deduplication: an in-flight duplicate or a failed claim. */
export function queueRedelivery(delayMs: number, cause: unknown): RedeliverLater {
  return new QueueRedelivery(delayMs, cause);
}

/**
 * Read by `source`, not by class: another copy of the package has its own subclass. Not a type guard: `false` does not
 * mean "not a `RedeliverLater`", so a guard would narrow a handler's own instance to `never`.
 */
export function isQueueRedelivery(error: unknown): boolean {
  return isRedeliverLater(error) && error.source === 'queue';
}
