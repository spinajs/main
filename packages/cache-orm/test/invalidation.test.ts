import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import sinon from 'sinon';
import { MessageBus } from '@spinajs/message-bus';
import { QueryMiddleware, SelectQueryBuilder, UpdateQueryBuilder } from '@spinajs/orm';
import type { QueryBuilder } from '@spinajs/orm';
import type { TestApp } from '@spinajs/testing';
import { TRANSPORTS, bootCacheApp, heard, mainDriver, seed, statements } from './support/app.js';
import type { StatementSpy } from './support/app.js';
import { logRows } from './support/log.js';
import { Customer, Invoice } from './support/models.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

/** An after hook at the default order that fails once an update of the invoices has run. */
class FailAfterUpdate extends QueryMiddleware {
  public afterQueryExecution(query: QueryBuilder): void {
    if (query instanceof UpdateQueryBuilder && query.Table === 'invoice') throw new Error('an after hook failed');
  }
}

for (const transport of TRANSPORTS) {
  describe(`write invalidation on ${transport}`, function () {
    this.timeout(30_000);
    writeInvalidation(transport);
  });
}

function writeInvalidation(transport: string): void {
  let app: TestApp;
  let sql: StatementSpy;
  let seen: string[][];

  beforeEach(async () => {
    app = await bootCacheApp({ transport });
    await seed();
    sql = statements();
    seen = await heard(app);
  });

  afterEach(async () => {
    sinon.restore();
    await app.dispose();
  });

  const ofCustomer = (customer: number) => Invoice.where('customer_id', customer).orderBy('Id').cache({ ttl: '1m' });
  const lookups = (): string[] => sql.selects('customer').filter((select) => !select.includes('invoice'));

  it('keeps a list of one customer through a write to another customer, and drops it on a write to its own', async () => {
    await ofCustomer(1);
    const other: Invoice = await Invoice.where({ Id: 3 }).first();
    other.Status = 'paid';
    await other.update();
    await ofCustomer(1);
    expect(sql.selects('customer_id')).to.have.length(1);

    const own: Invoice = await Invoice.where({ Id: 1 }).first();
    own.Status = 'paid';
    await own.update();
    const after: Invoice[] = await ofCustomer(1);

    expect(after[0].Status).to.eq('paid');
    expect(sql.selects('customer_id')).to.have.length(2);
  });

  it('keeps a lookup by key through a write to another row', async () => {
    await Customer.get(1);
    await Customer.update({ Name: 'cyd' }).where('Id', 2);
    await Customer.get(1);
    expect(lookups()).to.have.length(1);

    await Customer.update({ Name: 'ann2' }).where('Id', 1);
    const ann: Customer = await Customer.get(1);

    expect(ann.Name).to.eq('ann2');
    expect(lookups()).to.have.length(2);
  });

  // Only a message on the connection of the write outlives the bus.
  if (transport === 'DbMessageTransport') {
    it('drops the entries of a write that commits after the message bus ended, and the log gets its rows', async () => {
      await ofCustomer(1);
      const before = (await logRows()).length;
      await (await app.resolve(MessageBus)).dispose();
      await mainDriver().transaction(async () => {
        await Invoice.update({ Status: 'void' }).where('Id', 1);
      });
      const after: Invoice[] = await ofCustomer(1);

      expect(after[0].Status).to.eq('void');
      expect((await logRows()).slice(before).map((row) => row.tag)).to.deep.eq(['any:invoice', 'bulk:invoice']);
    });
  }

  it('publishes nothing inside a transaction until it commits', async () => {
    await mainDriver().transaction(async () => {
      await Customer.update({ Name: 'x' }).where('Id', 1);
      expect(seen).to.deep.eq([]);
    });

    expect(seen).to.deep.eq([['row:customer:1', 'any:customer']]);
  });

  it('reads the primary on the first cached read right after a write', async () => {
    // past the guard of the bumps the migrations and the seed made
    sinon.useFakeTimers({ now: Date.now() + 10_000, toFake: ['Date'] });
    await Customer.update({ Name: 'x' }).where('Id', 1);
    const primary = sinon.spy(SelectQueryBuilder.prototype, 'onPrimary');
    await Customer.where('Id', 1).cache({ ttl: '1m' });

    expect(primary.callCount).to.eq(1);
  });

  it('drops the entries of a write that stands although a later after hook of it failed', async () => {
    await app.dispose();
    app = await bootCacheApp({ transport, register: (container) => container.register(FailAfterUpdate).as(QueryMiddleware) });
    await seed();
    await ofCustomer(1);
    await expect(Invoice.update({ Status: 'void' }).where('Id', 1)).to.be.rejectedWith('an after hook failed');
    const after: Invoice[] = await ofCustomer(1);

    expect(after[0].Status).to.eq('void');
  });

  it('publishes nothing for a transaction that rolls back, and keeps the entry', async () => {
    await ofCustomer(1);
    await expect(
      mainDriver().transaction(async () => {
        await Invoice.update({ Status: 'void' }).where('customer_id', 1);
        throw new Error('roll back');
      }),
    ).to.be.rejectedWith('roll back');
    await ofCustomer(1);

    expect(seen).to.deep.eq([]);
    expect(sql.selects('customer_id')).to.have.length(1);
  });

  it('drops the bumps of a savepoint that rolls back and keeps those of its transaction', async () => {
    await mainDriver().transaction(async (driver) => {
      await Customer.update({ Name: 'x' }).where('Id', 1);
      await driver
        .transaction(async () => {
          await Customer.update({ Name: 'y' }).where('Id', 2);
          throw new Error('inner');
        })
        .catch(() => undefined);
    });

    expect(seen).to.deep.eq([['row:customer:1', 'any:customer']]);
  });

  it('saves a graph with no extra select and drops the lists it changed', async () => {
    await ofCustomer(1);
    const customer: Customer = await Customer.where({ Id: 1 }).populate('Invoices').first();
    customer.Name = 'ann2';
    customer.Invoices.empty();

    const before = sql.all().length;
    await customer.save();
    const issued = sql.all().slice(before);

    expect(issued).to.not.be.empty;
    expect(issued.filter((statement) => /^\s*select/i.test(statement))).to.deep.eq([]);
    const after: Invoice[] = await ofCustomer(1);
    expect(after).to.deep.eq([]);
  });
}
