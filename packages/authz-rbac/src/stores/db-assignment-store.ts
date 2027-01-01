import { AuthzAdminFailure, changeLog, principalKey } from '@spinajs/authz';
import type { AuthzTx, PrincipalRef, ResourceRef } from '@spinajs/authz';
import type { Assignment, AssignmentSubject } from '../contracts.js';
import { Autoinject, Container, Inject, Injectable, PerChildInstance } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { Orm, UniqueViolation, captureBatch } from '@spinajs/orm';
import { chunk } from '@spinajs/util';
import type { DateTime } from 'luxon';
import { randomUUID } from 'node:crypto';

import { AdminAssignmentStore } from '../admin/ports.js';
import type { AssignmentQuery, ListResult, Page } from '../admin/ports.js';
import { rowToAssignment } from './assignment-row.js';
import { DELETE_CHUNK } from './capture-limit.js';
import { ASSIGNMENT_COLUMN_WIDTHS, SUBJECT_KEY_MAX_LENGTH, scopeToColumns, subjectKeyOf, subjectToColumns } from './columns.js';
import { recordDriver, requireTransaction } from './context.js';
import { withDbRbacStore } from './db-store.js';
import { applyWindow, pageWindow, requireScopeNode, trimWindow, whereLive } from './queries.js';
import { AssignmentRecord, VersionRecord, recordValues, toDateTime, withExpirySet } from './records.js';
import type { AssignmentFields } from './records.js';
import { normaliseTags } from './tags.js';
import { bumpVersion } from './version.js';

/** The columns `authz_assignment_uq` keys a grant by. */
export type AssignmentKey = Pick<AssignmentFields, 'subject_type' | 'subject_id' | 'subject_role' | 'role' | 'scope_type' | 'scope_id'>;

/** The most rows one page of `find` returns. */
export const ASSIGNMENT_LIST_MAX_LIMIT = 1000;

/**
 * `AssignmentStore` over `authz_assignment`, on the `authz` connection. Writes run on the `AuthzTx`
 * of `AuthzAdmin` and bump `authz_version` of the store's domain in that transaction. Registered by
 * class name only; a domain uses it by registering it as `AdminAssignmentStore` and `AssignmentStore`.
 */
@PerChildInstance()
@Injectable()
@Inject(Container)
export class DbAssignmentStore extends withDbRbacStore(AdminAssignmentStore) {
  /** Never read: injecting it resolves the Orm, which binds the models, before the first query. */
  @Autoinject(Orm)
  protected Orm: Orm;

  readonly name: string = 'DbAssignmentStore';

  protected readonly records = [AssignmentRecord, VersionRecord];

  protected readonly maxListLimit: number = ASSIGNMENT_LIST_MAX_LIMIT;

  constructor(protected readonly container: IContainer) {
    super();
    changeLog().track('assignment');
  }

  async forSubjects(subjects: readonly AssignmentSubject[], at: Date): Promise<readonly Assignment[]> {
    return (await this.rowsForKeys(subjects.map(subjectKeyOf), at)).map(rowToAssignment);
  }

  inTransaction(): boolean {
    return recordDriver(AssignmentRecord).Transactions.Current !== undefined;
  }

  async forSubjectKeys(keys: readonly string[], at: Date): Promise<readonly Assignment[]> {
    return (await this.rowsForKeys(keys, at)).map(rowToAssignment);
  }

  async holders(role: string, scope: ResourceRef, at: Date): Promise<readonly AssignmentSubject[]> {
    const query = withExpirySet(AssignmentRecord.query().where('role', role).where(scopeToColumns(scope)));
    whereLive(query, at);

    return (await query).map((r) => rowToAssignment(r).subject);
  }

  async byId(id: string): Promise<Assignment | null> {
    const row = await rowById(id);
    return row ? rowToAssignment(row) : null;
  }

  /** Grants, or updates tags, expiry and grantor of the existing (subject, role, scope) row, keeping its id. */
  async assign(a: Omit<Assignment, 'id' | 'source'>, actor: PrincipalRef, tx: AuthzTx): Promise<Assignment> {
    const where = `${this.name}.assign`;
    requireTransaction(AssignmentRecord, tx, where);
    const key: AssignmentKey = { ...subjectToColumns(a.subject), role: a.role, ...scopeToColumns(a.scope) };
    const subjectKey = subjectKeyOf(a.subject);
    if (subjectKey.length > SUBJECT_KEY_MAX_LENGTH) {
      throw new AuthzAdminFailure('invalid_command', `${where}: the subject key ${JSON.stringify(subjectKey.slice(0, 40))}… is longer than ${SUBJECT_KEY_MAX_LENGTH} characters`, 'subject');
    }
    for (const column of ['role', 'scope_type', 'scope_id'] as const) {
      if (key[column].length > ASSIGNMENT_COLUMN_WIDTHS[column]) {
        throw new AuthzAdminFailure('invalid_command', `${where}: ${column} is longer than ${ASSIGNMENT_COLUMN_WIDTHS[column]} characters`, column === 'role' ? 'role' : 'scope');
      }
    }
    const change = { tags: normaliseTags(a.tags), expires_at: toDateTime(a.expiresAt), granted_by: principalKey(actor) };

    const existing = await this.existingRow(key);
    let row: AssignmentFields;

    if (existing) {
      await AssignmentRecord.update(recordValues<AssignmentRecord>(change)).where('id', existing.id);
      row = { ...existing, ...change, expires_at_set: change.expires_at != null };
    } else {
      row = { id: randomUUID(), ...key, subject_key: subjectKey, ...change, source: 'db', created_at: toDateTime(this.now()) };
      try {
        await AssignmentRecord.insert(recordValues<AssignmentRecord>(row));
      } catch (err) {
        if (!(err instanceof UniqueViolation)) throw err;
        throw new AuthzAdminFailure('conflict', `${where}: another transaction granted ${a.role} to the same subject at the same scope; retry`, undefined, { cause: err });
      }
    }

    await bumpVersion(tx, this.domain(), where);
    const assignment = rowToAssignment(row);
    await this.logChanges([{ kind: 'assignment', op: existing ? 'put' : 'add', key: assignment.id, payload: assignment, ...(existing ? { before: rowToAssignment(existing) } : {}), actor: principalKey(actor) }]);
    return assignment;
  }

  /** Unknown id ⇒ `AuthzAdminFailure('not_found')`. */
  async revoke(id: string, actor: PrincipalRef, tx: AuthzTx): Promise<void> {
    const where = `${this.name}.revoke`;
    requireTransaction(AssignmentRecord, tx, where);
    const row = await requireRow(id);
    await AssignmentRecord.destroy().where('id', id);
    await bumpVersion(tx, this.domain(), where);
    await this.logChanges([{ kind: 'assignment', op: 'remove', key: id, payload: rowToAssignment(row), actor: principalKey(actor) }]);
  }

  /** `AdminAssignmentStore.update`: the tags and/or expiry given, in one write and one bump. */
  async update(id: string, patch: { readonly tags?: readonly string[]; readonly expiresAt?: Date | null }, actor: PrincipalRef, tx: AuthzTx): Promise<Assignment> {
    const where = `${this.name}.update`;
    requireTransaction(AssignmentRecord, tx, where);
    const change: { tags?: string; expires_at?: DateTime | null } = {};
    if (patch.tags !== undefined) change.tags = normaliseTags(patch.tags);
    if (patch.expiresAt !== undefined) change.expires_at = toDateTime(patch.expiresAt);

    const row = await requireRow(id);
    if (Object.keys(change).length > 0) await AssignmentRecord.update(recordValues<AssignmentRecord>(change)).where('id', id);
    await bumpVersion(tx, this.domain(), where);
    return this.logPut(row, change, actor);
  }

  /** Deletes every row of `subjects` at any scope, expired ones too (a revoked share link); returns them. */
  async revokeSubjects(subjects: readonly AssignmentSubject[], tx: AuthzTx): Promise<readonly Assignment[]> {
    const where = `${this.name}.revokeSubjects`;
    requireTransaction(AssignmentRecord, tx, where);
    return this.deleteRows(tx, where, await this.rowsForKeys(subjects.map(subjectKeyOf), undefined));
  }

  /**
   * `scope.forget`: deletes every row AT `scope` (not below it) and every grant whose subject is a
   * set living at `scope`, wherever it is held, so a later scope with the same id inherits nothing.
   * Returns them. GLOBAL and type-level refs are refused (`wrong_scope_type`).
   */
  async forgetScope(scope: ResourceRef, tx: AuthzTx): Promise<readonly Assignment[]> {
    const where = `${this.name}.forgetScope`;
    requireScopeNode(scope, where, 'only a scope node can be forgotten');
    requireTransaction(AssignmentRecord, tx, where);

    const columns = scopeToColumns(scope);
    const rows = await withExpirySet(AssignmentRecord.query()).where(function () {
      this.where(columns);
      this.orWhere(function () {
        this.where('subject_type', columns.scope_type).where('subject_id', columns.scope_id).where('subject_role', '!=', '');
      });
    });
    return this.deleteRows(tx, where, rows);
  }

  /**
   * The matches with `q.at` as now, oldest first. Without a page, every match in one query: AuthzAdmin's
   * guard reads that as the full set (escalation, self-lockout). With one, at most
   * {@link ASSIGNMENT_LIST_MAX_LIMIT} rows and the `total` of the unpaged result; a negative or fractional
   * `limit` or `offset` is `invalid_page`.
   * `page.after` (the `next` of an earlier page) continues behind that row instead of skipping `offset`
   * rows; a cursor this list did not issue, or one with an `offset`, is `invalid_page`. `next` is set
   * when more rows follow and the page has no `offset`.
   */
  async find(q: AssignmentQuery, page?: Page): Promise<ListResult<Assignment>> {
    const window = page ? pageWindow(page, this.maxListLimit, `${this.name}.find`) : undefined;

    const filtered = () => {
      const query = AssignmentRecord.query();
      if (q.scope) query.where(scopeToColumns(q.scope));
      if (q.subject) query.where(subjectToColumns(q.subject));
      if (q.role !== undefined) query.where('role', q.role);
      if (!q.includeExpired) whereLive(query, q.at);
      return query;
    };

    if (!window) {
      const items = (await withExpirySet(filtered()).orderBy('created_at').orderBy('id')).map(rowToAssignment);
      return { items, total: items.length };
    }

    const total = await filtered().selectCount();
    if (window.limit === 0) return { items: [], total };

    const { rows, next } = trimWindow(await applyWindow(withExpirySet(filtered()).orderBy('created_at').orderBy('id'), window), window);

    return { items: rows.map(rowToAssignment), total, ...(next === undefined ? {} : { next }) };
  }

  /** Rows of these subject keys; `at` undefined keeps expired rows. */
  private async rowsForKeys(keys: readonly string[], at: Date | undefined): Promise<AssignmentRecord[]> {
    const unique = [...new Set(keys)];
    if (unique.length === 0) return [];
    const query = withExpirySet(AssignmentRecord.query().whereIn('subject_key', unique));
    if (at) whereLive(query, at);
    return query;
  }

  protected async existingRow(key: AssignmentKey): Promise<AssignmentRecord | undefined> {
    const [row] = await withExpirySet(AssignmentRecord.query().where(key));
    return row;
  }

  private async deleteRows(tx: AuthzTx, where: string, rows: readonly AssignmentRecord[]): Promise<readonly Assignment[]> {
    // spinajs-orm-ignore ORM102: deliberate batching, one statement per DELETE_CHUNK rows
    for (const ids of chunk(rows.map((r) => r.id), captureBatch(DELETE_CHUNK))) await AssignmentRecord.destroy().whereIn('id', ids);

    await bumpVersion(tx, this.domain(), where);
    const gone = rows.map(rowToAssignment);
    await this.logChanges(gone.map((a) => ({ kind: 'assignment', op: 'remove', key: a.id, payload: a })));
    return gone;
  }

  private async logPut(row: AssignmentRecord, change: Partial<Pick<AssignmentFields, 'tags' | 'expires_at'>>, actor: PrincipalRef): Promise<Assignment> {
    const assignment = rowToAssignment({ ...row, ...change, ...('expires_at' in change ? { expires_at_set: change.expires_at != null } : {}) });
    await this.logChanges([{ kind: 'assignment', op: 'put', key: assignment.id, payload: assignment, before: rowToAssignment(row), actor: principalKey(actor) }]);
    return assignment;
  }
}

async function rowById(id: string): Promise<AssignmentRecord | undefined> {
  const [row] = await withExpirySet(AssignmentRecord.query().where('id', id));
  return row;
}

async function requireRow(id: string): Promise<AssignmentRecord> {
  const row = await rowById(id);
  if (!row) throw new AuthzAdminFailure('not_found', `Assignment ${JSON.stringify(id)} does not exist`, 'id');
  return row;
}
