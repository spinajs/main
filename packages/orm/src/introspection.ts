/** One index of a live table. The primary key is reported as an index too, with `primary: true`. */
export interface LiveIndex {
  name: string;
  /** In key order. */
  columns: string[];
  unique: boolean;
  primary: boolean;
  /** A part is an expression or a column prefix: `columns` does not name exactly what the index compares. */
  inexact?: boolean;
  /** A unique index that treats NULLs as equal; reported only by a driver that reads it. */
  nullsNotDistinct?: boolean;
}

/** One column of a live foreign key; a composite key is one entry per column, in key order. */
export interface LiveForeignKey {
  name: string;
  column: string;
  /** The referenced table. */
  table: string;
  /** The referenced column. */
  references: string;
  /** `NO ACTION`, `RESTRICT`, `CASCADE`, `SET NULL` or `SET DEFAULT`. */
  onDelete?: string;
  onUpdate?: string;
}

/** One column of one index, as a catalog query returns it, in key order. */
export interface IndexColumnRow {
  name: string;
  /** Null for an expression part, which `columns` leaves out. */
  column: string | null;
  unique: boolean;
  primary: boolean;
  /** Only a prefix of the column is indexed. */
  prefix?: boolean;
  nullsNotDistinct?: boolean;
}

export function compareByName(a: { name: string }, b: { name: string }): number {
  if (a.name === b.name) {
    return 0;
  }
  return a.name < b.name ? -1 : 1;
}

export function groupIndexColumns(rows: readonly IndexColumnRow[]): LiveIndex[] {
  const byName = new Map<string, LiveIndex>();
  for (const row of rows) {
    const index: LiveIndex = byName.get(row.name) ?? { name: row.name, columns: [], unique: row.unique, primary: row.primary, ...(row.nullsNotDistinct ? { nullsNotDistinct: true } : {}) };
    if (row.column !== null) index.columns.push(row.column);
    if (row.column === null || row.prefix === true) index.inexact = true;
    byName.set(row.name, index);
  }

  return [...byName.values()].sort(compareByName);
}

/** `NO_ACTION` ( SQL Server ) and `no action` become `NO ACTION`. */
export function referentialRule(value: string | null | undefined): string | undefined {
  return value ? value.replace(/_/g, ' ').toUpperCase() : undefined;
}
