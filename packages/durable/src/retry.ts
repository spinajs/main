import { InvalidArgument } from '@spinajs/exceptions';
import { parseDuration } from '@spinajs/util';

export interface RetryPolicyOptions {
  /** Total attempts including the first one. */
  attempts: number;
  backoff?: 'fixed' | 'exponential';
  delay?: number | string;
  maxDelay?: number | string;
  retryOn?: (err: unknown) => boolean;
}

export interface NormalizedRetry {
  attempts: number;
  backoff: 'fixed' | 'exponential';
  delayMs: number;
  maxDelayMs: number;
  retryOn?: (err: unknown) => boolean;
}

export type RetryDefaults = Pick<NormalizedRetry, 'backoff' | 'delayMs' | 'maxDelayMs'>;

/** Fails the attempt without automatic retries, whatever `retryOn` says. */
export class NonRetryableError extends Error {
  constructor(
    message?: string,
    public readonly inner?: unknown,
  ) {
    super(message);
    this.name = 'NonRetryableError';
  }
}

/**
 * Checks a retry policy and fills in what the caller left out. The default cap is raised to a longer `delay`.
 *
 * @param where - what the policy belongs to, put in front of the error message
 * @throws InvalidArgument
 */
export function normalizeRetry(o: RetryPolicyOptions, defaults: RetryDefaults, where: string): NormalizedRetry {
  if (!Number.isInteger(o.attempts) || o.attempts < 1) throw new InvalidArgument(`${where}: retry.attempts must be an integer >= 1`);
  const backoff = o.backoff ?? defaults.backoff;
  if (backoff !== 'fixed' && backoff !== 'exponential') throw new InvalidArgument(`${where}: retry.backoff must be fixed or exponential`);
  const delayMs = parseDuration(o.delay ?? defaults.delayMs, `${where} retry.delay`);
  const maxDelayMs = parseDuration(o.maxDelay ?? Math.max(delayMs, defaults.maxDelayMs), `${where} retry.maxDelay`);
  return { attempts: o.attempts, backoff, delayMs, maxDelayMs, retryOn: o.retryOn };
}

export function computeBackoff(retry: NormalizedRetry, attempt: number, random: () => number = Math.random): number {
  if (retry.backoff === 'fixed') return retry.delayMs;
  const base = Math.min(retry.delayMs * 2 ** (attempt - 1), retry.maxDelayMs);
  const jittered = base * (1 + (random() * 2 - 1) * 0.1);
  return Math.round(Math.min(jittered, retry.maxDelayMs));
}

export function isRetryable(retry: NormalizedRetry, error: unknown): boolean {
  if (error instanceof NonRetryableError) return false;
  if (!retry.retryOn) return true;
  try {
    return !!retry.retryOn(error);
  } catch {
    return false;
  }
}
