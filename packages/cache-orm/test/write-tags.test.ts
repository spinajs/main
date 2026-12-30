import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import type { TestApp } from '@spinajs/testing';
import { CacheableModels } from '../src/index.js';
import { partitionTags } from '../src/write-tags.js';
import { bootCacheApp, heard, mainDriver, seed } from './support/app.js';
import { Customer, Invoice, Note, Stock } from './support/models.js';

const BLIND = ['any:invoice', 'bulk:invoice'];

describe('the tags of a write', function () {
  this.timeout(30_000);

  let app: TestApp;
  let seen: string[][];

  beforeEach(async () => {
    app = await bootCacheApp();
    await seed();
    seen = await heard(app);
  });

  afterEach(async () => {
    await app.dispose();
  });

  it('names the row, its old and new partition and the table for an instance update', async () => {
    const invoice: Invoice = await Invoice.where({ Id: 1 }).first();
    invoice.customer_id = 2;
    invoice.Status = 'paid';
    await invoice.update();

    expect(seen).to.deep.eq([['row:invoice:1', 'part:invoice:customer_id=1', 'part:invoice:customer_id=2', 'any:invoice']]);
  });

  it('names the row and its partition for an instance destroy', async () => {
    const invoice: Invoice = await Invoice.where({ Id: 1 }).first();
    await invoice.destroy();

    expect(seen).to.deep.eq([['row:invoice:1', 'part:invoice:customer_id=1', 'any:invoice']]);
  });

  it('names an inserted row by its generated key and its partition', async () => {
    await Invoice.insert({ customer_id: 2, Status: 'open', Total: 5 });

    expect(seen).to.deep.eq([['row:invoice:4', 'part:invoice:customer_id=2', 'any:invoice']]);
  });

  it('names every row of a multi-row insert when the connection reports all their keys', async () => {
    await Invoice.insert([
      { customer_id: 1, Status: 'open', Total: 1 },
      { customer_id: 2, Status: 'open', Total: 2 },
    ]);

    expect(seen).to.deep.eq([['row:invoice:4', 'row:invoice:5', 'part:invoice:customer_id=1', 'part:invoice:customer_id=2', 'any:invoice']]);
  });

  it('names the partition and no row for an insert of a model with a composite key', async () => {
    await Stock.insert({ shop_id: 1, Sku: 'a', Amount: 1 });

    expect(seen).to.deep.eq([['part:stock:shop_id=1', 'any:stock']]);
  });

  it('bumps the whole table for rows whose keys or old partitions it does not know', async () => {
    // no model, so the connection reports no keys for it
    await mainDriver().insert().into('invoice').values({ customer_id: 1, Status: 'open', Total: 1 });
    await Invoice.update({ Status: 'void' }).where('Status', 'open');
    await new Invoice({ Id: 1, customer_id: 1, Status: 'x', Total: 1 }).update();

    expect(seen).to.deep.eq([BLIND, BLIND, BLIND]);
  });

  it('names the rows of a WHERE on the key when the model declares no partition, and the whole table otherwise', async () => {
    await Customer.update({ Name: 'cyd' }).where('Id', 2);
    await Invoice.update({ Total: 0 }).where('Id', 3);
    await Customer.destroy(2);

    expect(seen).to.deep.eq([['row:customer:2', 'any:customer'], BLIND, ['row:customer:2', 'any:customer']]);
  });

  it('bumps the whole table for an upsert and a truncate', async () => {
    // the model's upsert finds no unique column on sqlite (Id is only the primary key), so the conflict column is named
    await mainDriver().insert().into('invoice').values({ Id: 1, customer_id: 1, Status: 'open', Total: 10 }).onDuplicate('Id').update(['Total']);
    await Invoice.truncate();

    expect(seen).to.deep.eq([BLIND, BLIND]);
  });

  it('bumps the whole table when a partition value has no tag text or the write sets the key', async () => {
    const entry = DI.resolve(CacheableModels).of(Invoice);
    if (entry === undefined) throw new Error('Invoice is not cacheable');

    expect(partitionTags(entry, { key: 1, before: { customer_id: 1 }, after: { customer_id: '05' } })).to.eq(undefined);
    expect(partitionTags(entry, { key: 1, before: { customer_id: null }, after: { customer_id: 2 } })).to.deep.eq(['part:invoice:customer_id=2']);

    await Customer.update({ Id: 9 }).where('Id', 2);
    expect(seen).to.deep.eq([['any:customer', 'bulk:customer']]);
  });

  it('bumps the whole table for a write with a whereOnJoin() condition, which the WHERE keeps with its OR', async () => {
    const before: Customer = await Customer.get(1);
    await Customer.update({ Name: 'cyd' })
      .where('Id', 2)
      .whereOnJoin(function () {
        this.orWhere('Id', 1);
      });
    const after: Customer = await Customer.get(1);

    expect(seen).to.deep.eq([['any:customer', 'bulk:customer']]);
    expect([before.Name, after.Name]).to.deep.eq(['ann', 'cyd']);
  });

  it('bumps the whole table when the key term is ORed, negated or not an equality', async () => {
    // each statement changes customer 1, which a narrower tag set would leave cached
    await Customer.update({ Name: 'a' }).where('Id', 2).orWhere('Name', 'ann');
    await Customer.update({ Name: 'b' }).whereNot(function () {
      this.where('Id', 2);
    });
    await Customer.update({ Name: 'c' }).whereNotIn('Id', [2]);
    await Customer.update({ Name: 'd' }).where('Id', '!=', 2);

    expect(seen).to.deep.eq([
      ['any:customer', 'bulk:customer'],
      ['any:customer', 'bulk:customer'],
      ['any:customer', 'bulk:customer'],
      ['any:customer', 'bulk:customer'],
    ]);
  });

  it('names the rows of a WHERE IN on the key', async () => {
    await Customer.update({ Name: 'z' }).whereIn('Id', [1, 2]);

    expect(seen).to.deep.eq([['row:customer:1', 'row:customer:2', 'any:customer']]);
  });

  it('names the row of a key condition inside a group', async () => {
    await Customer.update({ Name: 'z' }).where(function () {
      this.where('Id', 1);
    });

    expect(seen).to.deep.eq([['row:customer:1', 'any:customer']]);
  });

  it('takes the next term on the key when the first one has no tag text', async () => {
    await mainDriver().update().in('customer').update({ Name: 'z' }).where('Id', '02').where('Id', 2);

    expect(seen).to.deep.eq([['row:customer:2', 'any:customer']]);
  });

  it('bumps the whole table for an insert whose partition value has no tag text, and the list sees the row', async () => {
    const ofCustomer2 = () => Invoice.where('customer_id', 2).orderBy('Id').cache({ ttl: '1m' });
    await ofCustomer2();
    // a given key keeps the insert on the precise path, so only the partition value decides
    await mainDriver().insert().into('invoice').values({ Id: 10, customer_id: '02', Status: 'open', Total: 5 });
    const after: Invoice[] = await ofCustomer2();

    expect(seen).to.deep.eq([BLIND]);
    expect(after.map((invoice) => invoice.Id)).to.deep.eq([3, 10]);
  });

  it('bumps the whole table for an insert that replaces', async () => {
    await mainDriver().insert().into('customer').orReplace().values({ Id: 1, Name: 'z' });

    expect(seen).to.deep.eq([['any:customer', 'bulk:customer']]);
  });

  it('bumps nothing for a write that changed no row', async () => {
    await Customer.update({ Name: 'nobody' }).where('Id', 99);

    expect(seen).to.deep.eq([]);
  });

  it('bumps nothing for a model that is not cacheable', async () => {
    await Note.insert({ Body: 'x' });
    await Note.update({ Body: 'y' }).where('Id', 1);

    expect(seen).to.deep.eq([]);
  });
});
