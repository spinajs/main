import { SqlExpressions } from '@spinajs/orm';
import type { RowLockMode, SqlFragment } from '@spinajs/orm';

export class PostgresSqlExpressions extends SqlExpressions {
  public castText(expression: string): string {
    return `CAST(${expression} AS TEXT)`;
  }

  // Read as a timestamp, node-postgres would place the wall-clock time in the process zone.
  public datetimeText(expression: string): string {
    return `CAST(${expression} AS TEXT)`;
  }

  public contains(haystack: SqlFragment, needle: SqlFragment): SqlFragment {
    return { sql: `strpos(${haystack.sql}, ${needle.sql}) > 0`, bindings: [...haystack.bindings, ...needle.bindings] };
  }

  // The default collations are deterministic.
  public equalsExactly(left: string, right: SqlFragment): SqlFragment {
    return { sql: `${left} = ${right.sql}`, bindings: [...right.bindings] };
  }

  // isfinite misses dates past JavaScript's range (275760-09-13), which pg hands back as an invalid Date.
  public readableDatetime(expression: string): string {
    return `(${expression} IS NOT NULL AND isfinite(${expression}) AND ${expression} <= '275760-09-13T00:00:00Z')`;
  }

  public concat(...parts: string[]): string {
    return parts.join(' || ');
  }

  public rowLock(mode: RowLockMode): string {
    return mode === 'update' ? 'FOR UPDATE' : 'FOR SHARE';
  }
}
