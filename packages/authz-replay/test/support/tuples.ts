import type { ResourceType } from '@spinajs/authz';
import { StoreUnreadable } from '@spinajs/authz-ir';
import type { CurrentItem, HistoryEdge, MemoryChangeLog, ObjectRef, RelationDef, ReplayChange, TupleSubjectRef } from '@spinajs/authz-ir';
import type { MemoryChangeReader } from '@spinajs/replay/testing';

import { RowContributors, oneEntity } from '../../src/index.js';
import type { KindLayout } from '../../src/index.js';

export type Tuple = { object: ObjectRef; relation: string; subject: TupleSubjectRef };

export const TUPLE_ENTITY = 'test_tuple';
export const tupleKey = (t: Tuple): string => `${t.object.type}:${t.object.id}#${t.relation}@${t.subject.type}:${t.subject.id}`;
export const editor = (user: string): Tuple => ({ object: { type: 'doc', id: 'd1' }, relation: 'editor', subject: { type: 'user', id: user } });

const isRef = (v: unknown): v is { type: string; id: string } => typeof v === 'object' && v !== null && 'type' in v && 'id' in v && typeof v.type === 'string' && typeof v.id === 'string';
const isTuple = (v: unknown): v is Tuple => typeof v === 'object' && v !== null && 'object' in v && 'relation' in v && 'subject' in v && isRef(v.object) && typeof v.relation === 'string' && isRef(v.subject);

/** A tuple store over a map; every write goes to lane L's changelog and to a row stream alike, at the instant given. */
export class Tuples extends RowContributors {
  readonly kind = 'tuple' as const;
  readonly layout: KindLayout = oneEntity('tuple', TUPLE_ENTITY);

  constructor(
    readonly log: MemoryChangeLog,
    readonly reader: MemoryChangeReader,
    readonly rows: Map<string, Tuple> = new Map(),
  ) {
    super();
  }

  serves(source: RelationDef['source']): boolean {
    return source.kind === 'tuples';
  }

  coverageType(): ResourceType | undefined {
    return undefined;
  }

  current(object: ObjectRef, relation: string): Promise<CurrentItem<TupleSubjectRef>[]> {
    const rows = [...this.rows].filter(([, t]) => t.relation === relation && t.object.type === object.type && t.object.id === object.id);
    return Promise.resolve(rows.map(([key, t]) => ({ key, image: t, subject: t.subject })));
  }

  currentReverse(subject: TupleSubjectRef, relation: string, objectType: string): Promise<CurrentItem<ObjectRef>[]> {
    const rows = [...this.rows].filter(([, t]) => t.relation === relation && t.object.type === objectType && t.subject.type === subject.type && t.subject.id === subject.id);
    return Promise.resolve(rows.map(([key, t]) => ({ key, image: t, subject: t.object })));
  }

  // A change without an image (a forgotten row) names no tuple: the read is a gap, never one tuple shorter.
  edges(c: ReplayChange): HistoryEdge[] {
    if (!isTuple(c.payload)) throw new StoreUnreadable(`tuple change seq ${c.seq} holds no tuple`);
    return [{ key: c.key, ...c.payload }];
  }

  subjectAt(image: unknown): TupleSubjectRef | undefined {
    return isTuple(image) ? image.subject : undefined;
  }

  async add(t: Tuple, at: Date): Promise<void> {
    this.rows.set(tupleKey(t), t);
    await this.log.append([{ kind: 'tuple', op: 'add', key: tupleKey(t), payload: t, at }]);
    this.reader.append([{ entity: TUPLE_ENTITY, op: 'add', key: tupleKey(t), image: t, at }]);
  }

  async remove(t: Tuple, at: Date): Promise<void> {
    this.rows.delete(tupleKey(t));
    await this.log.append([{ kind: 'tuple', op: 'remove', key: tupleKey(t), payload: t, at }]);
    this.reader.append([{ entity: TUPLE_ENTITY, op: 'remove', key: tupleKey(t), image: t, before: t, at }]);
  }
}
