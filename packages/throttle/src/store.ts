import { SyncService } from '@spinajs/di';
import type { BackoffParams } from '@spinajs/util';

import type { KeyedBackoffVerdict } from './keyed-backoff.js';

export interface ThrottleGate {
  readonly id: string;
  readonly backoff: BackoffParams;
}

/** One `onSuccess.lower` rule, keyed: lower `targets` by what the `by` rows counted, consuming them. */
export interface ThrottleLower {
  readonly targets: readonly ThrottleGate[];
  readonly by: readonly string[];
}

/** `clean`: no live row holds any of the gates, so a success has nothing to lower or clear and `succeed` may be skipped. */
export type ThrottlePeekVerdict = { readonly allowed: true; readonly clean: boolean } | Extract<KeyedBackoffVerdict, { readonly allowed: false }>;

/** One fixed window: the requests counted in it, the current one included, and its end in epoch milliseconds. */
export interface ThrottleWindow {
  readonly count: number;
  readonly resetAt: number;
}

/**
 * Keeps the counts of a throttle: growing waits (`attempt`, `peek`, `succeed`, called by `Throttle`) and fixed windows
 * (`increment`). Register a subclass with `@Injectable(ThrottleStore)` and name it in `throttle.service`.
 *
 * Ids and window keys may hold logins, addresses or session ids: a store never keeps one as given, it hashes it.
 * Parallel calls never admit more than the limit: of two calls, both must not pass a check that only one of them may pass.
 */
export abstract class ThrottleStore extends SyncService {
  /** Atomic per call: refuse with the longest running delay among `gates`, else count every gate and every `counted` id. */
  public abstract attempt(flow: string, gates: readonly ThrottleGate[], counted: readonly string[], nowMs: number): Promise<KeyedBackoffVerdict>;

  /** The same delay check, counting nothing. */
  public abstract peek(flow: string, gates: readonly ThrottleGate[], nowMs: number): Promise<ThrottlePeekVerdict>;

  /**
   * One call per success. A store applies it without interleaving where it can (memory); otherwise row by row with
   * compare-and-set, where a lost race only throttles more.
   *
   * Applies each `lower` rule in order: consumes its `by` rows and lowers each target by the largest count among them,
   * or by less where the store can tell a `by` row predates the target (memory compares runs); a target at 0 is
   * deleted, otherwise its delay is recomputed from its last attempt with its backoff. Then deletes the `clear` rows
   * and ends the store's full-table refusal for that flow, where it has one.
   */
  public abstract succeed(flow: string, lower: readonly ThrottleLower[], clear: readonly string[], nowMs: number): Promise<void>;

  /** Counts one request on `key`. The first one opens a window of `windowSeconds`. */
  public abstract increment(key: string, windowSeconds: number): Promise<ThrottleWindow>;
}
