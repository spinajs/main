import '@spinajs/authz-orm';
import { RawQuery } from '@spinajs/orm';
import { Customer, Invoice, Order } from './models.js';

export async function cachedReads(customerId: number): Promise<void> {
  await Invoice.where({ customer_id: customerId }).cache({ ttl: '5m' });
  await Order.where({ Id: 1 }).cache({ ttl: '5m', tags: ['any:orders'] });
  await Invoice.query().leftJoin(Order).cache({ ttl: '5m' });
  await Invoice.query().accessible('invoice:read').cache({ ttl: '1m', tags: ['any:invoices'] });
  await Invoice.query().where(RawQuery.create('total > 100')).cache({ ttl: '5m' });
  await Invoice.query().where(RawQuery.create('total > 100')).cache({ ttl: '5m', tags: ['any:invoices'] });
  await Invoice.query().whereIn('customer_id', Customer.query().select('Id')).cache({ ttl: '5m' });
  const scoped = Invoice.query().accessible('invoice:read');
  await scoped.cache({ ttl: '1m' });
  await Invoice.query().populate('Customer', function () {
    this.cache({ ttl: '1m' });
  });
  await Invoice.query().populate('Notes', function () {
    this.cache({ ttl: '1m' });
  });
  await Invoice.query().leftJoin('Customer', undefined, function () {
    this.cache({ ttl: '1m' });
  });
  await Order.query().accessible('order:read').cache({ ttl: '1m' });
  await Order.query().where(RawQuery.create('total > 100')).cache({ ttl: '5m' });
}
export const fromCatalog = (q: import('@spinajs/orm').ISelectQueryBuilder<import('../vendor/catalog-lib/index.js').Product<unknown>[]>) => q.cache({ ttl: '5m' });
export const anyModel = (q: import('@spinajs/orm').ISelectQueryBuilder<import('@spinajs/orm').ModelBase[]>) => q.cache({ ttl: '5m' });
export async function parenthesised(): Promise<void> {
  await Invoice.query().populate('Customer', (function () {
    this.cache({ ttl: '1m' });
  }));
}
