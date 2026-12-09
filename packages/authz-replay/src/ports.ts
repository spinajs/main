import { AuthzConfigError } from '@spinajs/authz';
import type { ChangeKind, ResourceType } from '@spinajs/authz';
import type { KeyInput, KeyState, KeyStateFunctions, ReplayChange, ReplayHistoryPorts, ReplayHistoryView, ReplayWindow } from '@spinajs/authz-ir';
import { ReplayHistory as RowHistory, coverageGap, sameImage, stateAt } from '@spinajs/replay';
import type { ChangeReader, ReplayChange as RowChange } from '@spinajs/replay';

import type { KindLayout, StreamRow } from './layout.js';

type Layouts = ReadonlyMap<ChangeKind, KindLayout>;

function layoutOf(layouts: Layouts, kind: ChangeKind): KindLayout {
  const layout = layouts.get(kind);
  if (layout === undefined) throw new AuthzConfigError(`authz-replay: no row part says where the ${kind} kind is kept`);
  return layout;
}

function rowOf(layout: KindLayout, key: string): StreamRow {
  const row = layout.rowOf(key);
  if (row === undefined) throw new AuthzConfigError(`authz-replay: the ${layout.kind} layout names no row for the key ${JSON.stringify(key)}`);
  return row;
}

// The kind stands in for the entity so that a reason reads as lane L's: "the tuple history starts at ...".
const rowChangeOf = (kind: ChangeKind, c: ReplayChange): RowChange<unknown> => ({ entity: kind, key: c.key, op: c.op, image: c.payload, before: c.before, at: c.at, seq: c.seq, traceId: c.traceId });

const authzChangeOf = (kind: ChangeKind, layout: KindLayout, c: RowChange): ReplayChange => ({ seq: c.seq, at: c.at, kind, op: c.op, key: layout.keyOf(c.entity, c.key), payload: c.image, before: c.before, traceId: c.traceId });

/** The key-state port of `@spinajs/authz-ir`, answered by `@spinajs/replay`. */
export const rowKeyState: KeyStateFunctions = {
  stateAt: (t: Date, k: KeyInput): KeyState => {
    const { kind, after, before, ...rest } = k;
    return stateAt<unknown>(t, { ...rest, entity: kind, after: after.map((c) => rowChangeOf(kind, c)), ...(before === undefined ? {} : { before: rowChangeOf(kind, before) }) });
  },
  coverageGap,
  sameImage,
};

/** The history view of `@spinajs/authz-ir` over the scan of `@spinajs/replay`: kinds and replay keys outside, tables and row ids inside. */
class TrailHistoryView implements ReplayHistoryView {
  constructor(
    private readonly rows: RowHistory,
    private readonly layouts: Layouts,
    readonly kinds: readonly ChangeKind[],
    // The tables each kind was scanned from. A layout may name more at a later read (a model registered since the
    // load); none of their changes was scanned, so they are refused, never read as unchanged.
    private readonly scanned: ReadonlyMap<ChangeKind, readonly string[]>,
  ) {}

  get at(): Date {
    return this.rows.at;
  }

  get window(): ReplayWindow {
    return this.rows.window;
  }

  get precisionMs(): number {
    return this.rows.precisionMs;
  }

  get changes(): number {
    return this.rows.changes;
  }

  get keys(): number {
    return this.rows.keys;
  }

  afterFor(kind: ChangeKind, key: string): readonly ReplayChange[] {
    const layout = layoutOf(this.layouts, kind);
    const row = this.scannedRow(kind, key);
    return this.rows.afterFor(row.entity, row.id).map((c) => authzChangeOf(kind, layout, c));
  }

  *changesOf(kind: ChangeKind): Iterable<ReplayChange> {
    const layout = layoutOf(this.layouts, kind);
    // One table after the other: seq orders the changes of one table only.
    for (const entity of this.entitiesOf(kind)) for (const c of this.rows.changesOf(entity)) yield authzChangeOf(kind, layout, c);
  }

  catchUp(): Promise<void> {
    return this.rows.catchUp();
  }

  beforeOf(kind: ChangeKind, keys: readonly string[]): Promise<ReadonlyMap<string, ReplayChange>> {
    return this.read(kind, keys, (entity, ids) => this.rows.beforeOf(entity, ids));
  }

  /** @throws ReplayBudgetExceeded past `maxKeys`, before anything is read */
  headOf(kind: ChangeKind, keys: readonly string[]): Promise<ReadonlyMap<string, ReplayChange>> {
    this.reserve(kind, keys);
    return this.read(kind, keys, (entity, ids) => this.rows.headOf(entity, ids));
  }

  reserve(kind: ChangeKind, keys: readonly string[]): void {
    for (const [entity, ids] of this.byEntity(kind, keys)) this.rows.reserve(entity, ids);
  }

  async since(kind: ChangeKind, type?: ResourceType): Promise<Date | undefined> {
    let latest: Date | undefined;
    for (const entity of layoutOf(this.layouts, kind).coverageOf(type)) {
      const since = await this.rows.since(entity);
      // Covered only where every table the read reaches is, from the latest start on.
      if (since === undefined) return undefined;
      if (latest === undefined || since.getTime() > latest.getTime()) latest = since;
    }
    return latest;
  }

  private async read(kind: ChangeKind, keys: readonly string[], latest: (entity: string, ids: readonly string[]) => Promise<ReadonlyMap<string, RowChange>>): Promise<ReadonlyMap<string, ReplayChange>> {
    const layout = layoutOf(this.layouts, kind);
    const out = new Map<string, ReplayChange>();
    for (const [entity, ids] of this.byEntity(kind, keys)) {
      for (const [id, c] of await latest(entity, ids)) out.set(layout.keyOf(entity, id), authzChangeOf(kind, layout, c));
    }
    return out;
  }

  private byEntity(kind: ChangeKind, keys: readonly string[]): ReadonlyMap<string, string[]> {
    const out = new Map<string, string[]>();
    for (const key of keys) {
      const row = this.scannedRow(kind, key);
      const ids = out.get(row.entity) ?? [];
      ids.push(row.id);
      out.set(row.entity, ids);
    }
    return out;
  }

  private entitiesOf(kind: ChangeKind): readonly string[] {
    const entities = this.scanned.get(kind);
    if (entities === undefined) throw new AuthzConfigError(`authz-replay: the history was loaded without the ${kind} changes`);
    return entities;
  }

  private scannedRow(kind: ChangeKind, key: string): StreamRow {
    const row = rowOf(layoutOf(this.layouts, kind), key);
    if (!this.entitiesOf(kind).includes(row.entity)) throw new AuthzConfigError(`authz-replay: the ${kind} key ${JSON.stringify(key)} is a row of ${row.entity}, which was not scanned when the replay loaded its history`);
    return row;
  }
}

/** The history ports of `replayDecision` over row history: the scan of `@spinajs/replay` reads `reader`, one table at a time. */
export function trailReplay(reader: ChangeReader, layouts: Layouts): ReplayHistoryPorts {
  return {
    history: async (at, kinds, limits, signal) => {
      const scanned = new Map(kinds.map((kind): [ChangeKind, readonly string[]] => [kind, [...layoutOf(layouts, kind).entities()]]));
      const entities = [...new Set([...scanned.values()].flat())];
      return new TrailHistoryView(await RowHistory.load(reader, at, entities, limits, signal), layouts, kinds, scanned);
    },
    keyState: rowKeyState,
  };
}
