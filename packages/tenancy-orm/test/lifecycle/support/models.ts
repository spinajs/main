import { BelongsTo, Column, Connection, Migration, Model, ModelBase, OrmMigration, Primary, SoftDelete } from '@spinajs/orm';
import type { OrmDriver, SingleRelation } from '@spinajs/orm';
import { DateTime } from 'luxon';

import { Tenant } from '../../../src/index.js';

@Connection('lc')
@Model('lc_country')
export class LcCountry extends ModelBase<LcCountry> {
  @Primary()
  public Id: number;

  public name: string;
}

@Connection('lc')
@Model('lc_customer')
@Tenant()
export class LcCustomer extends ModelBase<LcCustomer> {
  @Primary()
  public Id: number;

  @Column({ family: 'text', length: 64 })
  public tenant_id: string;

  public name: string;

  public country_id: number | null;

  @BelongsTo(LcCountry, 'country_id')
  public Country: SingleRelation<LcCountry>;
}

@Connection('lc')
@Model('lc_order')
@Tenant()
export class LcOrder extends ModelBase<LcOrder> {
  @Primary()
  public Id: number;

  @Column({ family: 'text', length: 64 })
  public tenant_id: string;

  public customer_id: number;

  public code: string;

  @BelongsTo(LcCustomer, 'customer_id')
  public Customer: SingleRelation<LcCustomer>;
}

@Connection('lc')
@Model('lc_order_line')
@Tenant()
export class LcOrderLine extends ModelBase<LcOrderLine> {
  @Primary()
  public Id: number;

  @Column({ family: 'text', length: 64 })
  public tenant_id: string;

  public order_id: number;

  public sku: string;

  @BelongsTo(LcOrder, 'order_id')
  public Order: SingleRelation<LcOrder>;
}

/** Shared, and it points at the orders of a tenant (TL-8). */
@Connection('lc')
@Model('lc_audit_note')
export class LcAuditNote extends ModelBase<LcAuditNote> {
  @Primary()
  public Id: number;

  public order_id: number | null;

  public text: string;

  @BelongsTo(LcOrder, 'order_id')
  public Order: SingleRelation<LcOrder>;
}

/** Soft-deleted rows of a tenant are exported and deleted with it. */
@Connection('lc')
@Model('lc_memo')
@Tenant()
export class LcMemo extends ModelBase<LcMemo> {
  @Primary()
  public Id: number;

  @Column({ family: 'text', length: 64 })
  public tenant_id: string;

  public text: string;

  @SoftDelete()
  public DeletedAt: DateTime;
}

@Migration('lc')
export class LcTables_2026_12_01_00_00_00 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    await connection.schema().createTable('lc_country', (t) => {
      t.int('Id').primaryKey().autoIncrement();
      t.string('name', 64).notNull();
    });
    await connection.schema().createTable('lc_customer', (t) => {
      t.int('Id').primaryKey().autoIncrement();
      t.string('tenant_id', 64).notNull();
      t.string('name', 64).notNull();
      t.int('country_id');
    });
    await connection.schema().createTable('lc_order', (t) => {
      t.int('Id').primaryKey().autoIncrement();
      t.string('tenant_id', 64).notNull();
      t.int('customer_id').notNull();
      t.string('code', 32).notNull();
    });
    await connection.schema().createTable('lc_order_line', (t) => {
      t.int('Id').primaryKey().autoIncrement();
      t.string('tenant_id', 64).notNull();
      t.int('order_id').notNull();
      t.string('sku', 32).notNull();
    });
    await connection.schema().createTable('lc_audit_note', (t) => {
      t.int('Id').primaryKey().autoIncrement();
      t.int('order_id');
      t.string('text', 64).notNull();
    });
    await connection.schema().createTable('lc_memo', (t) => {
      t.int('Id').primaryKey().autoIncrement();
      t.string('tenant_id', 64).notNull();
      t.string('text', 64).notNull();
      t.dateTime('DeletedAt');
    });
  }

  public down(): Promise<void> {
    return Promise.resolve();
  }
}
