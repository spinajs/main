import { AuthzConfigError, resourceKey } from '@spinajs/authz';
import type { ResourceRef, ResourceType } from '@spinajs/authz';
import type { OrmDriver } from '@spinajs/orm';

import { closeOver } from './closure.js';
import type { Link } from './closure.js';
import { existingParentsOnly, undeclaredAncestorTypes, undeclaredLinks } from './full.js';
import { ensureLockRows, lockRows, locksRows } from './lock.js';
import { readAncestors } from './read.js';
import { deleteRowsOf, readDescendants, readExisting, readParents, replaceAncestors } from './store.js';
import type { AncestorRow } from './table.js';

function unique(refs: readonly ResourceRef[], skip: ReadonlySet<string> = new Set()): ResourceRef[] {
  const out = new Map<string, ResourceRef>();
  for (const r of refs) {
    const k = resourceKey(r);
    if (!skip.has(k) && r.id !== undefined && r.id !== null) out.set(k, { type: r.type, id: String(r.id) });
  }
  return [...out.values()];
}

/** The lock rows one write statement holds, by resource key. */
export interface HeldLocks {
  readonly exclusive: Set<string>;
  readonly shared: Set<string>;
}

export const noLocksHeld = (): HeldLocks => ({ exclusive: new Set(), shared: new Set() });

/**
 * Recomputes `nodes` from their `@Parent` columns; parents outside `nodes` contribute their table rows. `fresh`: rows a
 * plain insert just wrote; `known`: parents already read.
 */
export async function rebuildNodes(driver: OrmDriver, nodes: readonly ResourceRef[], gone: ReadonlySet<string> = new Set(), fresh: ReadonlySet<string> = new Set(), known: ReadonlyMap<string, ResourceRef[]> = new Map()): Promise<number> {
  const list = unique(nodes, gone);
  if (list.length === 0) return 0;
  const keys = new Set(list.map((n) => resourceKey(n)));
  const skip = new Set([...keys, ...gone]);
  const named = new Map(known);
  for (const [k, v] of await readParents(driver, list.filter((n) => !named.has(resourceKey(n))))) named.set(k, v);
  // Not readAncestors: a root parent has no rows there.
  const existing = await readExisting(driver, unique([...named.values()].flat(), skip));
  const parents = existingParentsOnly(named, new Set([...keys, ...existing]));
  const outsideRefs = unique([...parents.values()].flat(), skip);
  const rows = await readAncestors(list);
  refuseToDropUndeclared(list, rows);
  const above = await readAncestors(outsideRefs, driver);
  const outside = new Map<string, Link[]>();
  for (const ref of outsideRefs) outside.set(resourceKey(ref), (above.get(resourceKey(ref)) ?? []).map((r) => ({ type: r.ancestor_type, id: r.ancestor_id, depth: r.depth })));
  // A row a plain insert just wrote has ancestor rows only if an untracked delete left them: an empty-range DELETE takes a gap lock on MySQL.
  await replaceAncestors(list, closeOver(list, parents, outside, gone), list.filter((n) => !fresh.has(resourceKey(n)) || rows.has(resourceKey(n))));
  return list.length;
}

// Before replaceAncestors deletes anything: the observer runs inside the write's transaction, so the write rolls back.
function refuseToDropUndeclared(list: readonly ResourceRef[], rows: ReadonlyMap<string, readonly AncestorRow[]>): void {
  const linked = new Map<ResourceType, Set<ResourceType>>();
  for (const n of list) {
    const types = linked.get(n.type) ?? new Set<ResourceType>();
    for (const r of rows.get(resourceKey(n)) ?? []) types.add(r.ancestor_type);
    linked.set(n.type, types);
  }
  for (const [type, types] of linked) {
    const undeclared = undeclaredAncestorTypes(type, types);
    if (undeclared.length > 0) throw new AuthzConfigError(`authz-orm: ${type}: ${undeclaredLinks(type, undeclared)}`);
  }
}

/**
 * Ensures and locks the lock rows a rewrite of `nodes` needs: exclusive on the nodes, shared on the parents their `@Parent`
 * columns name. Returns the parents it read.
 */
export async function lockNodes(driver: OrmDriver, nodes: readonly ResourceRef[], held: HeldLocks): Promise<Map<string, ResourceRef[]>> {
  const todo = unique(nodes, held.exclusive);
  if (todo.length === 0 || !locksRows(driver)) return new Map();
  const known = await readParents(driver, todo);
  const keys = new Set(todo.map((n) => resourceKey(n)));
  const parents = unique([...known.values()].flat(), new Set([...keys, ...held.exclusive, ...held.shared]));
  await ensureLockRows(driver, [...todo, ...parents]);
  await lockRows(driver, todo, 'update');
  await lockRows(driver, parents, 'share');
  for (const k of keys) held.exclusive.add(k);
  for (const p of parents) held.shared.add(resourceKey(p));
  return known;
}

/** Exclusive locks on rows a write rewrites or deletes; a row written before the lock table existed has no lock row yet. */
async function lockExclusive(driver: OrmDriver, below: readonly ResourceRef[], held: HeldLocks): Promise<void> {
  const todo = unique(below, held.exclusive);
  await ensureLockRows(driver, todo);
  await lockRows(driver, todo, 'update');
  for (const n of todo) held.exclusive.add(resourceKey(n));
}

/** Recomputes `roots` and every resource the table lists below them (a move, an insert). */
export async function rebuildFrom(driver: OrmDriver, roots: readonly ResourceRef[], fresh: ReadonlySet<string> = new Set(), held: HeldLocks = noLocksHeld(), read: ReadonlyMap<string, ResourceRef[]> = new Map()): Promise<number> {
  const list = unique(roots);
  if (list.length === 0) return 0;
  const keys = new Set(list.map((n) => resourceKey(n)));
  const known = new Map([...read, ...(await lockNodes(driver, list, held))]);
  // A row a plain insert just wrote has nothing below it; the read would only take gap locks on MySQL.
  const old = list.filter((n) => !fresh.has(resourceKey(n)));
  const below = old.length === 0 ? [] : unique(await readDescendants(driver, old), keys);
  await lockExclusive(driver, below, held);
  return rebuildNodes(driver, [...list, ...below], new Set(), fresh, known);
}

/** Design §6.4 steps 1–2: drop the rows of the deleted resources and recompute what was below them without them. */
export async function removeNodes(driver: OrmDriver, deleted: readonly ResourceRef[]): Promise<void> {
  const list = unique(deleted);
  if (list.length === 0) return;
  const gone = new Set(list.map((n) => resourceKey(n)));
  const held = noLocksHeld();
  await lockExclusive(driver, list, held);
  const below = (await readDescendants(driver, list)).filter((d) => !gone.has(resourceKey(d)));
  await lockExclusive(driver, below, held);
  await deleteRowsOf(list);
  await rebuildNodes(driver, below, gone);
}
