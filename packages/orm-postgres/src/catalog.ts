import type { PolicyFilter } from '@spinajs/orm';

/** `EXISTS` over the row level security policies of a table; `quotedTable` is bound as text and cast to regclass. */
export function policiesExist(quotedTable: string, filter: PolicyFilter = {}): { sql: string; bindings: string[] } {
  const where = ['polrelid = ?::regclass'];
  if (filter.permissive !== undefined) where.push(filter.permissive ? 'polpermissive' : 'NOT polpermissive');
  const except = filter.except ?? [];
  if (except.length > 0) where.push(`polname NOT IN (${except.map(() => '?').join(', ')})`);
  return { sql: `EXISTS (SELECT 1 FROM pg_catalog.pg_policy WHERE ${where.join(' AND ')})`, bindings: [quotedTable, ...except] };
}
