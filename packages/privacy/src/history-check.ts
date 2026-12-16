import { DI } from '@spinajs/di';
import { InvalidOperation } from '@spinajs/exceptions';
import { DeleteQueryBuilder, UpdateQueryBuilder, WriteObserver, createQuery, writeStatementOf } from '@spinajs/orm';
import type { Constructor } from '@spinajs/di';
import type { ModelBase, QueryBuilder, WriteStatement } from '@spinajs/orm';

import { PrivacyConfigError } from './errors.js';
import { PrivacyListener } from './listener.js';

export interface PlannedStatement {
  readonly id: string;
  readonly model: Constructor<ModelBase>;
  /** The columns an update writes; undefined for a delete. */
  readonly columns?: readonly string[];
}

function builderOf(s: PlannedStatement): QueryBuilder {
  if (s.columns === undefined) return createQuery(s.model, DeleteQueryBuilder).query;
  const { query } = createQuery(s.model, UpdateQueryBuilder);
  query.update(Object.fromEntries(s.columns.map((c) => [c, null])));
  return query;
}

function statementOf(s: PlannedStatement): WriteStatement {
  const statement = writeStatementOf(builderOf(s));
  if (statement === undefined) throw new InvalidOperation(`privacy: the history check built a statement of ${s.id} with no model`);
  return statement;
}

/** The models whose writes a history-keeping `WriteObserver` takes, asked as authz-orm's history guard asks. */
function keptInHistory(statements: readonly PlannedStatement[]): string[] {
  const kept = new Set<string>();
  for (const s of statements) {
    const statement = statementOf(s);
    const observers: WriteObserver[] = DI.resolve(Array.ofType(WriteObserver).for<WriteStatement>(statement)) ?? [];
    if (observers.some((o) => o.keepsHistory === true && o.interest(statement) !== undefined)) kept.add(s.id);
  }
  return [...kept];
}

/** Refusal 1d: personal data an erasure or a retention run writes would stay in a history trail that no required listener erases. */
export async function historyCheck(statements: readonly PlannedStatement[], what: 'erasure' | 'retention' = 'erasure'): Promise<void> {
  const kept = keptInHistory(statements);
  if (kept.length === 0) return;
  const listeners = (await DI.resolve(Array.ofType(PrivacyListener))) ?? [];
  if (listeners.some((l) => l.required === true && l.erasesAudit === true)) return;
  throw new PrivacyConfigError(`${what} would leave personal data in the history trail (${kept.join(', ')}); import @spinajs/privacy/audit`);
}
