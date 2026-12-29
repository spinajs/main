import { InvalidArgument } from '@spinajs/exceptions';

import { RawQuery } from './builders.js';
import type { SqlFragment } from './interfaces.js';

/** `RowsAffected` of an update, delete or insert result; 0 when the driver did not report a number, so an unknown count never reads as success. */
export function rowsAffected(result: unknown): number {
  const n = (result as { RowsAffected?: unknown } | null | undefined)?.RowsAffected;
  return typeof n === 'number' && Number.isFinite(n) ? n : 0;
}

export function isSqlFragment(value: unknown): value is SqlFragment {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && typeof (value as SqlFragment).sql === 'string' && Array.isArray((value as SqlFragment).bindings);
}

const TRUE: SqlFragment = Object.freeze({ sql: '1 = 1', bindings: Object.freeze([]) });
const FALSE: SqlFragment = Object.freeze({ sql: '1 = 0', bindings: Object.freeze([]) });

function template<R = unknown>(strings: TemplateStringsArray, ...values: unknown[]): SqlFragment<R> {
  let text = strings[0];
  const bindings: unknown[] = [];
  values.forEach((v, i) => {
    if (isSqlFragment(v)) {
      text += v.sql;
      bindings.push(...v.bindings);
    } else if (Array.isArray(v)) {
      if (v.length === 0) throw new InvalidArgument('sql: an empty list cannot be bound, it would render `IN ()`');
      text += v.map(() => '?').join(', ');
      bindings.push(...v);
    } else {
      text += '?';
      bindings.push(v);
    }
    text += strings[i + 1];
  });
  return { sql: text, bindings };
}

function connect(parts: readonly SqlFragment[], op: 'AND' | 'OR', empty: SqlFragment): SqlFragment {
  if (parts.length === 0) return empty;
  if (parts.length === 1) return parts[0];
  return { sql: parts.map((p) => `(${p.sql})`).join(` ${op} `), bindings: parts.flatMap((p) => [...p.bindings]) };
}

/**
 * Tagged template for SQL with bindings: a nested fragment is inlined, an array becomes `?, ?, …`, any other value one `?`.
 * Identifiers are not quoted: pass them through `sql.raw`.
 */
export const sql = Object.assign(template, {
  raw: (text: string): SqlFragment => ({ sql: text, bindings: [] }),
  /** Concatenates the fragments with `separator`, nothing parenthesised. */
  join: (parts: readonly SqlFragment[], separator: string): SqlFragment => ({ sql: parts.map((p) => p.sql).join(separator), bindings: parts.flatMap((p) => [...p.bindings]) }),
  /** Each part parenthesised and ANDed; no parts is TRUE. */
  and: (parts: readonly SqlFragment[]): SqlFragment => connect(parts, 'AND', TRUE),
  /** Each part parenthesised and ORed; no parts is FALSE. */
  or: (parts: readonly SqlFragment[]): SqlFragment => connect(parts, 'OR', FALSE),
  /** `1 = 1`: portable, mssql has no boolean literals. */
  TRUE,
  /** `1 = 0`: portable, mssql has no boolean literals. */
  FALSE,
});

export function toRawQuery(fragment: SqlFragment): RawQuery {
  return RawQuery.create(fragment.sql, [...fragment.bindings]);
}

/** A counter that is true on every `n`-th call, e.g. to purge stale rows now and then from a hot path. */
export function everyNthCall(n: number): () => boolean {
  if (!Number.isInteger(n) || n < 1) throw new InvalidArgument(`everyNthCall: n must be a positive integer, got ${String(n)}`);
  let calls = 0;
  return () => {
    calls = (calls + 1) % n;
    return calls === 0;
  };
}
