import 'mocha';
import { expect } from 'chai';
import { Column, Connection, HasMany, MetadataModel, MetadataRelation, Migration, Model, ModelBase, OrmMigration, Primary } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';
import type { TestApp } from '@spinajs/testing';
import { Tenant } from '../src/index.js';
import { bootApp } from './support/app.js';
import { everywhere, inTenant } from './support/scope.js';

@Connection('default')
@Model('device_meta')
@Tenant()
export class DeviceMeta extends MetadataModel<DeviceMeta> {
  @Column({ family: 'text', length: 64 })
  public tenant_id: string;

  public device_id: number;
}

// Shared by the tenants, so its metadata keys exist once per tenant.
@Connection('default')
@Model('device')
export class Device extends ModelBase<Device> {
  @Primary()
  public Id: number;

  public name: string;

  @HasMany(DeviceMeta, { foreignKey: 'device_id', primaryKey: 'Id' })
  public Metadata: MetadataRelation<DeviceMeta, Device>;
}

@Migration('default')
export class TenantMetadataTest_2026_12_31_00_00_00 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    await connection.schema().createTable('device', (table) => {
      table.int('Id').primaryKey().autoIncrement();
      table.string('name', 64).notNull();
    });
    await connection.schema().createTable('device_meta', (table) => {
      table.int('Id').primaryKey().autoIncrement();
      table.string('tenant_id', 64).notNull();
      table.string('Key', 255).notNull();
      table.string('Type', 16).notNull();
      table.text('Value');
      table.int('device_id').notNull();
    });
  }

  public async down(connection: OrmDriver): Promise<void> {
    await connection.schema().dropTable('device_meta');
    await connection.schema().dropTable('device');
  }
}

describe('metadata of a tenant model, written without populate()', function () {
  this.timeout(30_000);

  let app: TestApp;
  let deviceId: number;

  before(async () => {
    app = await bootApp();
    const device = new Device({ name: 'printer' });
    await device.insert();
    deviceId = device.Id;
  });

  after(async () => {
    await app?.dispose();
  });

  beforeEach(async () => {
    await everywhere(() => DeviceMeta.destroy().where('Id', '>', 0));
    for (const tenant of ['t1', 't2']) {
      await inTenant(tenant, async () => {
        const device = await Device.getOrFail(deviceId);
        device.Metadata['color'] = `of ${tenant}`;
        await device.Metadata.update();
      });
    }
  });

  for (const write of ['update', 'sync'] as const) {
    it(`${write}() changes the stored row of the tenant and leaves the other tenant alone`, async () => {
      await inTenant('t1', async () => {
        const device = await Device.getOrFail(deviceId);
        device.Metadata['color'] = 'blue';
        device.Metadata['size'] = 'L';
        await device.Metadata[write]();
      });

      const stored = await everywhere(() => DeviceMeta.query());
      expect(stored.map((row) => `${row.tenant_id}:${row.Key}:${row.Value}`)).to.have.members(['t1:color:blue', 't1:size:L', 't2:color:of t2']);
    });
  }
});
