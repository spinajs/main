import { StoreUnreadable } from '@spinajs/authz-ir';
import type { CurrentItem, HistoryEdge, ObjectRef, RelationDef, RelationName, ReplayChange, TupleSubjectRef, TypeName } from '@spinajs/authz-ir';
import { AUTHZ_REBAC_TUPLE_TABLE, TupleRecord, isSubjectSet, readTuple, subjectKey, tupleKey, tupleOf } from '@spinajs/authz-rebac';
import type { Tuple, TupleSubject } from '@spinajs/authz-rebac';
import { Injectable, Singleton } from '@spinajs/di';
import { historyOf } from '@spinajs/orm-history';
import { ReplayBudgetExceeded, replayLimits } from '@spinajs/replay';

import { AUTHZ_REPLAY_DOMAIN, RowContributors, oneEntity } from '../index.js';
import type { KindLayout } from '../index.js';

type RowImage = Readonly<Record<string, unknown>>;

// The subject of a current row whose image does not decode; nothing reads it, subjectAt makes the key a gap first.
const UNREADABLE: TupleSubjectRef = { type: '', id: '' };

const isRecord = (v: unknown): v is RowImage => typeof v === 'object' && v !== null && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === 'string';
const isTextOrNull = (v: unknown): v is string | null => v === null || typeof v === 'string';

const subjectRef = (s: TupleSubject): TupleSubjectRef => (isSubjectSet(s) ? { type: s.object.type, id: s.object.id ?? '', relation: s.relation } : { type: s.type, id: s.id });

const tupleSubject = (s: TupleSubjectRef): TupleSubject => (s.relation === undefined ? { type: s.type, id: s.id } : { object: { type: s.type, id: s.id }, relation: s.relation });

/** The tuple an image of an `authz_rebac_tuple` row holds, checked as a written one; undefined when it holds none. */
function tupleOfRow(image: unknown): Tuple | undefined {
  if (!isRecord(image)) return undefined;
  const { namespace, object_id, relation, subject_type, subject_id, subject_relation, caveat, caveat_context } = image;
  if (!isText(namespace) || !isText(object_id) || !isText(relation) || !isText(subject_type) || !isText(subject_id) || !isText(subject_relation) || !isTextOrNull(caveat) || !isTextOrNull(caveat_context)) return undefined;
  try {
    return readTuple(tupleOf({ namespace, object_id, relation, subject_type, subject_id, subject_relation, caveat, caveat_context }), AUTHZ_REBAC_TUPLE_TABLE);
  } catch {
    return undefined;
  }
}

const unreadable = (image: unknown, tuple: Tuple | undefined): boolean => image !== null && image !== undefined && tuple === undefined;

function requireTuple(image: unknown, what: string): Tuple {
  const t = tupleOfRow(image);
  if (t === undefined) throw new StoreUnreadable(`${what} holds no tuple`);
  return t;
}

/** The current rows matching `where`, encoded as the trail encodes a row; more than the key budget stops the replay. */
async function currentRows(where: RowImage): Promise<ReadonlyMap<string, RowImage>> {
  const { maxKeys } = replayLimits(AUTHZ_REPLAY_DOMAIN);
  const rows = await historyOf(TupleRecord).currentWhere(where, maxKeys + 1);
  if (rows.size > maxKeys) throw new ReplayBudgetExceeded('maxKeys', rows.size);
  return rows;
}

/**
 * Rebuilds the ReBAC relations of `authz_rebac_tuple` (kind `tuple`) at a decision's instant from the row history of
 * the table. A change belongs to its row's `tuple_key`, never to a tuple its image equals: the caveat is not part of
 * the key. Current rows and history images are both the trail's encoding of a row.
 */
@Singleton()
@Injectable(RowContributors)
export class TupleRowContributor extends RowContributors {
  readonly kind = 'tuple' as const;
  readonly layout: KindLayout = oneEntity('tuple', AUTHZ_REBAC_TUPLE_TABLE);

  serves(source: RelationDef['source']): boolean {
    return source.kind === 'tuples' && source.store === AUTHZ_REBAC_TUPLE_TABLE;
  }

  coverageType(): undefined {
    return undefined;
  }

  async current(object: ObjectRef, relation: RelationName): Promise<CurrentItem<TupleSubjectRef>[]> {
    const rows = await currentRows({ namespace: object.type, object_id: object.id, relation });
    return [...rows].map(([key, image]) => {
      const t = tupleOfRow(image);
      return { key, image, subject: t === undefined ? UNREADABLE : subjectRef(t.subject) };
    });
  }

  async currentReverse(subject: TupleSubjectRef, relation: RelationName, objectType: TypeName): Promise<CurrentItem<ObjectRef>[]> {
    const rows = await currentRows({ namespace: objectType, relation, subject_key: subjectKey(tupleSubject(subject)) });
    return [...rows].map(([key, image]) => ({ key, image, subject: { type: objectType, id: tupleOfRow(image)?.object.id ?? '' } }));
  }

  /** `tuple_key` is the row's identity; a put that rewrote the tuple's columns in place moved it, and `subjectAt` places no image on a read. */
  edges(change: ReplayChange): HistoryEdge[] {
    const after = tupleOfRow(change.payload);
    const before = tupleOfRow(change.before);
    // Only null is "no image" (an add's before, a forgotten row); an image that does not decode may hide a move.
    if (unreadable(change.payload, after) || unreadable(change.before, before)) throw new StoreUnreadable(`tuple change seq ${change.seq} holds no tuple`);
    if (after !== undefined && before !== undefined && tupleKey(after) !== tupleKey(before)) throw new StoreUnreadable(`tuple change seq ${change.seq} moved a tuple; reads at an instant before it are not rebuilt`);
    const t = after ?? requireTuple(change.before, `tuple change seq ${change.seq}`);
    return [{ key: change.key, object: { type: t.object.type, id: t.object.id ?? '' }, relation: t.relation, subject: subjectRef(t.subject) }];
  }

  /** A conditional tuple's caveat comes with its subject: the replay treats the context the row stored as held. */
  subjectAt(image: unknown): TupleSubjectRef | undefined {
    const t = requireTuple(image, 'the image');
    return t.caveat === undefined ? subjectRef(t.subject) : { ...subjectRef(t.subject), caveat: t.caveat };
  }
}
