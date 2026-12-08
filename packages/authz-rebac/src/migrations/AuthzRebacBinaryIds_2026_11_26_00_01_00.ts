import { AUTHZ_CONNECTION } from '@spinajs/authz';
import { Migration, OrmException, OrmMigration, RawQuery, sqlDialectOf } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';

/** Per table: the id columns (name, length, the default a MODIFY must restate) and the unique keys that hold any of them. */
interface IdTable {
  readonly columns: readonly (readonly [name: string, length: number, defaultValue?: string])[];
  readonly keys: readonly (readonly string[])[];
}

// No unique key holds these columns: the primary key tuple_key is the sha256 of the tuple.
const TABLES: Readonly<Record<string, IdTable>> = {
  authz_rebac_tuple: { columns: [['object_id', 128], ['subject_id', 128], ['subject_key', 320]], keys: [] },
};

const BIN_0900 = 'utf8mb4_0900_bin';

const onMySql = (connection: OrmDriver): boolean => sqlDialectOf(connection.constructor as abstract new (...args: never[]) => unknown)?.grammar === 'MySQL';

/** utf8mb4_0900_bin where the server has it (MySQL 8: case, accents and trailing blanks all count), else utf8mb4_bin (5.7, MariaDB). */
async function binaryCollation(connection: OrmDriver): Promise<string> {
  const found = await connection.select().from('COLLATIONS').database('information_schema').columns(['COLLATION_NAME']).where({ COLLATION_NAME: BIN_0900 }).asRaw<{ readonly COLLATION_NAME: string }[]>();
  return found.length > 0 ? BIN_0900 : 'utf8mb4_bin';
}

/** The collation a MODIFY without COLLATE gives a column back. */
async function tableCollation(connection: OrmDriver, table: string): Promise<string> {
  const rows = await connection.select().from('TABLES').database('information_schema').columns(['TABLE_COLLATION']).where({ TABLE_NAME: table }).where(RawQuery.create('TABLE_SCHEMA = DATABASE()')).asRaw<{ readonly TABLE_COLLATION: string }[]>();
  return rows[0].TABLE_COLLATION;
}

/** MySQL DDL is not transactional: every key of every table is checked before the first ALTER, which would stop with ER_DUP_ENTRY. */
async function refuseCollisions(connection: OrmDriver, table: string, key: readonly string[], ids: readonly string[], collation: string, step: 'up' | 'down'): Promise<void> {
  // COLLATE on a column of another character set (latin1, the 5.7 and MariaDB default) is error 1253; a collation's
  // name starts with its character set.
  const inTarget = (side: string, c: string): string => `CONVERT(${side}.${c} USING ${collation.split('_')[0]}) COLLATE ${collation}`;
  const same = key.map((c) => (ids.includes(c) ? `${inTarget('a', c)} = ${inTarget('b', c)}` : `a.${c} = b.${c}`)).join(' AND ');
  const today = key.map((c) => `a.${c} = b.${c}`).join(' AND ');
  const rows = await connection
    .select<Record<string, string>[]>()
    .from(table, 'a')
    .columns([...key])
    .whereExist(connection.select().from(table, 'b').where(RawQuery.create(`${same} AND NOT (${today})`)));
  if (rows.length === 0) return;
  throw new OrmException(`${table}: ${step} would make rows one that differ only by case, accents or trailing blanks of ${key.filter((c) => ids.includes(c)).join(', ')}: ${rows.map((r) => JSON.stringify(key.map((c) => r[c]))).join(', ')}; rename or delete one row of each and migrate again; nothing was changed`);
}

async function convert(connection: OrmDriver, collation: string | undefined, step: 'up' | 'down'): Promise<void> {
  // Rows equal byte for byte without padding are equal under any collation, so today's keys already keep them apart.
  // Only a padding target or the folding `down` can make two rows one; the check reads each table pairwise.
  for (const [table, spec] of collation === BIN_0900 ? [] : Object.entries(TABLES)) {
    const target = collation ?? (await tableCollation(connection, table));
    for (const key of spec.keys) await refuseCollisions(connection, table, key, spec.columns.map(([name]) => name), target, step);
  }
  for (const [table, spec] of Object.entries(TABLES)) {
    await connection.schema().alterTable(table, (t) => {
      for (const [name, length, defaultValue] of spec.columns) {
        const column = t.string(name, length).notNull();
        if (defaultValue !== undefined) column.default().value(defaultValue);
        if (collation !== undefined) column.charset('utf8mb4').collation(collation);
        column.modify();
      }
    });
  }
}

/**
 * MySQL compares these columns with the table's collation, by default one that folds case and accents, so `doc:abc`
 * read the tuples of `doc:ABC`. SQLite and PostgreSQL compare them byte for byte already.
 */
@Migration(AUTHZ_CONNECTION)
export class AuthzRebacBinaryIds_2026_11_26_00_01_00 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    if (onMySql(connection)) await convert(connection, await binaryCollation(connection), 'up');
  }

  public async down(connection: OrmDriver): Promise<void> {
    if (onMySql(connection)) await convert(connection, undefined, 'down');
  }
}
