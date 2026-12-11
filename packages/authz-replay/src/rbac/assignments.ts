import { StoreUnreadable } from '@spinajs/authz-ir';
import type { CurrentItem, HistoryEdge, ObjectRef, RelationDef, RelationName, ReplayChange, TupleSubjectRef, TypeName } from '@spinajs/authz-ir';
import { AUTHZ_ASSIGNMENT_TABLE, AssignmentRecord, roleRelation, scopeToColumns, subjectToColumns } from '@spinajs/authz-rbac';
import type { AssignmentSubject } from '@spinajs/authz-rbac';
import { Injectable, Singleton } from '@spinajs/di';

import { RowContributors, oneEntity } from '../index.js';
import type { KindLayout } from '../index.js';
import { currentRows, grantOf, roleOf, scopeOf } from './rows.js';
import type { Grant, RowImage } from './rows.js';

const unreadable = (image: unknown, grant: Grant | undefined): boolean => image !== null && image !== undefined && grant === undefined;

const sameGrant = (a: Grant, b: Grant): boolean => a.role === b.role && a.scope.type === b.scope.type && a.scope.id === b.scope.id && a.subject.type === b.subject.type && a.subject.id === b.subject.id && a.subject.relation === b.subject.relation;

/**
 * Rebuilds the RBAC role relations `role__<role>` (`authz_assignment`, kind `assignment`, keyed by assignment id) at a
 * decision's instant from row history. Current rows include expired ones: an assignment that expired between T and now
 * has no change after T. Liveness at T is `subjectAt`'s.
 */
@Singleton()
@Injectable(RowContributors)
export class AssignmentRowContributor extends RowContributors {
  readonly kind = 'assignment' as const;

  readonly layout: KindLayout = oneEntity('assignment', AUTHZ_ASSIGNMENT_TABLE);

  /** `expires_at` is a `dateTime` column: milliseconds on every dialect. */
  readonly precisionMs = 1;

  serves(source: RelationDef['source']): boolean {
    return source.kind === 'tuples' && source.store === AUTHZ_ASSIGNMENT_TABLE;
  }

  coverageType(): undefined {
    return undefined;
  }

  /** A relation of the store without the prefix comes from an IR compiled before role relations had it: a gap, never an empty set. */
  parts(_type: TypeName, relation: RelationName): readonly RelationName[] | undefined {
    return roleOf(relation) === undefined ? [] : undefined;
  }

  async current(object: ObjectRef, relation: RelationName): Promise<CurrentItem<TupleSubjectRef>[]> {
    const role = roleOf(relation);
    if (role === undefined) return [];
    const rows = await currentRows(AssignmentRecord, { role, ...scopeToColumns(scopeOf(object)) });
    return [...rows].map(([id, image]) => this.item(id, image, (g) => g.subject, object));
  }

  async currentReverse(subject: TupleSubjectRef, relation: RelationName, objectType: TypeName): Promise<CurrentItem<ObjectRef>[]> {
    const role = roleOf(relation);
    const setRole = subject.relation === undefined ? undefined : roleOf(subject.relation);
    if (role === undefined || (subject.relation !== undefined && setRole === undefined)) return [];
    const holder: AssignmentSubject = setRole === undefined ? { type: subject.type, id: subject.id } : { set: { role: setRole, scope: scopeOf(subject) } };
    const rows = await currentRows(AssignmentRecord, { role, scope_type: objectType, ...subjectToColumns(holder) });
    return [...rows].map(([id, image]) => this.item(id, image, (g) => g.scope, { type: objectType, id: typeof image.scope_id === 'string' ? image.scope_id : '' }));
  }

  /** An assignment's id is its grant: a put keeps subject, role and scope. One that moved a grant is refused: `subjectAt` places no image on a read. */
  edges(change: ReplayChange): HistoryEdge[] {
    const after = grantOf(change.payload);
    const before = grantOf(change.before);
    const g = after ?? before;
    // Only null is "no image" (an add's before, a forgotten row); an image that does not decode may hide a move.
    if (g === undefined || unreadable(change.payload, after) || unreadable(change.before, before)) throw new StoreUnreadable(`assignment change seq ${change.seq} holds no grant`);
    if (after !== undefined && before !== undefined && !sameGrant(after, before)) throw new StoreUnreadable(`assignment change seq ${change.seq} moved a grant; reads at an instant before it are not rebuilt`);
    return [{ key: change.key, object: g.scope, relation: roleRelation(g.role), subject: g.subject }];
  }

  /** Live at `at` as the store's `whereLive` reads it: no expiry, or one strictly after `at`. */
  subjectAt(image: unknown, at: Date): TupleSubjectRef | undefined {
    const g = grantOf(image);
    if (g === undefined) throw new StoreUnreadable('the image holds no grant');
    return g.expiresAt !== null && g.expiresAt <= at.getTime() ? undefined : g.subject;
  }

  /** A row that holds no grant stays a candidate: `subjectAt` makes its key a gap, so `fallback` is never read. */
  private item<S>(id: string, image: RowImage, carrier: (g: Grant) => S, fallback: S): CurrentItem<S> {
    const g = grantOf(image);
    return { key: this.layout.keyOf(AUTHZ_ASSIGNMENT_TABLE, id), image, subject: g === undefined ? fallback : carrier(g) };
  }
}
