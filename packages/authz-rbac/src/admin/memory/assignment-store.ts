import { randomUUID } from 'node:crypto';

import { AuthzAdminFailure, memoryTx, resourceKey } from '@spinajs/authz';
import type { AuthzTx, PrincipalRef, ResourceRef } from '@spinajs/authz';

import type { Assignment, AssignmentSubject } from '../../contracts.js';
import { AdminAssignmentStore } from '../ports.js';
import type { AssignmentQuery, ListResult, Page } from '../ports.js';
import { copyDate, copyPrincipalRef, copyRef, copySubject, deepFreeze, isLiveAt, isSetSubject, sameRef, sortedTags } from '../rows.js';
import { subjectKeyOf } from '../../stores/columns.js';
import { MemoryRows } from './memory-rows.js';

export interface MemoryAdminAssignmentStoreOptions {
  readonly name?: string;
  /** Rows to start with; their ids are kept. */
  readonly assignments?: readonly Assignment[];
}

const identity = (a: Pick<Assignment, 'subject' | 'role' | 'scope'>): string => `${subjectKeyOf(a.subject)}\u0001${a.role}\u0001${resourceKey(a.scope)}`;

function copy(a: Assignment): Assignment {
  return deepFreeze({
    id: a.id,
    subject: copySubject(a.subject),
    role: a.role,
    scope: copyRef(a.scope),
    tags: sortedTags(a.tags),
    expiresAt: copyDate(a.expiresAt),
    ...(a.grantedBy ? { grantedBy: copyPrincipalRef(a.grantedBy) } : {}),
    source: a.source,
  });
}

/**
 * Assignments in a map, written inside a MemoryAuthzAdminBackend transaction. Not registered: tests and the test kit
 * register one instance under AdminAssignmentStore and AssignmentStore.
 */
export class MemoryAdminAssignmentStore extends AdminAssignmentStore {
  readonly name: string;
  private readonly rows = new MemoryRows<Assignment>();

  constructor(opts: MemoryAdminAssignmentStoreOptions = {}) {
    super();
    this.name = opts.name ?? 'memory';
    for (const a of opts.assignments ?? []) this.rows.write(a.id, copy(a));
  }

  /** Setup only (MemoryLinkStore preloads, tests, the test kit): an upsert outside any transaction, so no rollback undoes it. */
  seed(a: Omit<Assignment, 'id' | 'source'>, actor: PrincipalRef): Assignment {
    const key = identity(a);
    const existing = this.rows.all().find((r) => identity(r) === key);
    const row = copy({ id: existing?.id ?? randomUUID(), subject: a.subject, role: a.role, scope: a.scope, tags: a.tags, expiresAt: a.expiresAt ?? null, grantedBy: existing?.grantedBy ?? actor, source: 'memory' });
    this.rows.write(row.id, row);
    return copy(row);
  }

  async forSubjects(subjects: readonly AssignmentSubject[], at: Date): Promise<readonly Assignment[]> {
    const keys = new Set(subjects.map(subjectKeyOf));
    return this.rows.all().filter((a) => keys.has(subjectKeyOf(a.subject)) && isLiveAt(a.expiresAt, at)).map(copy);
  }

  async forSubjectKeys(keys: readonly string[], at: Date): Promise<readonly Assignment[]> {
    const wanted = new Set(keys);
    return this.rows.all().filter((a) => wanted.has(subjectKeyOf(a.subject)) && isLiveAt(a.expiresAt, at)).map(copy);
  }

  async holders(role: string, scope: ResourceRef, at: Date): Promise<readonly AssignmentSubject[]> {
    return this.rows.all().filter((a) => a.role === role && sameRef(a.scope, scope) && isLiveAt(a.expiresAt, at)).map((a) => deepFreeze(copySubject(a.subject)));
  }

  async byId(id: string): Promise<Assignment | null> {
    const a = this.rows.get(id);
    return a ? copy(a) : null;
  }

  async assign(a: Omit<Assignment, 'id' | 'source'>, actor: PrincipalRef, tx: AuthzTx): Promise<Assignment> {
    const undo = memoryTx(tx);
    const key = identity(a);
    const existing = this.rows.all().find((r) => identity(r) === key);
    const row = existing ? copy({ ...existing, tags: a.tags, expiresAt: a.expiresAt ?? null }) : copy({ id: randomUUID(), subject: a.subject, role: a.role, scope: a.scope, tags: a.tags, expiresAt: a.expiresAt ?? null, grantedBy: actor, source: 'memory' });
    this.rows.write(row.id, row, undo);
    return copy(row);
  }

  async revoke(id: string, _actor: PrincipalRef, tx: AuthzTx): Promise<void> {
    const undo = memoryTx(tx);
    if (!this.rows.get(id)) throw new AuthzAdminFailure('not_found', `no assignment ${JSON.stringify(id)}`, 'id');
    this.rows.write(id, undefined, undo);
  }

  async update(id: string, patch: { readonly tags?: readonly string[]; readonly expiresAt?: Date | null }, _actor: PrincipalRef, tx: AuthzTx): Promise<Assignment> {
    const undo = memoryTx(tx);
    const old = this.rows.get(id);
    if (!old) throw new AuthzAdminFailure('not_found', `no assignment ${JSON.stringify(id)}`, 'id');
    const row = copy({ ...old, ...(patch.tags !== undefined ? { tags: patch.tags } : {}), ...(patch.expiresAt !== undefined ? { expiresAt: patch.expiresAt } : {}) });
    this.rows.write(id, row, undo);
    return copy(row);
  }

  async find(q: AssignmentQuery, page?: Page): Promise<ListResult<Assignment>> {
    const subject = q.subject ? subjectKeyOf(q.subject) : undefined;
    const matches = (a: Assignment): boolean => (q.scope === undefined || sameRef(a.scope, q.scope)) && (subject === undefined || subjectKeyOf(a.subject) === subject) && (q.role === undefined || a.role === q.role) && (q.includeExpired === true || isLiveAt(a.expiresAt, q.at));
    return this.rows.page(matches, copy, page, `${this.name}.find`);
  }

  async forgetScope(scope: ResourceRef, tx: AuthzTx): Promise<readonly Assignment[]> {
    const undo = memoryTx(tx);
    const gone = this.rows.all().filter((a) => sameRef(a.scope, scope) || (isSetSubject(a.subject) && sameRef(a.subject.set.scope, scope)));
    for (const a of gone) this.rows.write(a.id, undefined, undo);
    return gone.map(copy);
  }

  async version(): Promise<string> {
    return this.rows.version();
  }
}
