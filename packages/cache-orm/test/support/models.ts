// Value imports: the relation decorators read the property's class from its design:type metadata.
import { BelongsTo, Connection, HasMany, Model, ModelBase, OrphanPolicy, Primary, Relation, SingleRelation } from '@spinajs/orm';
import { Cacheable } from '../../src/index.js';

@Connection('main')
@Model('customer')
@Cacheable({ ttl: '1m' })
export class Customer extends ModelBase<Customer> {
  @Primary()
  public Id!: number;

  public Name!: string;

  @HasMany('Invoice', { foreignKey: 'customer_id', primaryKey: 'Id', orphan: OrphanPolicy.Delete })
  public Invoices!: Relation<Invoice, Customer>;
}

@Connection('main')
@Model('invoice')
@Cacheable({ partitionBy: ['customer_id'] })
export class Invoice extends ModelBase<Invoice> {
  @Primary()
  public Id!: number;

  public customer_id!: number;

  public Status!: string;

  public Total!: number;

  @BelongsTo(Customer, 'customer_id', 'Id')
  public Customer!: SingleRelation<Customer>;
}

@Connection('main')
@Model('stock')
@Cacheable({ partitionBy: ['shop_id'] })
export class Stock extends ModelBase<Stock> {
  @Primary({ generated: 'assigned' })
  public shop_id!: number;

  @Primary({ generated: 'assigned' })
  public Sku!: string;

  public Amount!: number;
}

@Connection('main')
@Model('note')
export class Note extends ModelBase<Note> {
  @Primary()
  public Id!: number;

  public Body!: string;
}

@Connection('reports')
@Model('report')
@Cacheable()
export class Report extends ModelBase<Report> {
  @Primary()
  public Id!: number;

  public Title!: string;
}
