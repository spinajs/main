/** `EXISTS` over the row level security policies of a table; `quotedTable` is bound as text and cast to regclass. */
export function policiesExist(quotedTable: string): { sql: string; bindings: string[] } {
  return { sql: 'EXISTS (SELECT 1 FROM pg_catalog.pg_policy WHERE polrelid = ?::regclass)', bindings: [quotedTable] };
}
