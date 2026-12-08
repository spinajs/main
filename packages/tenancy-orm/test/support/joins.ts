import type { OrmDriver } from '@spinajs/orm';

import { Customer, Depot, Invoice, InvoiceLine } from './models.js';
import { inTenant } from './scope.js';

/**
 * t1: invoices A-1 (customer acme) and A-2, whose customer_id points at t2's customer globex; line L-a on A-1 and line
 * L-x, whose invoice_id points at t2's invoice B-1. t2: invoice B-1 (globex) with line L-b. Shared depots: d0; d1 with
 * A-1 and d2 with B-1 under d0; d3 under d2. The two keys into t2 are data the foreign-key check refuses, so they are
 * written past the query middlewares.
 */
export async function seedJoins(driver: OrmDriver): Promise<void> {
  await inTenant('t1', () => Customer.insert({ name: 'acme' }));
  await inTenant('t2', () => Customer.insert({ name: 'globex' }));
  const [acme] = await inTenant('t1', () => Customer.query());
  const [globex] = await inTenant('t2', () => Customer.query());
  await inTenant('t1', () => Invoice.insert({ code: 'A-1', status: 'open', customer_id: acme.Id }));
  await driver.execute(driver.insert().into('invoice').values({ tenant_id: 't1', code: 'A-2', status: 'open', customer_id: globex.Id }));
  await inTenant('t2', () => Invoice.insert({ code: 'B-1', status: 'open', customer_id: globex.Id }));
  const [a1] = await inTenant('t1', () => Invoice.where('code', 'A-1'));
  const [b1] = await inTenant('t2', () => Invoice.where('code', 'B-1'));
  await inTenant('t1', () => InvoiceLine.insert({ invoice_id: a1.Id, sku: 'L-a' }));
  await driver.execute(driver.insert().into('invoice_line').values({ tenant_id: 't1', invoice_id: b1.Id, sku: 'L-x' }));
  await inTenant('t2', () => InvoiceLine.insert({ invoice_id: b1.Id, sku: 'L-b' }));
  await Depot.insert({ Id: 1, name: 'd0' });
  await Depot.insert([
    { Id: 2, name: 'd1', parent_id: 1, invoice_id: a1.Id },
    { Id: 3, name: 'd2', parent_id: 1, invoice_id: b1.Id },
  ]);
  await Depot.insert({ Id: 4, name: 'd3', parent_id: 3 });
}
