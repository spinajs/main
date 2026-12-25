import { DateTime } from 'luxon';
import { InvalidArgument, isCrash } from '@spinajs/exceptions';
import { NonRetryableError } from '@spinajs/durable';
import { isPlainObject } from '@spinajs/util';
import { QueueHeaders, readQueueHeaders } from './headers.js';
import { isPermanentJobFailure } from './hooks.js';
import { QueueMessageType, isJob } from './interfaces.js';
import type { DeliveryBackoff, IQueueMessage, QueueClient } from './interfaces.js';
import { isQueueRedelivery, isRedeliverLater } from './redeliver.js';

export const DELIVERY_ERROR_MAX_LENGTH = 1024;

export interface DeliveryPolicy {
  maxRetries: number;
  backoff: DeliveryBackoff;
  deadLetterChannel?: string;
  onEventFailure: 'drop' | 'retry';
}

export type DeliveryDecision =
  | { action: 'ack'; dropped?: true; reason?: string }
  | { action: 'retry'; attempt: number; delayMs: number; headers: Record<string, string>; forced?: true }
  | { action: 'dead-letter'; channel: string | undefined; reason: 'exhausted' | 'non-retryable' | 'unparseable'; headers: Record<string, string> };

export class UnparseableMessageError extends Error {
  constructor(cause: unknown) {
    super(`unparseable message body: ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
    this.name = 'UnparseableMessageError';
  }
}

/**
 * The message in a body a broker delivered. The body wins for `MessageId`, then the broker's own `brokerId`, then the
 * header; the broker's standard headers win over the body's, since retries and dead letters rewrite them.
 *
 * @throws UnparseableMessageError when the body is not a JSON object
 */
export function parseQueueMessage(body: string, headers: Record<string, unknown> | undefined, brokerId?: string): IQueueMessage {
  let message: IQueueMessage;
  try {
    message = JSON.parse(body) as IQueueMessage;
  } catch (err) {
    throw new UnparseableMessageError(err);
  }
  if (!isPlainObject(message)) throw new UnparseableMessageError(new TypeError('the body is not a JSON object'));

  const createdAt: unknown = message.CreatedAt;
  if (typeof createdAt === 'string') message.CreatedAt = DateTime.fromISO(createdAt);

  const standard = readQueueHeaders(headers);
  const messageId = message.MessageId ?? brokerId ?? standard[QueueHeaders.MessageId];
  if (messageId !== undefined) message.MessageId = messageId;
  if (message.Headers || Object.keys(standard).length > 0) message.Headers = { ...message.Headers, ...standard };
  return message;
}

/** Stands in for a body that could not be parsed: no Name, so only the connection defaults apply. */
export function unparseableMessage(): IQueueMessage {
  return { Name: '', Type: QueueMessageType.Job, CreatedAt: DateTime.fromMillis(0), Persistent: true, Priority: 0 };
}

/** A number is what the AMQP transport of 3.x writes, so retry copies from before an upgrade carry one. */
export function retryCountOf(headers: Record<string, unknown> | undefined): number {
  const raw = headers?.[QueueHeaders.RetryCount];
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : 0;
  return Number.isInteger(n) && n >= 0 ? n : 0;
}

/** How many forced redeliveries in a row the received copy has had: `x-forced-count`, 0 without one. */
export function forcedCountOf(headers: Record<string, unknown> | undefined): number {
  const raw = headers?.[QueueHeaders.ForcedCount];
  const n = typeof raw === 'string' ? Number(raw) : 0;
  return Number.isInteger(n) && n >= 0 ? n : 0;
}

// a copy that carried a forced count gets 0 on any other decision, so the next failed claim waits the first delay again
function forcedCountHeader(message: IQueueMessage, forcedCount: number | undefined): Record<string, string> {
  if (forcedCount === undefined && message.Headers?.[QueueHeaders.ForcedCount] === undefined) return {};
  return { [QueueHeaders.ForcedCount]: String(forcedCount ?? 0) };
}

// setTimeout fires at once past 2^31 - 1 ms (about 24.8 days), so a transport timer cannot wait longer
const MAX_DELAY_MS = 2 ** 31 - 1;

/** A whole number of milliseconds a timer can wait: NaN and negatives are 0, anything too long is the timer's limit. */
const toDelay = (ms: number): number => (Number.isNaN(ms) ? 0 : Math.min(Math.max(0, Math.round(ms)), MAX_DELAY_MS));

export function backoffDelay(backoff: DeliveryBackoff, attempt: number): number {
  // 0 * 2^1024 is NaN, not 0
  const delay = backoff.kind === 'fixed' || backoff.delayMs === 0 ? backoff.delayMs : backoff.delayMs * 2 ** (attempt - 1);
  return toDelay(backoff.maxDelayMs === undefined ? delay : Math.min(delay, backoff.maxDelayMs));
}

// a rejection value is anything a handler throws; one that cannot be turned into text must not make the decision throw
const errorText = (error: unknown): string => {
  try {
    return (error instanceof Error ? error.message || error.name : String(error)).slice(0, DELIVERY_ERROR_MAX_LENGTH);
  } catch {
    return 'unknown error';
  }
};

/** `instanceof` for subclasses, which rename themselves; the name for another copy of `@spinajs/durable`, where `instanceof` fails. */
export const isNonRetryableFailure = (error: unknown): boolean => isPermanentJobFailure(error) || error instanceof NonRetryableError || (error instanceof Error && error.name === 'NonRetryableError');

/**
 * The one retry / dead-letter / drop rule every transport executes. `attempt` is the received copy's `x-retry-count`.
 * Only the queue's own `RedeliverLater` (`queueRedelivery()`, for an in-flight duplicate or a claim that failed before the
 * handler ran) bypasses the retry count. A handler's own failure goes through the policy: a `RedeliverLater` as a counted
 * retry with its delay, an `IdempotencyInFlight` like any other error.
 */
export function decideDelivery(message: IQueueMessage, attempt: number, error: unknown, policy: DeliveryPolicy): DeliveryDecision {
  if (isCrash(error)) {
    throw new InvalidArgument('decideDelivery: a crash is never decided; the transport leaves the message unsettled');
  }

  const reason = errorText(error);
  const headers = (retryCount?: number, forcedCount?: number): Record<string, string> => ({
    ...(message.MessageId ? { [QueueHeaders.MessageId]: message.MessageId } : {}),
    [QueueHeaders.Error]: reason,
    ...(retryCount === undefined ? {} : { [QueueHeaders.RetryCount]: String(retryCount) }),
    ...forcedCountHeader(message, forcedCount),
  });

  if (isRedeliverLater(error)) {
    if (isQueueRedelivery(error)) {
      return { action: 'retry', attempt, delayMs: toDelay(error.delayMs), headers: headers(attempt, forcedCountOf(message.Headers) + 1), forced: true };
    }
    // the handler asked for this copy, so onEventFailure: 'drop' does not apply; the retry count does
    return attempt < policy.maxRetries
      ? { action: 'retry', attempt: attempt + 1, delayMs: toDelay(error.delayMs), headers: headers(attempt + 1) }
      : { action: 'dead-letter', channel: policy.deadLetterChannel, reason: 'exhausted', headers: headers(attempt) };
  }
  if (error instanceof UnparseableMessageError) {
    return { action: 'dead-letter', channel: policy.deadLetterChannel, reason: 'unparseable', headers: headers() };
  }
  if (message.Type !== QueueMessageType.Job && policy.onEventFailure === 'drop') {
    return { action: 'ack', dropped: true, reason };
  }
  if (isNonRetryableFailure(error)) {
    return { action: 'dead-letter', channel: policy.deadLetterChannel, reason: 'non-retryable', headers: headers(attempt) };
  }
  if (attempt < policy.maxRetries) {
    return { action: 'retry', attempt: attempt + 1, delayMs: backoffDelay(policy.backoff, attempt + 1), headers: headers(attempt + 1) };
  }
  return { action: 'dead-letter', channel: policy.deadLetterChannel, reason: 'exhausted', headers: headers(attempt) };
}

export function resolveDeliveryPolicy(client: QueueClient, message: IQueueMessage): DeliveryPolicy {
  const routed = client.getMaxRetriesForMessage(message);
  return {
    maxRetries: (isJob(message) ? (message.RetryCount ?? routed) : routed) ?? 0,
    backoff: client.getRouteOption(message, 'backoff') ?? { kind: 'exponential', delayMs: client.Options.retryDelay ?? 0 },
    deadLetterChannel: client.getDeadLetterChannelForMessage(message),
    onEventFailure: client.getRouteOption(message, 'onEventFailure') ?? 'drop',
  };
}
