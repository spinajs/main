import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import sinon from 'sinon';
import { CACHE_METRICS } from '@spinajs/cache';
import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { NotSupported } from '@spinajs/exceptions';
import { Perf } from '@spinajs/log-common';
import { Connection, Model, ModelBase, Primary, QueryMiddleware, RawQuery, SqlExpressions, WriteCaptureRequired, writeStatementOf } from '@spinajs/orm';
import type { QueryBuilder } from '@spinajs/orm';
import type { TestApp } from '@spinajs/testing';
import { CacheWriteObserver } from '../src/capture-bulk.js';
import { CacheTagLog, CacheTagLogWriteFailed, Cacheable } from '../src/index.js';
import { SQLITE_DB, bootCacheApp, heard, mainDriver, seed, statements } from './support/app.js';
import type { CacheAppOptions, StatementSpy } from './support/app.js';
import { logRows } from './support/log.js';
import { Customer, Invoice, Note, Stock } from './support/models.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

const BLIND = ['any:invoice', 'bulk:invoice'];
const CAPTURE = { orm: { bulkWrites: 'capture' } };

@Connection('main')
@Model('shop_note')
@Cacheable({ partitionBy: ['shop_id'] })
class ShopNote extends ModelBase<ShopNote> {
  @Primary()
  public Id!: number;

  public Body!: string;
}

@Connection('main')
@Model('note_archive')
@Cacheable()
class NoteArchive extends ModelBase<NoteArchive> {
  @Primary()
  public Id!: number;

  public Body!: string;
}

class FailAfterUpdate extends QueryMiddleware {
  public order = 50;

  public afterQueryCreation(_query: QueryBuilder): void {}

  public beforeQueryExecution(_query: QueryBuilder): void {}

  public afterQueryExecution(query: QueryBuilder): void {
    if (writeStatementOf(query)?.kind === 'update') throw new Error('a later after hook failed');
  }
}

// After the capture's key select (91) and before its confinement (last), where authz-orm's access lists (100) narrow a write.
class NarrowUpdate extends QueryMiddleware {
  public order = 95;

  public afterQueryCreation(_query: QueryBuilder): void {}

  public beforeQueryExecution(query: QueryBuilder): void {
    const statement = writeStatementOf(query);
    if (statement?.kind === 'update') statement.query.where('Total', '>', 15);
  }
}

describe('bulk writes through the write capture', function () {
  this.timeout(30_000);

  let app: TestApp;
  let sql: StatementSpy;
  let seen: string[][];

  async function boot(options: CacheAppOptions): Promise<void> {
    app = await bootCacheApp(options);
    await seed();
    sql = statements();
    seen = await heard(app);
  }

  // The tail's reads of cache_tag_log name neither table.
  const tableReads = (): string[] => sql.selects().filter((statement) => /invoice|customer/i.test(statement));

  async function withRequired(tables: readonly string[], run: () => Promise<void> | void): Promise<void> {
    const config = await app.resolve(Configuration);
    config.set('db.WriteCapture.Required', tables);
    try {
      await run();
    } finally {
      config.set('db.WriteCapture.Required', []);
    }
  }

  afterEach(async () => {
    sinon.restore();
    await app.dispose();
  });

  it('leaves a bulk update to the whole table by default and reads nothing', async () => {
    await boot({});
    await Invoice.update({ Status: 'void' }).where('Status', 'open');

    expect(seen).to.deep.eq([BLIND]);
    expect(tableReads()).to.deep.eq([]);
  });

  it('keeps a list of another customer through a bulk update and drops the list it reached', async () => {
    await boot({ cache: CAPTURE });
    const list = (customer: number) => Invoice.where('customer_id', customer).orderBy('Total').cache({ ttl: '1m' });
    await list(1);
    await list(2);
    await Invoice.update({ Status: 'void' }).where('customer_id', 1);
    const reached: Invoice[] = await list(1);
    await list(2);

    expect(seen).to.have.length(1);
    expect(seen[0]).to.have.members(['row:invoice:1', 'row:invoice:2', 'part:invoice:customer_id=1', 'any:invoice']);
    expect(reached.map((invoice) => invoice.Status)).to.deep.eq(['void', 'void']);
    expect(sql.selects('Total')).to.have.length(3);
  });

  it('names the old and the new partition of a row a bulk update moves', async () => {
    await boot({ cache: CAPTURE });
    await Invoice.update({ customer_id: 2 }).where('Total', 10);

    expect(seen).to.deep.eq([['row:invoice:1', 'part:invoice:customer_id=1', 'part:invoice:customer_id=2', 'any:invoice']]);
  });

  it('names the rows and the partition of a bulk delete', async () => {
    await boot({ cache: CAPTURE });
    await Invoice.destroy().where('customer_id', 2);

    expect(seen).to.deep.eq([['row:invoice:3', 'part:invoice:customer_id=2', 'any:invoice']]);
  });

  it('makes a WHERE on the key of a model with partitions precise', async () => {
    await boot({ cache: CAPTURE });
    await Invoice.update({ Total: 0 }).where('Id', 3);

    expect(seen).to.deep.eq([['row:invoice:3', 'part:invoice:customer_id=2', 'any:invoice']]);
  });

  it('reads nothing for a write whose hints or key already name its rows', async () => {
    await boot({ cache: CAPTURE });
    const invoice: Invoice = await Invoice.where({ Id: 1 }).first();
    const before = tableReads().length;
    invoice.Status = 'paid';
    await invoice.update();
    await Customer.update({ Name: 'cyd' }).where('Id', 2);

    expect(seen).to.deep.eq([['row:invoice:1', 'part:invoice:customer_id=1', 'any:invoice'], ['row:customer:2', 'any:customer']]);
    expect(tableReads()).to.have.length(before);
  });

  it('stays out when db.WriteCapture.MaxRows is set, so the limit never fails a write', async () => {
    await boot({ cache: CAPTURE, db: { ...SQLITE_DB, WriteCapture: { MaxRows: 1 } } });
    await Invoice.update({ Status: 'void' }).where('Status', 'open');

    expect(seen).to.deep.eq([BLIND]);
    expect(tableReads()).to.deep.eq([]);
  });

  it('stays out on a connection whose reads cannot lock rows', async () => {
    await boot({ cache: CAPTURE });
    sinon.stub(mainDriver().Container.resolve(SqlExpressions), 'rowLock').throws(new NotSupported('no row lock'));
    await Invoice.update({ Status: 'void' }).where('Status', 'open');

    expect(seen).to.deep.eq([BLIND]);
    expect(tableReads()).to.deep.eq([]);
  });

  it('leaves a bulk write to the whole table and counts it when it cannot tell whether to take it', async () => {
    await boot({ cache: CAPTURE });
    sinon.stub(mainDriver().Container.resolve(SqlExpressions), 'rowLock').throws(new Error('dialect down'));
    const count = sinon.spy(Perf, 'count');
    await Invoice.update({ Status: 'void' }).where('Status', 'open');

    expect(seen).to.deep.eq([BLIND]);
    expect(await Invoice.where('Status', 'void')).to.have.length(3);
    expect(count.calledWith(CACHE_METRICS.error, 1, { layer: 'orm', op: 'capture' })).to.eq(true);
  });

  it('bumps nothing for a taken write that a later before hook stops, also when its transaction commits', async () => {
    await boot({ cache: CAPTURE, register: (container) => container.register(NarrowUpdate).as(QueryMiddleware) });
    sinon.stub(NarrowUpdate.prototype, 'beforeQueryExecution').throws(new Error('stopped'));
    await mainDriver().transaction(async () => {
      await expect(Invoice.update({ Status: 'void' }).where('customer_id', 2)).to.be.rejectedWith('stopped');
    });

    expect(seen).to.deep.eq([]);
  });

  it('stays out of an update that writes the key', async () => {
    await boot({ cache: CAPTURE });
    await Invoice.update({ Id: 9 }).where('Total', 30);

    expect(seen).to.deep.eq([BLIND]);
    expect(tableReads()).to.deep.eq([]);
  });

  it('stays out when a declared partition column is not a column of the table, so the capture never fails the write', async () => {
    await boot({ cache: CAPTURE });
    await ShopNote.insert({ Body: 'x' });
    await ShopNote.update({ Body: 'y' }).where('Body', 'x');

    expect(seen).to.deep.eq([
      ['any:shop_note', 'bulk:shop_note'],
      ['any:shop_note', 'bulk:shop_note'],
    ]);
    expect(sql.selects('shop_note')).to.deep.eq([]);
  });

  it('stays out of a model with a composite key, whose writes the capture would refuse', async () => {
    await boot({ cache: CAPTURE });
    await Stock.insert([
      { shop_id: 1, Sku: 'a', Amount: 1 },
      { shop_id: 1, Sku: 'b', Amount: 1 },
    ]);
    seen.length = 0;
    await Stock.update({ Amount: 2 }).where('Amount', 1);
    await Stock.destroy().where('Sku', 'a');
    const left: Stock[] = await Stock.where('shop_id', 1);

    expect(left.map((stock) => [stock.Sku, stock.Amount])).to.deep.eq([['b', 2]]);
    expect(seen).to.deep.eq([
      ['any:stock', 'bulk:stock'],
      ['any:stock', 'bulk:stock'],
    ]);
  });

  it('leaves an insert to its known keys and reads nothing', async () => {
    await boot({ cache: CAPTURE });
    await Invoice.insert({ customer_id: 1, Status: 'open', Total: 5 });

    expect(seen).to.deep.eq([['row:invoice:4', 'part:invoice:customer_id=1', 'any:invoice']]);
    expect(tableReads()).to.deep.eq([]);
  });

  it("stays out of a model builder pointed at another table, whose rows the capture would read from the model's own", async () => {
    await boot({ cache: CAPTURE });
    await Note.insert({ Id: 1, Body: 'x' });
    await NoteArchive.insert({ Id: 7, Body: 'x' });
    seen.length = 0;
    await Note.update({ Body: 'y' }).in('note_archive').where('Body', 'x');
    const archived: NoteArchive[] = await NoteArchive.where('Id', 7);

    expect(seen).to.deep.eq([['any:note_archive', 'bulk:note_archive']]);
    expect(archived.map((row) => row.Body)).to.deep.eq(['y']);
  });

  it('never takes a write while db.WriteCapture.Required lists a table, and takes it once the list is empty', async () => {
    await boot({ cache: CAPTURE });
    const statement = writeStatementOf(Invoice.update({ Status: 'void' }).where('Status', 'open'));
    if (statement === undefined) throw new Error('a model update is a write statement');
    const observer = DI.resolve(CacheWriteObserver);
    for (const tables of [['INVOICE'], ['customer']]) {
      await withRequired(tables, () => {
        expect(observer.interest(statement), tables.join()).to.eq(undefined);
      });
    }

    expect(observer.interest(statement), 'no list').to.deep.eq({ columns: ['customer_id'], transactional: true });
  });

  it('leaves the refusal of db.WriteCapture.Required as it is without the cache, whatever the case of the listed name', async () => {
    await boot({ cache: CAPTURE });
    await withRequired(['INVOICE'], async () => {
      await expect(Invoice.update({ Status: 'void' }).where('Status', 'open')).to.be.rejectedWith(WriteCaptureRequired);
    });

    expect(seen).to.deep.eq([]);
    expect(await Invoice.where('Status', 'void')).to.have.length(0);
  });

  it('names every row it read when a later condition narrows a bulk update', async () => {
    await boot({ cache: CAPTURE, register: (container) => container.register(NarrowUpdate).as(QueryMiddleware) });
    await Invoice.update({ Status: 'void' }).where('customer_id', 1);
    const invoices: Invoice[] = await Invoice.where('customer_id', 1).orderBy('Id');

    expect(invoices.map((invoice) => invoice.Status)).to.deep.eq(['open', 'void']);
    expect(seen).to.have.length(1);
    expect(seen[0]).to.have.members(['row:invoice:1', 'row:invoice:2', 'part:invoice:customer_id=1', 'any:invoice']);
  });

  it('names a row the update matched without changing it', async () => {
    await boot({ cache: CAPTURE });
    await Invoice.update({ Status: 'open' }).where('customer_id', 1);

    expect(seen).to.have.length(1);
    expect(seen[0]).to.have.members(['row:invoice:1', 'row:invoice:2', 'part:invoice:customer_id=1', 'any:invoice']);
  });

  it('makes a bulk update whose WHERE reads another table precise, as the capture confines it to the keys it read', async () => {
    await boot({ cache: CAPTURE });
    await Invoice.update({ Status: 'void' }).where(RawQuery.create('customer_id IN (SELECT Id FROM customer WHERE Name = ?)', ['bob']));

    expect(seen).to.deep.eq([['row:invoice:3', 'part:invoice:customer_id=2', 'any:invoice']]);
  });

  it('bumps the whole table after the commit when its tag-log append failed and the caller committed anyway', async () => {
    await boot({ cache: CAPTURE });
    sinon.stub(CacheTagLog.prototype, 'append').onFirstCall().rejects(new CacheTagLogWriteFailed('append failed')).callThrough();
    await mainDriver().transaction(async () => {
      await expect(Invoice.update({ Status: 'void' }).where('customer_id', 1)).to.be.rejectedWith(CacheTagLogWriteFailed);
    });

    expect(seen).to.deep.eq([BLIND, ['row:invoice:1', 'part:invoice:customer_id=1', 'row:invoice:2', 'any:invoice']]);
  });

  it("appends its tags to cache_tag_log in the write's transaction, and a rollback leaves none", async () => {
    await boot({ cache: CAPTURE });
    const before = (await logRows()).length;
    await expect(
      mainDriver().transaction(async () => {
        await Invoice.update({ Status: 'void' }).where('customer_id', 1);
        expect((await logRows()).slice(before).map((row) => row.tag)).to.have.members(['row:invoice:1', 'row:invoice:2', 'part:invoice:customer_id=1', 'any:invoice']);
        throw new Error('roll back');
      }),
    ).to.be.rejectedWith('roll back');

    expect(await logRows()).to.have.length(before);
    expect(seen).to.deep.eq([]);
  });

  it('bumps the whole table after the commit when a later after hook fails and the caller commits anyway', async () => {
    await boot({ cache: CAPTURE, register: (container) => container.register(FailAfterUpdate).as(QueryMiddleware) });
    await mainDriver().transaction(async () => {
      await expect(Invoice.update({ Status: 'void' }).where('customer_id', 1)).to.be.rejectedWith('a later after hook failed');
      expect(seen).to.deep.eq([]);
    });

    expect(seen).to.deep.eq([BLIND]);
  });
});
