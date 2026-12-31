import { arrayOrEmpty } from '@spinajs/util';
import type { SqlNode } from './parse.js';
import { asNode, nameKey, nameOf } from './resolve.js';

/** A tenant table a statement reads or writes with no predicate on its tenant column. */
export interface UnconfinedTable {
  table: string;
  column: string;
}

interface TableRef {
  table: string;
  alias: string;
}

const STATEMENTS: ReadonlySet<string> = new Set(['select', 'insert', 'replace', 'update', 'delete', 'truncate']);
const CONFINING: ReadonlySet<string> = new Set(['=', 'IN']);

/** `a AND (b AND c)` gives a, b and c; an OR, a NOT or anything else is one term. */
function conjuncts(value: unknown): SqlNode[] {
  const node = asNode(value);
  if (node === undefined) return [];
  if (node.type === 'binary_expr' && String(node.operator).toUpperCase() === 'AND') return [...conjuncts(node.left), ...conjuncts(node.right)];
  return [node];
}

/** The FROM, target and join items of a statement, as `sql/infer.ts` reads them per statement kind. */
function tableItems(node: SqlNode): readonly unknown[] {
  if (node.type === 'select') return arrayOrEmpty(node.from);
  if (node.type === 'update') return [...arrayOrEmpty(node.table), ...arrayOrEmpty(node.from)];
  if (node.type === 'delete') return arrayOrEmpty(node.from ?? node.table);
  // A TRUNCATE has no WHERE, so its tables are never confined.
  if (node.type === 'truncate') return arrayOrEmpty(node.name);
  return arrayOrEmpty(node.table);
}

/** The tenant tables among a statement's own sources; a CTE of the same name is no table. */
function tenantRefs(items: readonly unknown[], columns: ReadonlyMap<string, string>, ctes: ReadonlySet<string>): TableRef[] {
  const out: TableRef[] = [];
  for (const item of items.map(asNode)) {
    const table = item === undefined ? undefined : nameOf(item.table);
    if (item === undefined || table === undefined || ctes.has(nameKey(table)) || !columns.has(nameKey(table))) continue;
    const alias = nameOf(item.as) ?? table;
    if (!out.some((r) => nameKey(r.alias) === nameKey(alias))) out.push({ table, alias });
  }
  return out;
}

/** The one tenant table whose tenant column `value` names: by alias or table name, or unqualified when one table has that column. */
function namedRef(value: unknown, refs: readonly TableRef[], columns: ReadonlyMap<string, string>): TableRef | undefined {
  const node = asNode(value);
  const column = node?.type === 'column_ref' ? nameOf(node.column) : undefined;
  if (node === undefined || column === undefined) return undefined;
  const qualifier = nameOf(node.table);
  const candidates = qualifier === undefined ? refs : refs.filter((r) => nameKey(qualifier) === nameKey(r.alias) || nameKey(qualifier) === nameKey(r.table));
  const named = candidates.filter((r) => nameKey(columns.get(nameKey(r.table)) ?? '') === nameKey(column));
  return named.length === 1 ? named[0] : undefined;
}

/**
 * `t.col = x` confines `t` unless `x` is the tenant column of another table of the statement, which only links the two (J-D8).
 * `seed`: tables already confined, which a link can extend.
 */
function confinedRefs(terms: readonly SqlNode[], refs: readonly TableRef[], columns: ReadonlyMap<string, string>, seed: ReadonlySet<TableRef> = new Set()): Set<TableRef> {
  const confined = new Set<TableRef>(seed);
  const links: Array<[TableRef, TableRef]> = [];
  for (const term of terms) {
    if (term.type !== 'binary_expr' || !CONFINING.has(String(term.operator).toUpperCase())) continue;
    const left = namedRef(term.left, refs, columns);
    const right = namedRef(term.right, refs, columns);
    if (left !== undefined && right !== undefined) links.push([left, right]);
    else if (left !== undefined) confined.add(left);
    else if (right !== undefined) confined.add(right);
  }
  let grew = links.length > 0;
  while (grew) {
    grew = false;
    for (const [a, b] of links) {
      if (confined.has(a) === confined.has(b)) continue;
      confined.add(a);
      confined.add(b);
      grew = true;
    }
  }
  return confined;
}

const namesColumn = (node: SqlNode, column: string): boolean => {
  const names = arrayOrEmpty(node.columns).map(nameOf);
  return names.length === 0 || names.some((name) => name !== undefined && nameKey(name) === nameKey(column));
};

/** The join keyword of a FROM item in upper case, as `sql/infer.ts` reads it (`fromSources`). */
const joinOf = (item: SqlNode): string => (typeof item.join === 'string' ? item.join.toUpperCase() : '');
const isOuter = (item: SqlNode): boolean => /LEFT|RIGHT|FULL/.test(joinOf(item));

/**
 * The tables a statement confines. WHERE and the ON of an inner join filter the rows of every table. The ON of an outer
 * join keeps the rows of its preserved side: it confines only the table a LEFT join adds, and no table of a RIGHT or FULL
 * join. A link found in one clause can extend what another confined, so both are read until nothing is added.
 */
function confinedIn(node: SqlNode, items: readonly SqlNode[], refs: readonly TableRef[], columns: ReadonlyMap<string, string>): Set<TableRef> {
  const everywhere = [node.where, ...items.filter((item) => !isOuter(item)).map((item) => item.on)].flatMap(conjuncts);
  const added = items.filter((item) => joinOf(item).includes('LEFT'));
  let confined = new Set<TableRef>();
  for (let before = -1; before !== confined.size; ) {
    before = confined.size;
    confined = confinedRefs(everywhere, refs, columns, confined);
    for (const item of added) {
      const alias = nameOf(item.as) ?? nameOf(item.table);
      const own = alias === undefined ? undefined : refs.find((r) => nameKey(r.alias) === nameKey(alias));
      if (own !== undefined && confinedRefs(conjuncts(item.on), refs, columns, confined).has(own)) confined.add(own);
    }
  }
  return confined;
}

function checkStatement(node: SqlNode, columns: ReadonlyMap<string, string>, ctes: ReadonlySet<string>, out: Map<string, UnconfinedTable>): void {
  const items = tableItems(node);
  const refs = tenantRefs(items, columns, ctes);
  if (refs.length === 0) return;
  const writes = node.type === 'insert' || node.type === 'replace';
  const sources = items.map(asNode).filter((item): item is SqlNode => item !== undefined);
  const confined = writes ? new Set<TableRef>() : confinedIn(node, sources, refs, columns);
  for (const ref of refs) {
    const column = columns.get(nameKey(ref.table)) ?? '';
    const ok = writes ? namesColumn(node, column) : confined.has(ref);
    if (!ok && !out.has(nameKey(ref.table))) out.set(nameKey(ref.table), { table: ref.table, column });
  }
}

/**
 * The tenant tables (`columns`: table name in lower case to its tenant column) that a parsed statement, or a statement
 * nested in it (a sub-select, a CTE body, a union member), reads or writes without a tenant predicate (J-D8).
 */
export function unconfinedTables(statements: readonly SqlNode[], columns: ReadonlyMap<string, string>): UnconfinedTable[] {
  const out = new Map<string, UnconfinedTable>();
  const ctes = new Set<string>();
  const visit = (value: unknown): void => {
    const list: unknown[] = Array.isArray(value) ? value : [value];
    for (const node of list.map(asNode)) {
      if (node === undefined) continue;
      for (const cte of arrayOrEmpty(node.with).map(asNode)) {
        const name = cte === undefined ? undefined : nameOf(cte.name);
        if (name !== undefined) ctes.add(nameKey(name));
      }
      if (STATEMENTS.has(String(node.type))) checkStatement(node, columns, ctes, out);
      Object.values(node).forEach(visit);
    }
  };
  visit(statements);
  return [...out.values()];
}
