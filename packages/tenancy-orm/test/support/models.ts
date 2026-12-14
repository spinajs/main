import { Archived, BelongsTo, Column, Connection, HasMany, HasManyToMany, Migration, Model, ModelBase, OrmMigration, Primary, Recursive, Relation, SingleRelation, SoftDelete } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';
// a value import: @SoftDelete and @Archived read the property type from the decorator metadata
import { DateTime } from 'luxon';

import { Tenant } from '../../src/index.js';

@Connection('default')
@Model('carrier')
export class Carrier extends ModelBase<Carrier> {
  @Primary()
  public Id: number;

  public name: string;
}

@Connection('default')
@Model('customer')
@Tenant()
export class Customer extends ModelBase<Customer> {
  @Primary()
  public Id: number;

  @Column({ family: 'text', length: 64 })
  public tenant_id: string;

  public name: string;
}

@Connection('default')
@Model('invoice_line')
@Tenant()
export class InvoiceLine extends ModelBase<InvoiceLine> {
  @Primary()
  public Id: number;

  @Column({ family: 'text', length: 64 })
  public tenant_id: string;

  public invoice_id: number;

  public sku: string;

  // Named by string: Invoice is declared below.
  @BelongsTo('Invoice', 'invoice_id')
  public Invoice: SingleRelation<Invoice>;
}

@Connection('default')
@Model('tag')
@Tenant()
export class Tag extends ModelBase<Tag> {
  @Primary()
  public Id: number;

  @Column({ family: 'text', length: 64 })
  public tenant_id: string;

  public name: string;
}

@Connection('default')
@Model('invoice_tag')
@Tenant()
export class InvoiceTag extends ModelBase<InvoiceTag> {
  @Primary()
  public Id: number;

  @Column({ family: 'text', length: 64 })
  public tenant_id: string;

  public invoice_id: number;

  public tag_id: number;

  public note: string | null;

  // Named by string: Invoice is declared below.
  @BelongsTo('Invoice', 'invoice_id')
  public Invoice: SingleRelation<Invoice>;

  @BelongsTo(Tag, 'tag_id')
  public Tag: SingleRelation<Tag>;
}

@Connection('default')
@Model('invoice')
@Tenant()
export class Invoice extends ModelBase<Invoice> {
  @Primary()
  public Id: number;

  @Column({ family: 'text', length: 64 })
  public tenant_id: string;

  public code: string;

  public status: string;

  public carrier_id: number | null;

  public customer_id: number | null;

  @BelongsTo(Customer, 'customer_id')
  public Customer: SingleRelation<Customer>;

  @BelongsTo(Carrier, 'carrier_id')
  public Carrier: SingleRelation<Carrier>;

  @HasMany(InvoiceLine, { foreignKey: 'invoice_id', primaryKey: 'Id' })
  public Lines: Relation<InvoiceLine, Invoice>;

  @HasManyToMany(InvoiceTag, Tag, { targetModelPKey: 'Id', sourceModelPKey: 'Id', junctionModelTargetPk: 'tag_id', junctionModelSourcePk: 'invoice_id' })
  public Tags: Relation<Tag, Invoice>;
}

@Connection('default')
@Model('note')
@Tenant({ column: 'org' })
export class Note extends ModelBase<Note> {
  @Primary()
  public Id: number;

  @Column({ family: 'text', length: 64 })
  public org: string;

  public body: string;
}

// Its table has no tenant column.
@Connection('default')
@Model('orphan')
@Tenant()
export class Orphan extends ModelBase<Orphan> {
  @Primary()
  public Id: number;

  public label: string;
}

// A shared junction between the shared Depot and the tenant model Tag.
@Connection('default')
@Model('depot_tag')
export class DepotTag extends ModelBase<DepotTag> {
  @Primary()
  public Id: number;

  public depot_id: number;

  public tag_id: number;
}

// Shared, with to-one relations to a tenant model, directly and through itself.
@Connection('default')
@Model('depot')
export class Depot extends ModelBase<Depot> {
  @Primary()
  public Id: number;

  public name: string;

  public invoice_id: number | null;

  public parent_id: number | null;

  @BelongsTo(Invoice, 'invoice_id')
  public Invoice: SingleRelation<Invoice>;

  @BelongsTo(Depot, 'parent_id')
  public Parent: SingleRelation<Depot>;

  // Named by string: both are declared below.
  @BelongsTo('InvoiceView', 'invoice_id')
  public View: SingleRelation<InvoiceView>;

  @Recursive()
  @BelongsTo('Folder', 'parent_id')
  public Folders: SingleRelation<Folder>;

  @HasMany(Depot, { foreignKey: 'parent_id', primaryKey: 'Id' })
  public Children: Relation<Depot, Depot>;

  @HasManyToMany(DepotTag, Tag, { targetModelPKey: 'Id', sourceModelPKey: 'Id', junctionModelTargetPk: 'tag_id', junctionModelSourcePk: 'depot_id' })
  public Tags: Relation<Tag, Depot>;
}

// Not a tenant model, on a tenant table named in another letter case.
@Connection('default')
@Model('INVOICE')
export class InvoiceView extends ModelBase<InvoiceView> {
  @Primary()
  public Id: number;

  public code: string;
}

@Connection('default')
@Model('folder')
@Tenant()
export class Folder extends ModelBase<Folder> {
  @Primary()
  public Id: number;

  @Column({ family: 'text', length: 64 })
  public tenant_id: string;

  public name: string;

  public parent_id: number | null;

  @Recursive()
  @BelongsTo(Folder, 'parent_id')
  public Parent: SingleRelation<Folder>;

  @Recursive()
  @HasMany(Folder, { foreignKey: 'parent_id', primaryKey: 'Id' })
  public Children: Relation<Folder, Folder>;
}

// A subclass of a tenant model with a table of its own.
@Connection('default')
@Model('archived_note')
export class ArchivedNote extends Note {}

// A subclass of a tenant model with a table of its own that inherits its @HasMany.
@Connection('default')
@Model('archived_invoice')
export class ArchivedInvoice extends Invoice {}

// No table of its own: the tables of its subclasses are tenant tables. Row level security makes their connection keep
// one tenant scope per transaction.
@Tenant({ rls: true })
export abstract class TenantOwned<M = unknown> extends ModelBase<M> {
  @Column({ family: 'text', length: 64 })
  public tenant_id: string;
}

@Connection('default')
@Model('ledger')
export class Ledger extends TenantOwned<Ledger> {
  @Primary()
  public Id: number;

  public entry: string;
}

@Connection('default')
@Model('memo')
@Tenant()
export class Memo extends ModelBase<Memo> {
  @Primary()
  public Id: number;

  @Column({ family: 'text', length: 64 })
  public tenant_id: string;

  public title: string;

  public parent_id: number | null;

  @SoftDelete()
  public DeletedAt: DateTime;

  @Archived()
  public ArchivedAt: DateTime;
}

// Its code is unique without regard to letter case: the database matches "abc" to "ABC", a text comparison does not.
@Connection('default')
@Model('badge')
@Tenant()
export class Badge extends ModelBase<Badge> {
  @Primary()
  public Id: number;

  @Column({ family: 'text', length: 64 })
  public tenant_id: string;

  public code: string;

  public label: string;
}

const TABLES = ['customer', 'carrier', 'invoice', 'invoice_line', 'note', 'orphan', 'archived_note', 'ledger', 'folder', 'depot', 'tag', 'invoice_tag', 'memo', 'shared_log', 'archived_invoice', 'badge', 'depot_tag'];

@Migration('default')
export class TenancyOrmTest_2026_11_16_00_00_00 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    await connection.schema().createTable('carrier', (table) => {
      table.int('Id').primaryKey().autoIncrement();
      table.string('name', 64).notNull();
    });
    await connection.schema().createTable('customer', (table) => {
      table.int('Id').primaryKey().autoIncrement();
      table.string('tenant_id', 64).notNull();
      table.string('name', 64).notNull();
    });
    await connection.schema().createTable('invoice', (table) => {
      table.int('Id').primaryKey().autoIncrement();
      table.string('tenant_id', 64).notNull();
      table.string('code', 32).notNull();
      table.string('status', 16).notNull();
      table.int('carrier_id');
      table.int('customer_id');
    });
    await connection.schema().createTable('archived_invoice', (table) => {
      table.int('Id').primaryKey().autoIncrement();
      table.string('tenant_id', 64).notNull();
      table.string('code', 32).notNull();
      table.string('status', 16).notNull();
      table.int('carrier_id');
    });
    await connection.schema().createTable('invoice_line', (table) => {
      table.int('Id').primaryKey().autoIncrement();
      table.string('tenant_id', 64).notNull();
      table.int('invoice_id').notNull();
      table.string('sku', 32).notNull();
    });
    await connection.schema().createTable('note', (table) => {
      table.int('Id').primaryKey().autoIncrement();
      table.string('org', 64).notNull();
      table.string('body', 200).notNull();
    });
    await connection.schema().createTable('orphan', (table) => {
      table.int('Id').primaryKey().autoIncrement();
      table.string('label', 32).notNull();
    });
    await connection.schema().createTable('archived_note', (table) => {
      table.int('Id').primaryKey().autoIncrement();
      table.string('org', 64).notNull();
      table.string('body', 200).notNull();
    });
    await connection.schema().createTable('ledger', (table) => {
      table.int('Id').primaryKey().autoIncrement();
      table.string('tenant_id', 64).notNull();
      table.string('entry', 32).notNull();
    });
    await connection.schema().createTable('folder', (table) => {
      table.int('Id').primaryKey().autoIncrement();
      table.string('tenant_id', 64).notNull();
      table.string('name', 32).notNull();
      table.int('parent_id');
    });
    await connection.schema().createTable('depot', (table) => {
      table.int('Id').primaryKey().autoIncrement();
      table.string('name', 32).notNull();
      table.int('invoice_id');
      table.int('parent_id');
    });
    await connection.schema().createTable('depot_tag', (table) => {
      table.int('Id').primaryKey().autoIncrement();
      table.int('depot_id').notNull();
      table.int('tag_id').notNull();
    });
    await connection.schema().createTable('tag', (table) => {
      table.int('Id').primaryKey().autoIncrement();
      table.string('tenant_id', 64).notNull();
      table.string('name', 32).notNull();
    });
    await connection.schema().createTable('invoice_tag', (table) => {
      table.int('Id').primaryKey().autoIncrement();
      table.string('tenant_id', 64).notNull();
      table.int('invoice_id').notNull();
      table.int('tag_id').notNull();
      table.string('note', 32);
    });
    await connection.schema().createTable('memo', (table) => {
      table.int('Id').primaryKey().autoIncrement();
      table.string('tenant_id', 64).notNull();
      table.string('title', 32).notNull();
      table.int('parent_id');
      table.dateTime('DeletedAt');
      table.dateTime('ArchivedAt');
    });
    await connection.schema().createTable('badge', (table) => {
      table.int('Id').primaryKey().autoIncrement();
      table.string('tenant_id', 64).notNull();
      const code = table.string('code', 32).notNull().unique();
      // NOCASE is SQLite's; the isolation suite runs this migration on PostgreSQL and MySQL too.
      if (connection.Options.Driver === 'orm-driver-sqlite') code.collation('NOCASE');
      table.string('label', 32).notNull();
    });
    await connection.index().table('badge').name('badge_label_code').unique().columns(['label', 'code']);
    // No model maps it; it has a column named like the tenant column, which nothing reads.
    await connection.schema().createTable('shared_log', (table) => {
      table.int('Id').primaryKey().autoIncrement();
      table.string('tenant_id', 64);
      table.string('line', 32).notNull();
    });
    await connection.index().table('invoice').name('invoice_tenant').columns(['tenant_id']);
  }

  public async down(connection: OrmDriver): Promise<void> {
    for (const table of TABLES) await connection.schema().dropTable(table);
  }
}
