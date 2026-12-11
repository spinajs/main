import { BelongsTo, HasMany, Model, ModelBase, Primary, Relation, SingleRelation } from '@spinajs/orm';
import { JobModel } from '@spinajs/queue';
import { Product } from '../vendor/catalog-lib/index.js';
import { Cacheable, registerCacheable, type CacheableOptions } from '../vendor/cache-orm/index.js';

@Model('customers')
@Cacheable()
export class Customer extends ModelBase<Customer> {
  @Primary() public Id: number;
}

@Cacheable({ cache: 'catalog' })
export abstract class Listed<T> extends ModelBase<T> {
  @Primary() public Id: number;
}

@Model('notes')
export class Note extends Listed<Note> {
  public invoice_id: number;
}

@Model('invoices')
@Cacheable({ ttl: '10m', partitionBy: ['customer_id'] })
export class Invoice extends ModelBase<Invoice> {
  @Primary() public Id: number;
  public customer_id: number;
  @BelongsTo('Customer') public Customer: SingleRelation<Customer>;
  @HasMany(Note) public Notes: Relation<Note, Invoice>;
}

@Model('orders')
export class Order extends ModelBase<Order> {
  @Primary() public Id: number;
}

@Model('audits')
export class Audit extends ModelBase<Audit> {
  @Primary() public Id: number;
}

@Model('products')
export class LocalProduct extends Product<LocalProduct> {}

registerCacheable(Audit, { ttl: 60000 });
registerCacheable(JobModel);

const shippingOptions = (): CacheableOptions => ({ ttl: '5m' });
const regionColumn = (): string => 'region';

@Model('shipments')
@Cacheable(shippingOptions())
export class Shipment extends ModelBase<Shipment> {
  @Primary() public Id: number;
}

@Model('refunds')
@Cacheable({ ttl: 30, partitionBy: ['customer_id', regionColumn()] })
export class Refund extends ModelBase<Refund> {
  @Primary() public Id: number;
}
