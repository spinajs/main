import 'mocha';
import { expect } from 'chai';
import { CustomFieldDefinitions, registerCustomFields } from '@spinajs/custom-fields';
import { Connection, HasMany, Hidden, MetadataModel, MetadataRelation, Model, ModelBase, Primary, QueryContext, updateModelDescriptor } from '@spinajs/orm';
import { PgliteOrmDriver } from '@spinajs/orm-pglite';
import { forEachTenant } from '@spinajs/tenancy';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';
import { createTestDatabase } from '@spinajs/testing-orm';

import '../../src/custom-fields/index.js';
import { SchemaTenantProvisioner, Tenant, tenantRouter } from '../../src/index.js';
import { inTenant } from '../support/scope.js';
import { SUITE_TOKEN, seedTenant } from '../support/tenants.js';

// Not on `default`: the sqlite suites of this mocha process cannot serve a schema-mode model there.
@Connection('cfs')
@Model('cfs_customers_metadata')
@Tenant({ isolation: 'schema', column: false })
export class PlacedMeta extends MetadataModel<PlacedMeta> {
  @Hidden()
  public customer_id: number;
}

@Connection('cfs')
@Model('cfs_customers')
@Tenant({ isolation: 'schema', column: false })
export class PlacedCustomer extends ModelBase<PlacedCustomer> {
  @Primary()
  public Id: number;

  @Hidden()
  @HasMany(PlacedMeta, { foreignKey: 'customer_id' })
  public Metadata: MetadataRelation<PlacedMeta, PlacedCustomer>;
}

registerCustomFields(PlacedCustomer);

const TENANTS = ['cfs_a', 'cfs_b'];

/** What provisioning in another process leaves: this process has read no table of the tenants. */
async function addTenant(base: PgliteOrmDriver, tenant: string): Promise<void> {
  const schema = `t_${tenant}`;
  const run = (sql: string) => base.executeOnDb(sql, [], QueryContext.Schema);
  await run(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
  await new SchemaTenantProvisioner().create(base, schema, tenant, SUITE_TOKEN);
  await run(`CREATE TABLE "${schema}".cfs_customers ("Id" serial PRIMARY KEY)`);
  await run(`CREATE TABLE "${schema}".cfs_customers_metadata ("Id" serial PRIMARY KEY, "Key" varchar(255) NOT NULL, "Type" varchar(16) NOT NULL, "Value" text, customer_id int NOT NULL)`);
  await run(`INSERT INTO "${schema}".cfs_customers DEFAULT VALUES`);
  await run(`INSERT INTO "${schema}".cfs_customers_metadata ("Key", "Type", "Value", customer_id) VALUES ('cf:color', 'string', 'of ${tenant}', 1)`);
  await seedTenant({ id: tenant, placement: { kind: 'schema', schema } });
}

describe('custom fields of a schema-mode model', function () {
  this.timeout(60_000);
  let app: TestApp;
  let base: PgliteOrmDriver;
  let close: () => Promise<void>;

  before(async () => {
    const db = await createTestDatabase({ connection: 'cfs' });
    app = await createTestApp({
      config: {
        logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'error', target: 'Empty' }] },
        db: { DefaultConnection: 'cfs', StrictTableCheck: false, Connections: [db.config], Aliases: { tenancy: 'cfs' } },
        tenancy: { registry: 'DbTenantRegistry', registryCacheMs: 0 },
      },
      register: (container) => {
        container.register(PgliteOrmDriver).as('orm-driver-pglite');
      },
    });
    close = async () => {
      await app.dispose();
      await db.dispose();
    };
    const orm = await db.migrate(app.container);
    const connection = orm.Connections.get('cfs');
    if (!(connection instanceof PgliteOrmDriver)) throw new Error('cfs is no PGlite connection');
    base = connection;
    for (const tenant of TENANTS) await addTenant(base, tenant);
    expect(tenantRouter()?.columnsKnown(orm)).to.eq(false);
  });

  after(async () => {
    // The PGlite instance and the descriptors outlive this file.
    for (const tenant of TENANTS) await base?.executeOnDb(`DROP SCHEMA IF EXISTS "t_${tenant}" CASCADE`, [], QueryContext.Schema);
    await close?.();
    for (const model of [PlacedMeta, PlacedCustomer]) {
      updateModelDescriptor(model, (descriptor) => {
        descriptor.TableMissing = undefined;
      });
    }
  });

  it('are defined and renamed per tenant before any other statement read the tables', async () => {
    const definitions = await app.resolve(CustomFieldDefinitions);

    const report = await forEachTenant(async () => {
      await definitions.define('cfs_customers', { key: 'color', type: 'string', labels: { en: 'Color' } });
    });
    expect(report).to.deep.eq({ total: 2, succeeded: 2, failed: [] });

    await inTenant('cfs_a', () => definitions.change('cfs_customers', 'color', { key: 'shade' }));
    const keys = await Promise.all(TENANTS.map((tenant) => inTenant(tenant, async () => (await PlacedMeta.query()).map((row) => row.Key))));
    expect(keys).to.deep.eq([['cf:shade'], ['cf:color']]);
  });
});
