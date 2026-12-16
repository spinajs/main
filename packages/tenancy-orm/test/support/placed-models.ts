import { BelongsTo, Connection, Migration, Model, ModelBase, OrmMigration, Primary, QueryContext, updateModelDescriptor } from '@spinajs/orm';
import type { Orm, OrmDriver, SingleRelation } from '@spinajs/orm';
import type { PostgresOrmDriver } from '@spinajs/orm-postgres';

import { SchemaTenantProvisioner } from '../../src/index.js';
import type { TestTenantModels } from './tenant-models.js';
import { SUITE_TOKEN } from './tenants.js';

/** A shared table: one for every tenant, in the schema of the base connection. */
@Connection('td5')
@Model('td5_users')
export class SharedUser extends ModelBase<SharedUser> {
  @Primary({ generated: 'assigned' })
  public Id: number;

  public Name: string;
}

/** A row-mode tenant table in the shared schema. Declared a tenant model by `declarePlaced()`. */
@Connection('td5')
@Model('td5_accounts')
export class RowAccount extends ModelBase<RowAccount> {
  @Primary({ generated: 'assigned' })
  public Id: number;

  public tenant_id: string;
}

/** A placed table: one per tenant schema. Declared a tenant model by `declarePlaced()`, not by a decorator. */
@Connection('td5')
@Model('td5_invoices')
export class PlacedInvoice extends ModelBase<PlacedInvoice> {
  @Primary({ generated: 'assigned' })
  public Id: number;

  public Total: number;

  public user_id: number;

  @BelongsTo(SharedUser, 'user_id', 'Id')
  public User: SingleRelation<SharedUser>;
}

/** A placed table whose keys name a placed parent and a row-mode parent. */
@Connection('td5')
@Model('td5_lines')
export class PlacedLine extends ModelBase<PlacedLine> {
  @Primary({ generated: 'assigned' })
  public Id: number;

  public invoice_id: number;

  public account_id: number;

  @BelongsTo(PlacedInvoice, 'invoice_id', 'Id')
  public Invoice: SingleRelation<PlacedInvoice>;

  @BelongsTo(RowAccount, 'account_id', 'Id')
  public Account: SingleRelation<RowAccount>;
}

/** A shared table whose rows point at an invoice of the tenant they are read in: a join of a placed table. */
@Connection('td5')
@Model('td5_notes')
export class SharedNote extends ModelBase<SharedNote> {
  @Primary({ generated: 'assigned' })
  public Id: number;

  public invoice_id: number;

  @BelongsTo(PlacedInvoice, 'invoice_id', 'Id')
  public Invoice: SingleRelation<PlacedInvoice>;
}

@Migration('td5')
export class Td5Shared_2026_11_25_00_00_00 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    await connection.schema().createTable('td5_users', (t) => {
      t.int('Id').primaryKey();
      t.string('Name');
    });
    await connection.schema().createTable('td5_accounts', (t) => {
      t.int('Id').primaryKey();
      t.string('tenant_id');
    });
    await connection.schema().createTable('td5_notes', (t) => {
      t.int('Id').primaryKey();
      t.int('invoice_id');
    });
  }

  public down(): Promise<void> {
    return Promise.resolve();
  }
}

export function declarePlaced(models: TestTenantModels): void {
  models.declare(PlacedInvoice, { isolation: 'schema', column: false });
  models.declare(PlacedLine, { isolation: 'schema', column: false });
  models.declare(RowAccount, {});
}

export function forgetPlaced(): void {
  // the columns read from a tenant schema stay on the process-wide descriptor while TableMissing is false: the next
  // boot starts again from the declared ones
  for (const model of [PlacedInvoice, PlacedLine]) {
    updateModelDescriptor(model, (descriptor) => {
      descriptor.TableMissing = undefined;
    });
  }
}

let provisioned = 0;

/**
 * Creates a tenant's schema, marked for `tenant`, with the placed tables in it, as provisioning does. Dropped first: the PGlite instance is
 * shared by every file of one mocha process, and another file may have left a schema of that name.
 */
export async function provisionSchema(orm: Orm, base: PostgresOrmDriver, schema: string, tenant: string): Promise<void> {
  await base.executeOnDb(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`, [], QueryContext.Schema);
  // Marked for the row seedTenant() writes: a tenant connection opens only on its own schema.
  await new SchemaTenantProvisioner().create(base, schema, tenant, SUITE_TOKEN);

  const extra: unknown = base.Options.Options;
  const name = `td5-provision-${++provisioned}`;
  orm.addConnection(name, { ...base.Options, Options: { ...(extra !== null && typeof extra === 'object' ? extra : {}), Schema: [schema] } });
  try {
    const driver = orm.Connections.get(name);
    if (!driver) throw new Error(`connection ${name} was not registered`);
    await driver.schema().createTable('td5_invoices', (t) => {
      t.int('Id').primaryKey();
      t.int('Total');
      t.int('user_id');
    });
    await driver.schema().createTable('td5_lines', (t) => {
      t.int('Id').primaryKey();
      t.int('invoice_id');
      t.int('account_id');
    });
  } finally {
    await orm.removeConnection(name);
  }
}
