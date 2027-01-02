import { InvalidArgument } from '@spinajs/exceptions';
import { deepFreeze } from '@spinajs/util';
import type { BackoffParams } from '@spinajs/util';

import type { KeyedBackoffVerdict } from './keyed-backoff.js';
import type { ThrottleGate, ThrottlePeekVerdict, ThrottleStore } from './store.js';

export interface ThrottleKey {
  readonly kind: string;
  readonly value: string;
}

/** What one flow does with each key kind. Kinds the rules do not name are ignored. */
export interface ThrottleFlowRules {
  /** Kinds that gate in this flow, each with its backoff. */
  readonly gates: Readonly<Record<string, BackoffParams>>;
  /** Kinds counted without gating (bookkeeping for `lower`). */
  readonly counted?: readonly string[];
  readonly onSuccess?: {
    /** Lower each `kind` row by the attempts the `by` rows counted; the `by` rows are consumed (deleted). */
    readonly lower?: readonly { readonly kind: string; readonly by: string }[];
    /** Kinds whose rows a success deletes (after `lower`). */
    readonly clear?: readonly string[];
  };
}

export interface ThrottleOptions {
  readonly flows: Readonly<Record<string, ThrottleFlowRules>>;
  /** Growing waits only, so a store without windows will do. */
  readonly store: Pick<ThrottleStore, 'attempt' | 'peek' | 'succeed'>;
  /** Default `${flow}|${kind}|${value}`. */
  readonly keyId?: (flow: string, key: ThrottleKey) => string;
  /** Prefixes its error messages. Default `Throttle`. */
  readonly name?: string;
}

const defaultKeyId = (flow: string, key: ThrottleKey): string => `${flow}|${key.kind}|${key.value}`;

/**
 * Per-key backoff over pluggable storage: the flow rules turn keys into gates and counted ids, the `ThrottleStore`
 * keeps the rows. It never locks a key: a key only waits longer.
 *
 * Every argument is checked before the store is called. Only the keys an operation uses are checked and keyed:
 * a kind the flow ignores may carry anything.
 */
export class Throttle {
  private readonly flows: Readonly<Record<string, ThrottleFlowRules>>;
  private readonly store: ThrottleOptions['store'];
  private readonly keyId: (flow: string, key: ThrottleKey) => string;
  private readonly name: string;

  constructor(options: ThrottleOptions) {
    this.name = options.name ?? 'Throttle';
    // A copy: the caller's rules stay editable, a running throttle's do not.
    const flows = deepFreeze(structuredClone(options.flows));
    for (const [flow, rules] of Object.entries(flows)) {
      for (const { kind } of rules.onSuccess?.lower ?? []) {
        if (!Object.hasOwn(rules.gates, kind)) throw new InvalidArgument(`${this.name}: flow ${JSON.stringify(flow)} lowers ${JSON.stringify(kind)}, which it does not gate`);
      }
    }
    this.flows = flows;
    this.store = options.store;
    this.keyId = options.keyId ?? defaultKeyId;
  }

  /** Refuses with the longest running delay among the gating keys; otherwise counts the gating and counted keys. */
  async attempt(keys: readonly ThrottleKey[], flow: string, nowMs: number): Promise<KeyedBackoffVerdict> {
    const rules = this.rules(flow, nowMs);
    const gates = this.gates(keys, flow, rules);
    const gating = new Set(gates.map((g) => g.id));
    const counted = this.ids(keys, flow, rules.counted ?? []).filter((id) => !gating.has(id));
    return this.store.attempt(flow, gates, counted, nowMs);
  }

  /** Refuses as `attempt` would for a delay, counting nothing. `clean`: a success has nothing to do, so `succeed` may be skipped. */
  async peek(keys: readonly ThrottleKey[], flow: string, nowMs: number): Promise<ThrottlePeekVerdict> {
    const rules = this.rules(flow, nowMs);
    return this.store.peek(flow, this.gates(keys, flow, rules), nowMs);
  }

  /**
   * Runs the flow's `onSuccess` in one store call: every `lower` rule in order, then `clear`. The call is made even when
   * no key matches, since it also ends a full-table refusal.
   */
  async succeed(keys: readonly ThrottleKey[], flow: string, nowMs: number): Promise<void> {
    const { gates, onSuccess } = this.rules(flow, nowMs);
    if (!onSuccess) return;
    const lower = (onSuccess.lower ?? [])
      .map(({ kind, by }) => ({
        targets: this.ids(keys, flow, [kind]).map((id) => ({ id, backoff: gates[kind] })),
        by: this.ids(keys, flow, [by]),
      }))
      .filter(({ targets, by }) => targets.length > 0 || by.length > 0);
    await this.store.succeed(flow, lower, this.ids(keys, flow, onSuccess.clear ?? []), nowMs);
  }

  private rules(flow: string, nowMs: number): ThrottleFlowRules {
    if (typeof flow !== 'string' || !Object.hasOwn(this.flows, flow)) throw new InvalidArgument(`${this.name}: unknown flow ${JSON.stringify(String(flow))}`);
    if (typeof nowMs !== 'number' || !Number.isFinite(nowMs)) throw new InvalidArgument(`${this.name}: nowMs must be a finite number`);
    return this.flows[flow];
  }

  private gates(keys: readonly ThrottleKey[], flow: string, rules: ThrottleFlowRules): ThrottleGate[] {
    const gates = new Map<string, BackoffParams>();
    for (const key of keys) {
      if (!Object.hasOwn(rules.gates, key.kind)) continue;
      const id = this.id(flow, key);
      if (!gates.has(id)) gates.set(id, rules.gates[key.kind]);
    }
    return [...gates].map(([id, backoff]) => ({ id, backoff }));
  }

  /** De-duplicated ids of the keys of `kinds`, in key order. */
  private ids(keys: readonly ThrottleKey[], flow: string, kinds: readonly string[]): string[] {
    const ids = new Set<string>();
    for (const key of keys) if (kinds.includes(key.kind)) ids.add(this.id(flow, key));
    return [...ids];
  }

  private id(flow: string, key: ThrottleKey): string {
    if (typeof key.value !== 'string') throw new InvalidArgument(`${this.name}: the value of a ${JSON.stringify(String(key.kind))} key must be a string`);
    return this.keyId(flow, key);
  }
}
