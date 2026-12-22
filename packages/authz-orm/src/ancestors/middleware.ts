import { AuthzConfigError, resourceKey } from '@spinajs/authz';
import type { ResourceRef } from '@spinajs/authz';
import { Injectable } from '@spinajs/di';
import { WriteObserver, upsertKeys } from '@spinajs/orm';
import type { CaptureInterest, CapturedWrite, InsertQueryBuilder, OrmDriver, RowChange, WriteStatement } from '@spinajs/orm';

import { idText } from '../ids.js';

import { ormLog } from '../host.js';
import { requireConnection } from '../records.js';
import { entryOf, hasChildTypes, isPartialType, isResourceModel, nameOf, withTableParents } from '../registry.js';
import type { ModelClass, ResourceEntry } from '../registry.js';
import { cleanupDeleted } from './cleanup.js';
import { ensureLockRows, lockRows, locksRows } from './lock.js';
import { movedRows, publishMoved, visibilityChangedRows, visibilityColumns } from './moved.js';
import { AncestorRecord } from './record.js';
import { displaceNodes, lockChain, lockNodes, noLocksHeld, rebuildFrom, removeNodes } from './rebuild.js';
import type { HeldLocks } from './rebuild.js';
import { readChildrenNaming } from './store.js';

interface Work {
  readonly kind: 'insert' | 'update' | 'delete' | 'visibility';
  readonly model: ModelClass;
  readonly entry: ResourceEntry;
  readonly transactional: boolean;
  /** An insert that ignores, replaces or updates on conflict: its rows may exist already. */
  readonly upsert: boolean;
  /** The lock rows this statement holds. */
  readonly held: HeldLocks;
}

function workOf(statement: WriteStatement): Work | undefined {
  const { model } = statement;
  const own = entryOf(model);
  if (!own) return undefined;
  const entry = withTableParents(model, own);
  if (statement.kind === 'delete') return { kind: 'delete', model, entry, transactional: true, upsert: false, held: noLocksHeld() };
  if (statement.kind === 'update') {
    const written = Object.keys(statement.query.Value ?? {});
    if (entry.parents.some((p) => written.includes(p.column))) return { kind: 'update', model, entry, transactional: true, upsert: false, held: noLocksHeld() };
    // Soft delete, archive and their undo change what authz finds; only a publish follows, after the commit or at once.
    return visibilityColumns(entry).some((c) => written.includes(c)) ? { kind: 'visibility', model, entry, transactional: false, upsert: false, held: noLocksHeld() } : undefined;
  }
  const { query } = statement;
  // An insert of a type that other types name in @Parent links the children already naming the new row.
  if (entry.parents.length === 0 && !hasChildTypes(entry.type)) {
    // A replace deletes the rows a unique column of it reaches: their scopes are forgotten in its transaction, as a delete's.
    if (query.Replace) return { kind: 'visibility', model, entry, transactional: true, upsert: true, held: noLocksHeld() };
    return upsertWritesVisibility(query, entry) ? { kind: 'visibility', model, entry, transactional: false, upsert: true, held: noLocksHeld() } : undefined;
  }
  const upsert = query.Ignore === true || query.Replace || query.Update;
  // Row locks end with their statement outside a transaction: an insert that takes them must hold them until it commits.
  return { kind: 'insert', model, entry, upsert, transactional: upsert || locksRows(query.Driver), held: noLocksHeld() };
}

/**
 * The `@Parent` values of the written rows as the capture's locking after-read saw them, by resource key. A row whose
 * after-image lacks a `@Parent` column is left out, for `readParents` to read: a missing key is not "no parent".
 */
export function parentsOf(entry: Pick<ResourceEntry, 'type' | 'parents'>, rows: readonly RowChange[]): Map<string, ResourceRef[]> {
  const out = new Map<string, ResourceRef[]>();
  for (const { id, after } of rows) {
    if (after === undefined || !entry.parents.every((p) => p.column in after)) continue;
    out.set(resourceKey({ type: entry.type, id }), entry.parents.flatMap((p) => {
      const parentId = idText(after[p.column]);
      return parentId === undefined ? [] : [{ type: p.type, id: parentId }];
    }));
  }
  return out;
}

/** An upsert that may set or clear a visibility column of a row that exists: a replace rewrites the whole row, a raw update column anything. */
function upsertWritesVisibility(query: InsertQueryBuilder, entry: ResourceEntry): boolean {
  const columns = visibilityColumns(entry);
  if (columns.length === 0) return false;
  if (query.Replace) return true;
  if (!query.Update) return false;
  return (query.DuplicateQueryBuilder?.getColumnsToUpdate() ?? []).some((c) => typeof c !== 'string' || columns.includes(c));
}

/**
 * The row a replace deleted cannot be found to forget its scopes, and a row inserted later with its id would hold them.
 * A replace's work is transactional, so throwing rolls the statement back.
 */
function refuseUnreadReplace(write: CapturedWrite, model: ModelClass): void {
  if (write.kind === 'insert' && write.query.Replace) {
    throw new AuthzConfigError(`authz-orm: an orReplace() of ${nameOf(model)} whose rows the write capture cannot read would keep the grants of the row it deletes; replace through the primary key or a single-column unique key, or delete and insert`);
  }
}

/**
 * The children that got new ancestors because the statement created the row they name; the children of a row an upsert
 * kept have the ancestors they had, so they are not named again.
 */
async function adopted(driver: OrmDriver, work: Work, written: readonly RowChange[], children: readonly ResourceRef[]): Promise<readonly ResourceRef[]> {
  if (!work.upsert || children.length === 0) return children;
  const created = written.filter((r) => r.before === undefined).map((r) => ({ type: work.entry.type, id: r.id }));
  if (created.length === written.length) return children;
  return created.length === 0 ? [] : readChildrenNaming(driver, created);
}

/**
 * The capture only counts rows whose key has no text (a REAL, a date, an unsafe integer), so a deleted one cannot be
 * named to forget its scopes. Delete and replace work is transactional, so throwing rolls the statement back.
 */
function refuseKeylessDelete(write: CapturedWrite, { model, entry: { type } }: Work): void {
  if (write.keylessRows === 0) return;
  const phrase = write.kind === 'delete' ? 'a delete' : write.kind === 'insert' && write.query.Replace ? 'an orReplace()' : undefined;
  if (phrase === undefined) return;
  throw new AuthzConfigError(`authz-orm: ${phrase} of ${nameOf(model)} reaches rows whose key the write capture cannot read, so ${isPartialType(type) ? 'the resources it takes out of their parents could not be named' : 'the grants of the rows it deletes could not be forgotten'}; give the rows of an access resource string, integer or @Uuid() keys`);
}

/** Whether an insert whose rows the capture could not read may have given a resource that existed before it other parents. */
function mayPlaceNamed(query: InsertQueryBuilder, entry: ResourceEntry): boolean {
  return entry.parents.length > 0 && (query.Update || query.Replace || isPartialType(entry.type));
}

async function forget(driver: OrmDriver, gone: readonly ResourceRef[]): Promise<void> {
  await removeNodes(driver, gone);
  await cleanupDeleted(driver, gone);
}

/** A deleted row of a partial type: the resource stays, and only its place is gone, for itself and everything below it. */
async function displace(driver: OrmDriver, gone: readonly ResourceRef[], held: HeldLocks): Promise<void> {
  await displaceNodes(driver, gone, held);
  await publishMoved(driver, gone);
}

/**
 * Keeps authz_resource_ancestor right for writes of `@AccessResource` models (design §6.4). It never changes a query:
 * the ORM write capture reads the rows a write reaches, and this writes the table in the write's own transaction.
 */
@Injectable(WriteObserver, { when: (statement: WriteStatement) => isResourceModel(statement.model) })
export class AncestorObserver extends WriteObserver {
  private readonly work = new WeakMap<object, Work | null>();
  private readonly warned = new WeakSet<ModelClass>();

  interest(statement: WriteStatement): CaptureInterest | undefined {
    const work = this.workOf(statement);
    if (!work) return undefined;
    return { columns: [work.entry.idColumn, ...new Set(work.entry.parents.map((p) => p.column)), ...visibilityColumns(work.entry)], transactional: work.transactional };
  }

  prepare(statement: WriteStatement): void | Promise<void> {
    const work = this.workOf(statement);
    if (!work) return;
    const { query } = statement;
    if (work.transactional && query.Driver.Transactions.Current === undefined) {
      throw new AuthzConfigError(`authz-orm: a ${work.kind} of ${nameOf(work.model)} (resource '${work.entry.type}') must run in a transaction so authz_resource_ancestor changes with it, and none could be opened on connection ${JSON.stringify(query.Driver.Options.Name)}`);
    }
    requireConnection(AncestorRecord, query.Driver, `authz-orm: a ${work.kind} of ${nameOf(work.model)} (resource '${work.entry.type}')`);
    if (statement.kind === 'insert' && work.kind === 'insert') return this.lockSupplied(statement.query, work);
  }

  async observe(write: CapturedWrite): Promise<void> {
    const work = this.workOf(write);
    if (!work) return;
    const partial = isPartialType(work.entry.type);
    const refsOf = (ids: readonly string[]): ResourceRef[] => ids.map((id) => ({ type: work.entry.type, id }));
    if (write.unknownKeys) {
      refuseUnreadReplace(write, work.model);
      const named = write.kind === 'insert' ? refsOf(upsertKeys(write.query, work.entry.idColumn)) : [];
      // The capture read no rows here, and a conflict on another unique key reaches rows whose keys the upsert does not
      // name: which rows it hid or showed is not known.
      if (work.kind === 'visibility') {
        await publishMoved(write.driver, '*');
        return;
      }
      this.insertWithoutIds(work);
      // An upsert still names the keys of rows it may have moved under another parent; access must not keep the old one.
      if (write.kind === 'insert') {
        // Which named rows the statement created is not known here: every child it linked may have been adopted.
        const children = await this.inserted(write.driver, work, named);
        if (upsertWritesVisibility(write.query, work.entry)) await publishMoved(write.driver, '*');
        else await publishMoved(write.driver, [...(mayPlaceNamed(write.query, work.entry) ? named : []), ...children]);
      }
      return;
    }
    refuseKeylessDelete(write, work);
    if (work.kind === 'visibility') {
      // A row the capture cannot name may have been hidden or shown.
      await publishMoved(write.driver, write.keylessRows > 0 ? '*' : refsOf(visibilityChangedRows(work.entry, write.rows)));
      if (write.kind !== 'insert') return;
    }
    if (work.kind === 'update') {
      await rebuildFrom(write.driver, refsOf(write.rows.map((r) => r.id)), new Set(), work.held, parentsOf(work.entry, write.rows));
      await publishMoved(write.driver, refsOf([...new Set([...movedRows(work.entry, write.rows), ...visibilityChangedRows(work.entry, write.rows)])]));
      return;
    }
    if (work.kind === 'insert') {
      const written = write.rows.filter((r) => r.after !== undefined);
      const children = await this.inserted(write.driver, work, refsOf(written.map((r) => r.id)), !work.upsert);
      // A resource of a partial type existed before its first row, so a decision about it may be cached.
      await publishMoved(write.driver, [...(partial ? refsOf(written.map((r) => r.id)) : []), ...refsOf([...new Set([...movedRows(work.entry, write.rows), ...visibilityChangedRows(work.entry, write.rows)])]), ...(await adopted(write.driver, work, written, children))]);
    }
    // A delete, or the rows a replace deleted through a unique column.
    const gone = refsOf(write.rows.filter((r) => r.after === undefined).map((r) => r.id));
    await (partial ? displace(write.driver, gone, work.held) : forget(write.driver, gone));
  }

  /**
   * A row written through a class without `@Parent` gets no links of its own (01c0d), but the children naming it do.
   * Answers those children.
   */
  private async inserted(driver: OrmDriver, work: Work, rows: readonly ResourceRef[], fresh = false): Promise<ResourceRef[]> {
    // Locked before the children are read: a child that a transaction still open inserted holds the lock row of the id it names.
    // The first row of a partial type may find links below its resource, those of a child type this process did not load included.
    const written = fresh && !isPartialType(work.entry.type) ? new Set(rows.map((r) => resourceKey(r))) : new Set<string>();
    const known = await lockNodes(driver, rows, work.held, written);
    const children = await readChildrenNaming(driver, rows);
    await rebuildFrom(driver, [...(work.entry.parents.length > 0 ? rows : []), ...children], written, work.held, known);
    return children;
  }

  /**
   * An insert's locks, from the keys and parents its values supply, before the capture's first read: on MySQL that read
   * opens the REPEATABLE READ snapshot, which then sees what these locks waited for.
   */
  private async lockSupplied(query: InsertQueryBuilder, work: Work): Promise<void> {
    const driver = query.Driver;
    if (!locksRows(driver)) return;
    const refsIn = (column: string, type: string): ResourceRef[] => query.getColumnValues(column).flatMap((v) => {
      const id = idText(v);
      return id === undefined ? [] : [{ type, id }];
    });
    const keys = refsIn(work.entry.idColumn, work.entry.type);
    const parents = work.entry.parents.flatMap((p) => refsIn(p.column, p.type));
    await ensureLockRows(driver, [...keys, ...parents]);
    await lockRows(driver, keys, 'update');
    await lockRows(driver, parents, 'share');
    // Outside a transaction a lock ends with its statement: the observer then locks again.
    if (driver.Transactions.Current === undefined) return;
    for (const k of keys) work.held.exclusive.add(resourceKey(k));
    for (const k of parents) work.held.shared.add(resourceKey(k));
    await lockChain(driver, [...parents, ...(work.upsert ? keys : [])], work.held);
  }

  private workOf(statement: WriteStatement): Work | undefined {
    if (!this.work.has(statement.query)) this.work.set(statement.query, workOf(statement) ?? null);
    return this.work.get(statement.query) ?? undefined;
  }

  /** An insert whose ids the driver did not report, or an upsert whose rows the capture could not find. */
  private insertWithoutIds(work: Work): void {
    if (this.warned.has(work.model)) return;
    this.warned.add(work.model);
    ormLog().warn({ model: nameOf(work.model), resourceType: work.entry.type }, 'authz-orm: an insert of ${model} did not report the rows it wrote, so authz_resource_ancestor may miss them, or keep the old parent of a row an upsert moved without naming its key; insert one row at a time or supply the keys; authz:ancestors-verify ${resourceType} finds such rows and authz:ancestors-rebuild ${resourceType} repairs them');
  }
}
