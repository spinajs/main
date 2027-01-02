import { registerCustomFields } from '@spinajs/custom-fields';
import { Column, Connection, HasMany, Hidden, MetadataModel, MetadataRelation, Migration, Model, ModelBase, OrmMigration, Primary } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';

import { Tenant } from '../../../src/index.js';

@Connection('default')
@Model('tc_customers_metadata')
@Tenant()
export class TcCustomerMeta extends MetadataModel<TcCustomerMeta> {
  @Hidden()
  @Column({ family: 'text', length: 64 })
  public tenant_id: string;

  @Hidden()
  public customer_id: number;
}

@Connection('default')
@Model('tc_customers')
@Tenant()
export class TcCustomer extends ModelBase<TcCustomer> {
  @Primary()
  public Id: number;

  @Hidden()
  @Column({ family: 'text', length: 64 })
  public tenant_id: string;

  @Hidden()
  @HasMany(TcCustomerMeta, { foreignKey: 'customer_id' })
  public Metadata: MetadataRelation<TcCustomerMeta, TcCustomer>;
}

registerCustomFields(TcCustomer);

@Connection('default')
@Model('tc_people_metadata')
@Tenant()
export class TcPersonMeta extends MetadataModel<TcPersonMeta> {
  @Hidden()
  @Column({ family: 'text', length: 64 })
  public tenant_id: string;

  @Hidden()
  public person_id: number;
}

/** Shared by the tenants; each keeps values of its own about a person. */
@Connection('default')
@Model('tc_people')
export class TcPerson extends ModelBase<TcPerson> {
  @Primary()
  public Id: number;

  public Name: string;

  @Hidden()
  @HasMany(TcPersonMeta, { foreignKey: 'person_id' })
  public Metadata: MetadataRelation<TcPersonMeta, TcPerson>;
}

registerCustomFields(TcPerson);

@Migration('default')
export class TenantCustomFieldsTest_2027_01_01_01_00_00 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    await connection.schema().createTable('tc_customers', (table) => {
      table.int('Id').primaryKey().autoIncrement();
      table.string('tenant_id', 64).notNull();
    });
    await connection.schema().createTable('tc_people', (table) => {
      table.int('Id').primaryKey().autoIncrement();
      table.string('Name', 64).notNull();
    });
    for (const [name, owner] of [
      ['tc_customers_metadata', 'customer_id'],
      ['tc_people_metadata', 'person_id'],
    ]) {
      await connection.schema().createTable(name, (table) => {
        table.int('Id').primaryKey().autoIncrement();
        table.string('tenant_id', 64).notNull();
        table.string('Key', 255).notNull();
        table.string('Type', 16).notNull();
        table.text('Value');
        table.int(owner).notNull();
      });
      await connection.index().unique().table(name).name(`${name}_owner_key`).columns(['tenant_id', owner, 'Key']);
    }
  }

  public async down(connection: OrmDriver): Promise<void> {
    for (const name of ['tc_people_metadata', 'tc_customers_metadata', 'tc_people', 'tc_customers']) await connection.schema().dropTable(name);
  }
}
