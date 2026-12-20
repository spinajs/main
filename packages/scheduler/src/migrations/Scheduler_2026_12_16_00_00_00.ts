import { Migration, OrmDriver, OrmMigration } from '@spinajs/orm';

const TENANT_INDEXES = [
  { table: '__scheduler', name: '__scheduler_tenant', columns: ['Tenant', 'Name'] },
  { table: '__scheduler_run', name: '__scheduler_run_tenant', columns: ['Tenant', 'Id'] },
];

/** `undefined` on a driver that cannot list indexes. */
async function hasIndex(connection: OrmDriver, table: string, name: string): Promise<boolean | undefined> {
  if (connection.supportedFeatures().tableIndexes !== true) return undefined;
  return (await connection.schema().tableIndexes(table)).some((i) => i.name === name);
}

/**
 * Indexes led by `Tenant`: the key of `__scheduler` starts with `Name` and no index of `__scheduler_run` starts with
 * `Tenant`, so reading or deleting one tenant's instances or runs scanned the whole table. MySQL commits each DDL
 * statement, so a second run finishes an interrupted one.
 */
@Migration('default')
export class Scheduler_2026_12_16_00_00_00 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    for (const { table, name, columns } of TENANT_INDEXES) {
      if ((await hasIndex(connection, table, name)) !== true) {
        await connection.index().table(table).name(name).columns(columns);
      }
    }
  }

  public async down(connection: OrmDriver): Promise<void> {
    for (const { table, name } of TENANT_INDEXES) {
      if ((await hasIndex(connection, table, name)) !== false) await connection.index().table(table).name(name).drop();
    }
  }
}
