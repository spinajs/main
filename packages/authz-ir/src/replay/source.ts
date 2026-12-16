import { AuthzConfigError } from '@spinajs/authz';
import type { ReplayRead, ResourceType } from '@spinajs/authz';

import { objectLabel, subjectLabel } from '../eval/check.js';
import type { TupleSource } from '../eval/evaluator.js';
import type { ObjectRef, PolicyIR, RelationDef, RelationName, TupleSubjectRef, TypeDef, TypeName } from '../ir.js';
import type { CurrentItem, HistoryContributor, HistoryEdge } from './contributor.js';
import { StoreUnreadable, TupleSourceGap } from './gap.js';
import type { KeyState, KeyStateFunctions, ReplayChange, ReplayHistoryView } from './ports.js';

interface Candidate<T> {
  image: unknown;
  carrier: T;
}

interface Resolved<T> {
  /** The keys live at T: their subject, and what the read yields for them. */
  present: Array<{ subject: TupleSubjectRef; carrier: T }>;
  gaps: ReplayRead[];
}

type KnownState = Extract<KeyState, { known: true }>;

interface ReadOf {
  readonly object: ObjectRef;
  readonly relation: RelationName;
}

const sameSubject = (a: TupleSubjectRef, b: TupleSubjectRef): boolean => a.type === b.type && a.id === b.id && a.relation === b.relation;

function* edgesOf(changes: Iterable<ReplayChange>, decode: (change: ReplayChange) => readonly HistoryEdge[]): Iterable<HistoryEdge> {
  for (const change of changes) yield* decode(change);
}

/**
 * The relationships as they were at `at`, rebuilt per key from current rows and the changelog. A read whose history is
 * incomplete for any candidate key throws `TupleSourceGap` with the subjects it could establish; `reads` records every
 * key resolved and where its state came from.
 */
export class HistoricalTupleSource implements TupleSource {
  readonly reads: ReplayRead[] = [];
  private readonly covered = new Set<string>();

  constructor(
    private readonly ir: PolicyIR,
    private readonly at: Date,
    private readonly contributors: readonly HistoryContributor[],
    private readonly history: ReplayHistoryView,
    private readonly keyState: KeyStateFunctions,
    /** The instant liveness is judged at (`subjectAt`): the decision's `env.now`, which may precede the state's `at`. */
    private readonly liveAt: Date = at,
  ) {
    const unscanned = contributors.find((c) => !history.kinds.includes(c.kind));
    if (unscanned !== undefined) throw new AuthzConfigError(`HistoricalTupleSource: the history was loaded without the ${unscanned.kind} changes a contributor reads`);
  }

  async *read(object: ObjectRef, relation: RelationName): AsyncIterable<TupleSubjectRef> {
    for (const s of await this.subjects(object, relation, this.relationDef(object.type, relation))) yield s;
  }

  async *reverse(subject: TupleSubjectRef, relation: RelationName, objectType: TypeName): AsyncIterable<ObjectRef> {
    const label = `${objectType}#${relation}@${subjectLabel(subject)}`;
    const { c, source } = this.served(this.relationDef(objectType, relation), label);
    const parts = c.parts?.(objectType, relation, source);
    if (parts?.length === 0) this.partless(c, label);
    if (parts !== undefined) {
      const u = await this.union(
        parts.map((p) => async () => {
          const out: ObjectRef[] = [];
          for await (const o of this.reverse(subject, p, objectType)) out.push(o);
          return out;
        }),
        () => [],
      );
      if (u.gaps.length > 0) throw new TupleSourceGap([], u.gaps);
      for (const o of u.found) yield o;
      return;
    }
    const r = await this.resolve(
      c,
      label,
      source,
      () => c.currentReverse(subject, relation, objectType, source),
      (e) => (e.relation === relation && e.object.type === objectType && sameSubject(e.subject, subject) ? e.object : undefined),
      c.coverageType({ type: objectType, id: '*' }),
      // A key that points at another subject now (a moved column) is not absent: read its row where it points.
      (missing) => this.currentImages(c, relation, source, missing),
    );
    const objects = r.present.filter((p) => sameSubject(p.subject, subject)).map((p) => p.carrier);
    if (r.gaps.length > 0) throw new TupleSourceGap([], r.gaps);
    for (const o of objects) yield o;
  }

  async column(model: string, column: string, object: ObjectRef): Promise<ObjectRef | undefined> {
    const found = Object.entries(this.typeDef(object.type)?.relations ?? {}).find(([, d]) => d.source.kind === 'column' && d.source.model === model && d.source.column === column);
    const subjects = await this.subjects(object, found?.[0] ?? `${model}.${column}`, found?.[1]);
    return subjects.length === 0 ? undefined : { type: subjects[0].type, id: subjects[0].id };
  }

  private async subjects(object: ObjectRef, relation: RelationName, def: RelationDef | undefined): Promise<TupleSubjectRef[]> {
    const label = `${objectLabel(object)}#${relation}`;
    const { c, source } = this.served(def, label);
    const derived = this.derive(c, object, relation, source, label);
    if (derived !== undefined) return derived;
    const parts = c.parts?.(object.type, relation, source);
    if (parts?.length === 0) this.partless(c, label);
    if (parts !== undefined) {
      const u = await this.union(
        parts.map((p) => () => this.subjects(object, p, this.relationDef(object.type, p))),
        (e) => e.known,
      );
      if (u.gaps.length > 0) throw new TupleSourceGap(u.found, u.gaps);
      return u.found;
    }
    const looked = (e: HistoryEdge): boolean => c.covers?.(e, object) ?? (e.object.type === object.type && e.object.id === object.id);
    const match = (e: HistoryEdge): TupleSubjectRef | undefined => (e.relation === relation && looked(e) ? e.subject : undefined);
    const r = await this.resolve(
      c,
      label,
      source,
      () => c.current(object, relation, source),
      match,
      c.coverageType(object),
      // A row that moved keeps its key: a key this read no longer finds is read where its last logged change left it.
      (missing) => this.currentImages(c, relation, source, this.lastPlaces(c, missing.keys(), looked)),
      { object, relation },
    );
    const known = r.present.map((p) => p.subject);
    if (r.gaps.length > 0) throw new TupleSourceGap(known, r.gaps);
    return known;
  }

  /** Every part read in turn; a part's gap keeps what that part established, and makes the union partial. */
  private async union<T>(parts: ReadonlyArray<() => Promise<T[]>>, partial: (e: TupleSourceGap) => readonly T[]): Promise<{ found: T[]; gaps: ReplayRead[] }> {
    const out = { found: [] as T[], gaps: [] as ReplayRead[] };
    for (const read of parts) {
      try {
        out.found.push(...(await read()));
      } catch (e) {
        if (!(e instanceof TupleSourceGap)) throw e;
        out.found.push(...partial(e));
        out.gaps.push(...e.gaps);
      }
    }
    return out;
  }

  private typeDef(type: TypeName): TypeDef | undefined {
    return Object.entries(this.ir.types).find(([t]) => t === type)?.[1];
  }

  private relationDef(type: TypeName, relation: RelationName): RelationDef | undefined {
    return Object.entries(this.typeDef(type)?.relations ?? {}).find(([r]) => r === relation)?.[1];
  }

  private served(def: RelationDef | undefined, label: string): { c: HistoryContributor; source: RelationDef['source'] } {
    const c = def === undefined ? undefined : this.contributors.find((x) => x.serves(def.source));
    if (c !== undefined && def !== undefined) return { c, source: def.source };
    const reason = `no history contributor serves ${label}`;
    this.reads.push({ key: label, origin: 'gap', reason });
    throw new TupleSourceGap([], [{ key: label, origin: 'gap', reason }]);
  }

  private partless(c: HistoryContributor, label: string): never {
    const read: ReplayRead = { kind: c.kind, key: label, origin: 'gap', reason: `${label} has no parts to be rebuilt from` };
    this.reads.push(read);
    throw new TupleSourceGap([], [read]);
  }

  /** What the contributor derives from the object's id, read before the history: a ref it cannot read is a gap. */
  private derive(c: HistoryContributor, object: ObjectRef, relation: RelationName, source: RelationDef['source'], label: string): TupleSubjectRef[] | undefined {
    let subjects: readonly TupleSubjectRef[] | undefined;
    try {
      subjects = c.derived?.(object, relation, source);
    } catch (e) {
      if (!(e instanceof StoreUnreadable)) throw e;
      const read: ReplayRead = { kind: c.kind, key: label, origin: 'gap', reason: e.message };
      this.reads.push(read);
      throw new TupleSourceGap([], [read]);
    }
    if (subjects === undefined) return undefined;
    this.reads.push({ kind: c.kind, key: label, origin: 'current' });
    return [...subjects];
  }

  /** Current rows, then the tail of the scan, then each key's head, its change before T and the coverage, in that order. */
  private async resolve<T>(c: HistoryContributor, label: string, source: RelationDef['source'], current: () => Promise<CurrentItem<T>[]>, match: (e: HistoryEdge) => T | undefined, type: ResourceType | undefined, elsewhere?: (missing: ReadonlyMap<string, T>) => Promise<ReadonlyMap<string, unknown>>, read?: ReadOf): Promise<Resolved<T>> {
    const slot = `${c.kind}\u0000${type ?? ''}`;
    if (!this.covered.has(slot)) {
      // Also read before the store: a kind no boot covered may have no table (a memory store with the contributor
      // registered). Coverage only moves forward, so an early gap stands; the read after the history still decides.
      const early = (await this.coverage(c, type)).uncovered;
      if (early !== undefined) return this.uncoveredRead(c, label, type, early);
      this.covered.add(slot);
    }
    for (let attempt = 0; ; attempt++) {
      const now = await current();
      await this.history.catchUp();
      const candidates = new Map<string, Candidate<T>>();
      let undecodable: string | undefined;
      const decode = (ch: ReplayChange): readonly HistoryEdge[] => {
        try {
          return c.edges(ch);
        } catch (e) {
          if (!(e instanceof StoreUnreadable)) throw e;
          undecodable ??= `${c.kind} change seq ${ch.seq} cannot be decoded: ${e.message}`;
          return [];
        }
      };
      for (const e of edgesOf(this.history.changesOf(c.kind), decode)) {
        const carrier = match(e);
        if (carrier !== undefined && !candidates.has(e.key)) candidates.set(e.key, { image: undefined, carrier });
      }
      // A change whose edges are unknown may have touched any key of this read.
      if (undecodable !== undefined) return this.gapRead({ kind: c.kind, key: label, origin: 'gap', reason: undecodable });
      for (const item of now) candidates.set(item.key, { image: item.image, carrier: item.subject });
      if (elsewhere !== undefined) await this.fillElsewhere(c, candidates, new Set(now.map((i) => i.key)), elsewhere);
      const keys = [...candidates.keys()];
      const heads = await this.history.headOf(c.kind, keys);
      const befores = await this.history.beforeOf(c.kind, keys);
      const { since, uncovered } = await this.coverage(c, type);
      if (uncovered !== undefined) return this.uncoveredRead(c, label, type, uncovered);
      const moved = keys.filter((k) => {
        const head = heads.get(k);
        const after = this.history.afterFor(c.kind, k);
        return head !== undefined && head.seq > Math.max(after.at(-1)?.seq ?? -Infinity, befores.get(k)?.seq ?? -Infinity);
      });
      if (moved.length > 0 && attempt === 0) continue;
      return this.settle(c, source, candidates, befores, since, new Set(moved), read);
    }
  }

  private async coverage(c: HistoryContributor, type: ResourceType | undefined): Promise<{ since: Date | undefined; uncovered: string | undefined }> {
    // Before `since`: a boot that restarts the type writes its new fingerprint and its new `since` in one statement.
    const distrusted = await c.coverageGap?.(type);
    const since = await this.history.since(c.kind, type);
    return { since, uncovered: distrusted ?? this.keyState.coverageGap(this.at, c.kind, since, this.history.window) };
  }

  private uncoveredRead<T>(c: HistoryContributor, label: string, type: ResourceType | undefined, reason: string): Resolved<T> {
    return this.gapRead({ kind: c.kind, key: type === undefined ? label : `${c.kind}:${type}`, origin: 'gap', reason });
  }

  private gapRead<T>(read: ReplayRead): Resolved<T> {
    this.reads.push(read);
    return { present: [], gaps: [read] };
  }

  private async fillElsewhere<T>(c: HistoryContributor, candidates: ReadonlyMap<string, Candidate<T>>, current: ReadonlySet<string>, elsewhere: (missing: ReadonlyMap<string, T>) => Promise<ReadonlyMap<string, unknown>>): Promise<void> {
    const missing = new Map([...candidates].filter(([k]) => !current.has(k)).map(([k, cand]): [string, T] => [k, cand.carrier]));
    if (missing.size === 0) return;
    this.history.reserve(c.kind, [...missing.keys()]);
    const images = await elsewhere(missing);
    for (const [k, cand] of candidates) if (images.has(k)) cand.image = images.get(k);
  }

  /** Current images of the keys, one read per object: a contributor reads current rows per object. */
  private async currentImages(c: HistoryContributor, relation: RelationName, source: RelationDef['source'], placed: Iterable<readonly [string, ObjectRef]>): Promise<Map<string, unknown>> {
    const byObject = new Map<string, { object: ObjectRef; keys: Set<string> }>();
    for (const [key, object] of placed) {
      const group = byObject.get(objectLabel(object)) ?? { object, keys: new Set<string>() };
      group.keys.add(key);
      byObject.set(objectLabel(object), group);
    }
    const images = new Map<string, unknown>();
    for (const { object, keys } of byObject.values()) for (const i of await c.current(object, relation, source)) if (keys.has(i.key)) images.set(i.key, i.image);
    return images;
  }

  /** The objects each key's last logged change names that this read's own `current` did not look at. */
  private *lastPlaces(c: HistoryContributor, keys: Iterable<string>, looked: (e: HistoryEdge) => boolean): Iterable<readonly [string, ObjectRef]> {
    for (const key of keys) {
      const last = this.history.afterFor(c.kind, key).at(-1);
      // The scan of this attempt decoded every change of the key, so `edges` does not throw here.
      if (last !== undefined) for (const e of c.edges(last)) if (!looked(e)) yield [key, e.object];
    }
  }

  private settle<T>(c: HistoryContributor, source: RelationDef['source'], candidates: ReadonlyMap<string, Candidate<T>>, befores: ReadonlyMap<string, ReplayChange>, since: Date | undefined, moved: ReadonlySet<string>, read: ReadOf | undefined): Resolved<T> {
    const out: Resolved<T> = { present: [], gaps: [] };
    // By key, so a replay walks subjects in the same order whatever the order of the writes that led to them.
    for (const [key, cand] of [...candidates].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
      const state = moved.has(key) ? ({ known: false, reason: `${c.kind} ${key} changed during the replay` } as const) : this.stateOf(c, source, key, cand.image, befores.get(key), since);
      const live = state.known ? this.live(c, key, state, read) : state;
      if (!live.known) {
        const read: ReplayRead = { kind: c.kind, key, origin: 'gap', reason: live.reason };
        this.reads.push(read);
        out.gaps.push(read);
        continue;
      }
      this.reads.push({ kind: c.kind, key, origin: live.origin, ...(live.seq === undefined ? {} : { seq: live.seq }) });
      if (live.subject !== undefined) out.present.push({ subject: live.subject, carrier: cand.carrier });
    }
    return out;
  }

  /** A known state with its subject live at T; an image the contributor cannot decode is a gap, never an absent key. */
  private live(c: HistoryContributor, key: string, state: KnownState, read: ReadOf | undefined): (KnownState & { subject?: TupleSubjectRef }) | { known: false; reason: string } {
    if (state.value === undefined) return state;
    try {
      return { ...state, subject: c.subjectAt(state.value, this.liveAt, read) };
    } catch (e) {
      if (!(e instanceof StoreUnreadable)) throw e;
      return { known: false, reason: `${c.kind} ${key} cannot be decoded: ${e.message}` };
    }
  }

  /**
   * The window is checked on the key's last change before T as logged: a projection that drops it (another column of a
   * shared key) would also hide the window from the changes of this item it covers.
   */
  private stateOf(c: HistoryContributor, source: RelationDef['source'], key: string, current: unknown, before: ReplayChange | undefined, since: Date | undefined): KeyState {
    const w = this.history.window;
    if (before !== undefined && before.at.getTime() >= this.at.getTime() - w.beforeMs && before.at.getTime() <= this.at.getTime() + w.afterMs) {
      return { known: false, reason: `change seq ${before.seq} at ${before.at.toISOString()} is within the ambiguity window of the decision` };
    }
    const project = (ch: ReplayChange | undefined): ReplayChange | undefined => (ch === undefined || c.project === undefined ? ch : c.project(ch, source));
    const after = this.history
      .afterFor(c.kind, key)
      .map(project)
      .filter((ch): ch is ReplayChange => ch !== undefined);
    return this.keyState.stateAt(this.at, { kind: c.kind, current, after, before: project(before), since, window: w, precisionMs: c.precisionMs ?? this.history.precisionMs });
  }
}
