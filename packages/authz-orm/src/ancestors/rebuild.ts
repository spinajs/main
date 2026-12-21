import { AuthzConfigError, resourceKey } from '@spinajs/authz';
import { ConcurrencyConflict } from '@spinajs/exceptions';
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
export async function rebuildNodes(driver: OrmDriver, nodes: readonly ResourceRef[], gone: ReadonlySet<string> = new Set(), fresh: ReadonlySet<string> = new Set(), known: ReadonlyMap<string, ResourceRef[]> = new Map(), below: ReadonlySet<string> = new Set()): Promise<number> {
  const list = unique(nodes, gone);
  if (list.length === 0) return 0;
  const keys = new Set(list.map((n) => resourceKey(n)));
  const skip = new Set([...keys, ...gone]);
  const named = new Map(known);
  // A descendant's direct parents are its depth-1 rows, read share-locked: on MySQL a plain read of its parent column
  // would come from the snapshot opened before the lock waits, missing a move that committed meanwhile.
  const viaTable = locksRows(driver) ? list.filter((n) => !named.has(resourceKey(n)) && below.has(resourceKey(n))) : [];
  if (viaTable.length > 0) {
    for (const n of viaTable) named.set(resourceKey(n), []);
    for (const [k, rs] of await readAncestors(viaTable, driver)) named.set(k, rs.filter((r) => Number(r.depth) === 1).map((r) => ({ type: r.ancestor_type, id: r.ancestor_id })));
  }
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

/** Rounds of re-reading the ancestor chain before a write gives up. Package-internal; tests lower it. */
export const CHAIN_LOCK_ROUNDS = { max: 8 };

/** Shared locks on every ancestor of `roots`, re-read until no new one appears: a move above may commit while a lock waits. */
export async function lockChain(driver: OrmDriver, roots: readonly ResourceRef[], held: HeldLocks): Promise<void> {
  if (roots.length === 0 || !locksRows(driver)) return;
  for (let round = 0; ; round++) {
    const rows = await readAncestors(roots, driver);
    const above = unique([...rows.values()].flat().map((r) => ({ type: r.ancestor_type, id: r.ancestor_id })), new Set([...held.exclusive, ...held.shared]));
    if (above.length === 0) return;
    if (round >= CHAIN_LOCK_ROUNDS.max) throw new ConcurrencyConflict(`authz-orm: the ancestors of ${roots.map((r) => resourceKey(r)).join(', ')} kept changing while a write locked them; retry the write`);
    await ensureLockRows(driver, above);
    await lockRows(driver, above, 'share');
    for (const a of above) held.shared.add(resourceKey(a));
  }
}

/**
 * Ensures and locks the lock rows a rewrite of `nodes` needs: exclusive on the nodes, shared on the parents their `@Parent`
 * columns name. Returns the parents it used: `read` for the nodes it has, read from the class tables for the others.
 */
export async function lockNodes(driver: OrmDriver, nodes: readonly ResourceRef[], held: HeldLocks, fresh: ReadonlySet<string> = new Set(), read: ReadonlyMap<string, ResourceRef[]> = new Map()): Promise<Map<string, ResourceRef[]>> {
  const todo = unique(nodes, held.exclusive);
  if (todo.length === 0 || !locksRows(driver)) return new Map();
  // On MySQL a plain read here would open the REPEATABLE READ snapshot before the lock waits below, so every later
  // plain read (readExisting of the parents) would miss what the waits were for.
  const known = new Map<string, ResourceRef[]>();
  for (const n of todo) {
    const parents = read.get(resourceKey(n));
    if (parents !== undefined) known.set(resourceKey(n), parents);
  }
  for (const [k, v] of await readParents(driver, todo.filter((n) => !known.has(resourceKey(n))))) known.set(k, v);
  const keys = new Set(todo.map((n) => resourceKey(n)));
  const parents = unique([...known.values()].flat(), new Set([...keys, ...held.exclusive, ...held.shared]));
  await ensureLockRows(driver, [...todo, ...parents]);
  await lockRows(driver, todo, 'update');
  await lockRows(driver, parents, 'share');
  for (const k of keys) held.exclusive.add(k);
  for (const p of parents) held.shared.add(resourceKey(p));
  await lockChain(driver, [...parents, ...todo.filter((n) => !fresh.has(resourceKey(n)))], held);
  return known;
}

/** Exclusive locks on rows a write rewrites or deletes; a row written before the lock table existed has no lock row yet. */
async function lockExclusive(driver: OrmDriver, below: readonly ResourceRef[], held: HeldLocks): Promise<void> {
  const todo = unique(below, held.exclusive);
  await ensureLockRows(driver, todo);
  await lockRows(driver, todo, 'update');
  for (const n of todo) held.exclusive.add(resourceKey(n));
}

/** Recomputes `roots` and every resource the table lists below them (a move, an insert). `read`: parents already known, by resource key. */
export async function rebuildFrom(driver: OrmDriver, roots: readonly ResourceRef[], fresh: ReadonlySet<string> = new Set(), held: HeldLocks = noLocksHeld(), read: ReadonlyMap<string, ResourceRef[]> = new Map()): Promise<number> {
  const list = unique(roots);
  if (list.length === 0) return 0;
  const keys = new Set(list.map((n) => resourceKey(n)));
  const known = new Map([...read, ...(await lockNodes(driver, list, held, fresh, read))]);
  // A row a plain insert just wrote has nothing below it (one of a partial type may, and is never `fresh`); the read would only take gap locks on MySQL.
  const old = list.filter((n) => !fresh.has(resourceKey(n)));
  const below = old.length === 0 ? [] : unique(await readDescendants(driver, old), keys);
  await lockExclusive(driver, below, held);
  return rebuildNodes(driver, [...list, ...below], new Set(), fresh, known, new Set(below.map((n) => resourceKey(n))));
}

/** Exclusive locks on `nodes` and on everything the table lists below them, taken before any plain read; returns what is below. */
async function lockSubtrees(driver: OrmDriver, nodes: readonly ResourceRef[], held: HeldLocks): Promise<ResourceRef[]> {
  const keys = new Set(nodes.map((n) => resourceKey(n)));
  await lockExclusive(driver, nodes, held);
  const below = (await readDescendants(driver, nodes)).filter((d) => !keys.has(resourceKey(d)));
  await lockExclusive(driver, below, held);
  return below;
}

/**
 * Recomputes the resources of a partial type whose rows were deleted, and everything below them. Unlike `rebuildFrom`,
 * which reads the parents of its roots before it locks them, it locks first, as `removeNodes` does: the parents left are
 * those another table of the type names, and a plain read before a lock wait would fix MySQL's snapshot too early.
 */
export async function displaceNodes(driver: OrmDriver, deleted: readonly ResourceRef[], held: HeldLocks): Promise<void> {
  const list = unique(deleted);
  if (list.length === 0) return;
  const below = await lockSubtrees(driver, list, held);
  const known = new Map([...list.map((n): [string, ResourceRef[]] => [resourceKey(n), []]), ...(await readParents(driver, list))]);
  if (locksRows(driver)) {
    const parents = unique([...known.values()].flat(), new Set([...held.exclusive, ...held.shared]));
    await ensureLockRows(driver, parents);
    await lockRows(driver, parents, 'share');
    for (const p of parents) held.shared.add(resourceKey(p));
    await lockChain(driver, parents, held);
  }
  await rebuildNodes(driver, [...list, ...below], new Set(), new Set(), known, new Set(below.map((n) => resourceKey(n))));
}

/** Design §6.4 steps 1–2: drop the rows of the deleted resources and recompute what was below them without them. */
export async function removeNodes(driver: OrmDriver, deleted: readonly ResourceRef[]): Promise<void> {
  const list = unique(deleted);
  if (list.length === 0) return;
  const gone = new Set(list.map((n) => resourceKey(n)));
  const below = await lockSubtrees(driver, list, noLocksHeld());
  await deleteRowsOf(list);
  await rebuildNodes(driver, below, gone, new Set(), new Map(), new Set(below.map((n) => resourceKey(n))));
}
