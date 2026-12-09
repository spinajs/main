import { DefaultMigrationService, OrmException, QueryContext } from '@spinajs/orm';
import type { IMigrationRecord, TableQueryBuilder } from '@spinajs/orm';
import type { MsSqlOrmDriver } from './index.js';
import { connectionSchema, msSqlEscapeIdentifier } from './statements.js';

/**
 * Refuses to run when `Options.Schema` is set and a migration table sits only in another schema of the database.
 * The probe sees `Options.Schema` only, so such a table would read as absent: a second, empty history would be
 * created and every migration run again.
 */
export class MsSqlMigrationService extends DefaultMigrationService {
  protected declare driver: MsSqlOrmDriver;

  protected async createTableIfAbsent(name: string, columns: (t: TableQueryBuilder) => void): Promise<boolean> {
    await this.refuseTableInOtherSchema(name);
    return super.createTableIfAbsent(name, columns);
  }

  protected async readOnlyRecords(): Promise<IMigrationRecord[]> {
    await this.refuseTableInOtherSchema(this.table);
    return super.readOnlyRecords();
  }

  private async refuseTableInOtherSchema(name: string): Promise<void> {
    const schema = connectionSchema(this.driver.Options);
    if (!schema) return;

    const rows: Array<{ s: string }> = await this.driver.executeOnDb(
      'SELECT TABLE_SCHEMA AS s FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_NAME=? AND NOT EXISTS (SELECT 1 FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_NAME=? AND TABLE_SCHEMA=?) ORDER BY TABLE_SCHEMA',
      [name, name, schema],
      QueryContext.Select,
    );

    if (rows.length === 0) return;

    const found = rows.map((r) => r.s).join(', ');
    throw new OrmException(
      `Migration table ${name} of connection ${this.driver.Options.Name} is in schema ${found}, but Options.Schema is ${schema}: move ${this.table} and ${this.lockTable} there first ( ALTER SCHEMA ${msSqlEscapeIdentifier(schema)} TRANSFER ${msSqlEscapeIdentifier(rows[0].s)}.${msSqlEscapeIdentifier(name)} ) or remove Options.Schema`,
    );
  }
}
