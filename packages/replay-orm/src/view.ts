import { Exception, NotSupported } from '@spinajs/exceptions';
import { ReplayBudgetExceeded, ReplayHistory, coverageGap, sameImage, stateAt } from '@spinajs/replay';
import type { KeyState, ReplayBudget, ReplayChange, ReplayMissing, ReplayWindow, RowImage, StateView } from '@spinajs/replay';

import type { HistoryChangeReader } from './reader.js';

const LIMITS = ['maxChanges', 'maxKeys'] as const;
type Limit = (typeof LIMITS)[number];

interface Candidates {
  readonly keys: readonly string[];
  readonly current: ReadonlyMap<string, RowImage>;
}

const byKey = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const matches = (image: RowImage | null, where: RowImage): boolean => image !== null && Object.entries(where).every(([column, value]) => column in image && sameImage(image[column], value));
const unknownKeys = (keys: readonly string[], reason: string): ReadonlyMap<string, KeyState> => new Map(keys.map((k): [string, KeyState] => [k, { known: false, reason }]));

/**
 * The message of the two refusals tenancy answers a read it cannot confine with: no tenant scope, or a tenant scope
 * that does not confine such a read (a read without a model, a history read). Any other error is rethrown.
 * `TenantRequired` is `@spinajs/tenancy`'s, which this package does not depend on, so it is known by its name.
 */
function refusal(e: unknown): string {
  if (e instanceof NotSupported || (e instanceof Exception && e.name === 'TenantRequired')) return e.message;
  throw e;
}

/**
 * The registered entities at one instant, rebuilt from their current rows and their row history. An entity is scanned
 * at its first read, and one budget holds for every entity the view reads.
 */
export class HistoryStateView implements StateView {
  private readonly histories = new Map<string, Promise<ReplayHistory>>();
  private readonly loaded: ReplayHistory[] = [];
  private readonly turns = new Map<string, Promise<unknown>>();

  constructor(
    private readonly reader: HistoryChangeReader,
    readonly at: Date,
    private readonly window: ReplayWindow,
    private readonly budget: ReplayBudget,
    private readonly signal: AbortSignal,
  ) {}

  keys(entity: string, ids: readonly string[]): Promise<ReadonlyMap<string, KeyState>> {
    return this.inTurn(entity, () => this.readKeys(entity, [...new Set(ids)]));
  }

  select(entity: string, where: RowImage): Promise<{ rows: readonly RowImage[]; gaps: readonly ReplayMissing[] }> {
    return this.inTurn(entity, () => this.readRows(entity, where));
  }

  /**
   * Runs the reads of one entity one after another, so a replayer may start them together. One history runs one pass
   * at a time, its hold-back lasts from a pass to the head check after it, which another read's pass would cut short,
   * and two first reads would scan the entity twice. Each entity has a history of its own, so reads of two entities
   * never meet. The replay's signal aborts when the replay ends: a read still queued then must not reach the database.
   */
  private inTurn<T>(entity: string, read: () => Promise<T>): Promise<T> {
    const turn = (this.turns.get(entity) ?? Promise.resolve()).then(() => {
      this.signal.throwIfAborted();
      return read();
    });
    this.turns.set(
      entity,
      turn.catch(() => undefined),
    );
    return turn;
  }

  private async readKeys(entity: string, keys: readonly string[]): Promise<ReadonlyMap<string, KeyState>> {
    const history = await this.readableHistoryOf(entity);
    if (typeof history === 'string') return unknownKeys(keys, history);
    const states = await this.settle(entity, history, async () => {
      const current = await this.reader.current(entity, keys);
      await this.spend(() => history.catchUp());
      return { keys, current };
    });
    return typeof states === 'string' ? unknownKeys(keys, states) : states;
  }

  private async readRows(entity: string, where: RowImage): Promise<{ rows: readonly RowImage[]; gaps: readonly ReplayMissing[] }> {
    const history = await this.readableHistoryOf(entity);
    if (typeof history === 'string') return { rows: [], gaps: [{ input: entity, reason: history }] };
    const states = await this.settle(entity, history, () => this.candidates(entity, where, history));
    if (typeof states === 'string') return { rows: [], gaps: [{ input: entity, reason: states }] };
    const rows: RowImage[] = [];
    const gaps: ReplayMissing[] = [];
    for (const [key, state] of states) {
      if (!state.known) gaps.push({ input: entity, key, reason: state.reason });
      else if (state.value !== undefined && matches(state.value, where)) rows.push(state.value);
    }
    return { rows, gaps };
  }

  /**
   * The rows that match now, and the keys of every scanned change whose image matched before or after it. A change
   * without an image (a forgotten row) may have matched: its key is a candidate, which `stateOf` answers as a gap.
   */
  private async candidates(entity: string, where: RowImage, history: ReplayHistory): Promise<Candidates> {
    const now = await this.reader.currentWhere(entity, where, this.budget.maxKeys + 1);
    if (now.size > this.budget.maxKeys) throw new ReplayBudgetExceeded('maxKeys', this.spent('maxKeys') + now.size);
    await this.spend(() => history.catchUp());
    const earlier = new Set<string>();
    for (const c of history.changesOf(entity)) if (!now.has(c.key) && (c.image === null || matches(c.image, where) || matches(c.before, where))) earlier.add(c.key);
    const rest = await this.reader.current(entity, [...earlier]);
    return { keys: [...now.keys(), ...earlier], current: new Map([...now, ...rest]) };
  }

  /**
   * The read order of the race rule: current rows and the scan's tail (`gather`), each key's head, its last change at or
   * before T, the coverage. A key whose head is newer than all the scan and that lookup hold was written while the
   * replay read: it is read once more, then it is a gap. So is a key the pass may have read in part: one pass is
   * several statements, each seeing what is committed at its own moment, so it can show a later change of a key and
   * skip an earlier one whose transaction was still open. A change at or below the key's head of the attempt before
   * was committed before this pass began, with every change of the key below it. A string answers for the whole
   * entity: its current rows cannot be read here, or its coverage was lost while it was read.
   */
  private async settle(entity: string, history: ReplayHistory, gather: () => Promise<Candidates>): Promise<ReadonlyMap<string, KeyState> | string> {
    let committed: ReadonlyMap<string, ReplayChange> = new Map();
    for (let attempt = 0; ; attempt++) {
      const scanned = history.changes;
      let gathered: Candidates;
      try {
        gathered = await gather();
      } catch (e) {
        return `the current ${entity} rows cannot be read: ${refusal(e)}`;
      }
      const { keys, current } = gathered;
      const heads = await this.spend(() => history.headOf(entity, keys));
      const befores = await this.spend(() => history.beforeOf(entity, keys));
      const since = await history.since(entity);
      const uncovered = coverageGap(this.at, entity, since, this.window);
      if (uncovered !== undefined) return uncovered;
      const grew = history.changes > scanned;
      const top = (k: string): number => history.afterFor(entity, k).at(-1)?.seq ?? -Infinity;
      const ahead = (k: string): boolean => (heads.get(k)?.seq ?? -Infinity) > Math.max(top(k), befores.get(k)?.seq ?? -Infinity);
      const partial = (k: string): boolean => grew && top(k) > (committed.get(k)?.seq ?? -Infinity);
      const moved = new Set(keys.filter((k) => ahead(k) || partial(k)));
      if (moved.size > 0 && attempt === 0) {
        committed = heads;
        continue;
      }
      const state = (k: string): KeyState => (moved.has(k) ? { known: false, reason: `${entity} ${k} changed during the replay` } : this.stateOf(entity, k, current.get(k), befores.get(k), since, history));
      return new Map([...keys].sort(byKey).map((k): [string, KeyState] => [k, state(k)]));
    }
  }

  private stateOf(entity: string, key: string, current: RowImage | undefined, before: ReplayChange | undefined, since: Date | undefined, history: ReplayHistory): KeyState {
    const after = history.afterFor(entity, key);
    const redacted = [before, ...after].find((c) => c?.image === null);
    if (redacted !== undefined) return { known: false, reason: `${entity} ${key} is forgotten: change seq ${redacted.seq} is redacted` };
    return stateAt(this.at, { entity, current, after, before, since, window: this.window });
  }

  private async readableHistoryOf(entity: string): Promise<ReplayHistory | string> {
    try {
      return await this.historyOf(entity);
    } catch (e) {
      return `the ${entity} history cannot be read: ${refusal(e)}`;
    }
  }

  /** Coverage is read before anything else of an entity, so an uncovered one is answered without being scanned. */
  private async historyOf(entity: string): Promise<ReplayHistory | string> {
    const known = this.histories.get(entity);
    if (known !== undefined) return known;
    const uncovered = coverageGap(this.at, entity, await this.reader.coveredSince(entity), this.window);
    if (uncovered !== undefined) return uncovered;
    const history = this.load(entity);
    this.histories.set(entity, history);
    return history;
  }

  private async load(entity: string): Promise<ReplayHistory> {
    // First reads of other entities running beside this one may have spent past the budget before their own check; a
    // negative limit is a RangeError of ReplayHistory, where 0 stops at the first change with the total as its count.
    const left = (limit: Limit): number => Math.max(0, this.budget[limit] - this.spent(limit));
    const limits = { maxChanges: left('maxChanges'), maxKeys: left('maxKeys'), window: this.window };
    try {
      const history = await ReplayHistory.load(this.reader, this.at, [entity], limits, this.signal);
      this.loaded.push(history);
      return history;
    } catch (e) {
      throw e instanceof ReplayBudgetExceeded ? new ReplayBudgetExceeded(e.limit, e.count + this.spent(e.limit)) : e;
    }
  }

  /** One read of a loaded history, under the budget of the whole view. */
  private async spend<T>(read: () => Promise<T>): Promise<T> {
    let out: T;
    try {
      out = await read();
    } catch (e) {
      throw e instanceof ReplayBudgetExceeded ? this.over(e.limit) : e;
    }
    const over = LIMITS.find((limit) => this.spent(limit) > this.budget[limit]);
    if (over !== undefined) throw this.over(over);
    return out;
  }

  private over(limit: Limit): ReplayBudgetExceeded {
    return new ReplayBudgetExceeded(limit, this.spent(limit));
  }

  private spent(limit: Limit): number {
    return this.loaded.reduce((n, h) => n + (limit === 'maxChanges' ? h.changes : h.keys), 0);
  }
}
