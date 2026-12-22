import type { DescribedRead, IQueryStatement, ISelectQueryBuilder, PrincipalRead, SelectQueryBuilder } from '@spinajs/orm';
import { unique } from '@spinajs/util';

type Reads = Readonly<Record<string, PrincipalRead>>;
type SelectParts = Pick<ISelectQueryBuilder, 'Statements' | 'JoinStatements' | 'getColumns' | 'Relations'>;

// The ORM walks sub-queries the same way (orm/src/builders/embedded.ts) but keeps the walk to itself: it holds no read logic for a feature.
function statementsOf(query: SelectParts): IQueryStatement[] {
  const pending = query.Relations.flatMap((relation) => {
    const waiting = relation.pendingQuery?.();
    return waiting === undefined ? [] : statementsOf(waiting);
  });

  return [...query.Statements, ...query.JoinStatements, ...query.getColumns(), ...pending];
}

/** The selects `statements` compile into their SQL as sub-queries; a select nested in one of those belongs to that one. */
function embeddedIn(statements: readonly IQueryStatement[], found: SelectQueryBuilder[] = []): SelectQueryBuilder[] {
  for (const statement of statements) {
    if (statement.SubQuery !== undefined) {
      found.push(statement.SubQuery);
    }

    const nested = statement.nested?.();
    if (nested !== undefined) {
      embeddedIn(nested, found);
    }
  }

  return found;
}

/** One source's read across a statement and the selects it embeds: a part that is not described leaves the whole undescribed. */
function combined(own: PrincipalRead | undefined, inner: readonly (PrincipalRead | undefined)[]): PrincipalRead | undefined {
  // The ORM adds an embedded select's sources to the statement's own, and a source writes its read wherever it filters:
  // a source with no read on the statement itself came from its sub-queries only.
  const parts = own === undefined ? inner : [own, ...inner];
  const described: DescribedRead[] = [];
  const refused: string[] = [];
  let uncached: string | undefined;
  for (const read of parts) {
    if (read === undefined) return undefined;
    if (read.kind === 'read') described.push(read);
    else if (read.kind === 'refused') refused.push(read.reason);
    else uncached ??= read.reason;
  }
  if (refused.length > 0) return { kind: 'refused', reason: refused.join('; ') };
  if (uncached !== undefined) return { kind: 'uncached', reason: uncached };
  return {
    kind: 'read',
    key: JSON.stringify(described.map((read) => read.key)),
    tags: unique(described.flatMap((read) => read.tags)),
    ttlMs: Math.min(...described.map((read) => read.ttlMs)),
    statements: own?.kind === 'read' ? own.statements : [],
  };
}

/**
 * What each source of `principalScopes` read for this select and every select it embeds (CZ3K9); undefined when no source
 * described anything. Ask after the before hooks ran, where the sources write their reads: a result cache's lookup does.
 */
export function combinedReads(query: SelectQueryBuilder): Reads | undefined {
  const inner = embeddedIn(statementsOf(query)).map((select) => ({ scopes: select.Context.principalScopes ?? [], reads: combinedReads(select) }));
  const out: [string, PrincipalRead][] = [];
  for (const source of query.Context.principalScopes ?? []) {
    const own = query.Context.principalReads?.[source];
    const theirs = inner.filter((select) => select.scopes.includes(source)).map((select) => select.reads?.[source]);
    const read = theirs.length === 0 ? own : combined(own, theirs);
    if (read !== undefined) out.push([source, read]);
  }

  return out.length === 0 ? undefined : Object.fromEntries(out);
}
