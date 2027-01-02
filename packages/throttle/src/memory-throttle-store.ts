import { randomBytes } from 'node:crypto';

import { Config } from '@spinajs/configuration';
import { Injectable, Singleton } from '@spinajs/di';
import { Log, Logger } from '@spinajs/log-common';
import { hmacSha256 } from '@spinajs/util/crypto';

import { DEFAULT_SWEEP_BATCH, KeyedBackoff } from './keyed-backoff.js';
import type { KeyedBackoffGate, KeyedBackoffRow, KeyedBackoffVerdict } from './keyed-backoff.js';
import { ThrottleStore } from './store.js';
import type { ThrottleGate, ThrottleLower, ThrottlePeekVerdict, ThrottleWindow } from './store.js';

const OTHER_FLOW_SWEEP_BATCH = Math.ceil(DEFAULT_SWEEP_BATCH / 4);

/**
 * The `ThrottleStore` of one process: one `KeyedBackoff` per flow, so traffic in one flow never evicts another flow's
 * rows, and one table of windows. Rows are keyed by an HMAC of the id under a random secret of the instance. No method
 * awaits, so each call is atomic.
 */
@Singleton()
@Injectable(ThrottleStore)
export class MemoryThrottleStore extends ThrottleStore {
  /** Every how many increments a full sweep of ended windows runs. */
  public static readonly SWEEP_INTERVAL = 10_000;

  @Config('throttle.maxRows')
  protected MaxRows: number;

  @Config('throttle.resetAfterSeconds')
  protected ResetAfterSeconds: number;

  @Logger('throttle')
  protected Log: Log;

  private readonly secret = randomBytes(32);
  private readonly tables = new Map<string, KeyedBackoff>();
  /** In the order the windows opened. */
  private readonly windows = new Map<string, { count: number; readonly resetAt: number }>();
  private increments = 0;

  public async attempt(flow: string, gates: readonly ThrottleGate[], counted: readonly string[], nowMs: number): Promise<KeyedBackoffVerdict> {
    const table = this.table(flow);
    // The flow's own attempt sweeps its full batch.
    for (const [other, t] of this.tables) if (other !== flow) t.sweep(nowMs, OTHER_FLOW_SWEEP_BATCH);
    return table.attempt(
      gates.map((g) => this.gate(g)),
      counted.map((id) => this.rowKey(id)),
      nowMs,
    );
  }

  /** A full table refuses only `attempt`. */
  public async peek(flow: string, gates: readonly ThrottleGate[], nowMs: number): Promise<ThrottlePeekVerdict> {
    const table = this.table(flow);
    const keyed = gates.map((g) => this.gate(g));
    const verdict = table.peek(keyed, nowMs);
    return verdict.allowed ? { allowed: true, clean: keyed.every(({ key }) => table.row(key, nowMs) === undefined) } : verdict;
  }

  public async succeed(flow: string, lower: readonly ThrottleLower[], clear: readonly string[], _nowMs: number): Promise<void> {
    const table = this.table(flow);
    for (const { targets, by } of lower) this.lower(table, targets, by);
    table.release();
    for (const id of clear) table.delete(this.rowKey(id));
  }

  public async increment(key: string, windowSeconds: number): Promise<ThrottleWindow> {
    const now = Date.now();
    if (++this.increments % MemoryThrottleStore.SWEEP_INTERVAL === 0) {
      for (const [id, { resetAt }] of this.windows) if (resetAt <= now) this.windows.delete(id);
    }

    const id = this.rowKey(key);
    let window = this.windows.get(id);
    if (!window || window.resetAt <= now) {
      this.windows.delete(id);
      if (this.windows.size >= this.MaxRows) this.forgetOldestWindow();
      window = { count: 0, resetAt: now + windowSeconds * 1000 };
      this.windows.set(id, window);
    }
    window.count++;
    return { ...window };
  }

  /** What the tables hold instead of `id`. */
  public rowKey(id: string): string {
    return hmacSha256(this.secret, id, 'base64url');
  }

  /** The flow's table, made on its first use (tests, diagnostics). Its keys are `rowKey(id)`. */
  public table(flow: string): KeyedBackoff {
    let table = this.tables.get(flow);
    if (!table) this.tables.set(flow, (table = this.createTable(flow)));
    return table;
  }

  protected createTable(flow: string): KeyedBackoff {
    return new KeyedBackoff({ maxRows: this.MaxRows, resetAfterMs: this.ResetAfterSeconds * 1000, onFull: () => this.reportFull(flow) });
  }

  /** Once per full episode of a flow's table; names no key. */
  protected reportFull(flow: string): void {
    this.Log.warn({ maxRows: this.MaxRows, flow }, 'MemoryThrottleStore: all ${maxRows} ${flow} rows delay someone; ${flow} attempts that need a new row are refused until one frees (throttle.maxRows)');
  }

  // Not a refusal, as in a flow's table: every new client would get a 429 until the first window ends.
  private forgetOldestWindow(): void {
    const [oldest] = this.windows.keys();
    this.windows.delete(oldest);
    this.Log.warnOnce('windows-full', { maxRows: this.MaxRows }, 'MemoryThrottleStore: ${maxRows} request windows are open; the oldest is forgotten for each new one (throttle.maxRows)');
  }

  private gate({ id, backoff }: ThrottleGate): KeyedBackoffGate {
    return { key: this.rowKey(id), backoff };
  }

  /** Takes off a target only the `by` rows whose run began after the target's: older ones counted attempts it never saw. */
  private lower(table: KeyedBackoff, targets: readonly ThrottleGate[], by: readonly string[]): void {
    const spent: Readonly<KeyedBackoffRow>[] = [];
    for (const id of by) {
      const key = this.rowKey(id);
      // Without expiry: a stale row still holds attempts its target counted.
      const row = table.row(key);
      if (row) spent.push(row);
      table.delete(key);
    }
    for (const { id, backoff } of targets) {
      const key = this.rowKey(id);
      const row = table.row(key);
      if (!row) continue;
      // Several `by` rows of one success counted the same attempts, so the largest is taken, never the sum.
      table.lower(
        key,
        spent.reduce((n, s) => (s.run > row.run ? Math.max(n, s.attempts) : n), 0),
        backoff,
      );
    }
  }
}
