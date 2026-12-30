import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import sinon from 'sinon';
import { ConnectionRouter, OrmConnectionMissing } from '@spinajs/orm';
import type { ModelBase } from '@spinajs/orm';
import { DI } from '@spinajs/di';
import type { Class } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import type { TestApp } from '@spinajs/testing';
import { CachedModelInvalidator } from '../src/index.js';
import { TRANSPORTS, bootCacheApp, heard, mainDriver, seed, sqlite, statements } from './support/app.js';
import type { StatementSpy } from './support/app.js';
import { Customer, Invoice, Note } from './support/models.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

const invalidator = (): CachedModelInvalidator => DI.resolve(CachedModelInvalidator);

for (const transport of TRANSPORTS) {
  describe(`invalidating what the ORM cannot see on ${transport}`, function () {
    this.timeout(30_000);
    invalidatingUnseen(transport);
  });
}

function invalidatingUnseen(transport: string): void {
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

  it('drops every list of a model', async () => {
    const list = () => Invoice.where('customer_id', 1).cache({ ttl: '1m' });
    await list();
    await invalidator().model(Invoice);
    await list();

    expect(seen).to.deep.eq([['any:invoice', 'bulk:invoice']]);
    expect(sql.selects('customer_id')).to.have.length(2);
  });

  it('drops one row, precisely when its partitions are named', async () => {
    await invalidator().row(Customer, 1);
    await invalidator().row(Invoice, 1, { customer_id: 1 });
    await invalidator().row(Invoice, 2);

    expect(seen).to.deep.eq([
      ['row:customer:1', 'any:customer'],
      ['row:invoice:1', 'part:invoice:customer_id=1', 'any:invoice'],
      ['any:invoice', 'bulk:invoice'],
    ]);
  });

  it('publishes after the commit inside a transaction', async () => {
    await mainDriver().transaction(async () => {
      await invalidator().model(Customer);
      expect(seen).to.deep.eq([]);
    });

    expect(seen).to.deep.eq([['any:customer', 'bulk:customer']]);
  });

  it('refuses a model that is not cacheable', async () => {
    await expect(invalidator().model(Note)).to.be.rejectedWith(InvalidArgument, 'Note is not declared cacheable, so nothing of it is cached');
    await expect(invalidator().row(Note, 1)).to.be.rejectedWith(InvalidArgument, 'Note is not declared cacheable');
  });
}

it('refuses to invalidate a model whose connection is not configured', async () => {
  const app = await bootCacheApp({ db: { DefaultConnection: 'other', Connections: [sqlite('other')] } });
  try {
    await expect(invalidator().model(Customer)).to.be.rejectedWith(OrmConnectionMissing, 'Customer: no ORM connection answers to "main"');
  } finally {
    await app.dispose();
  }
}).timeout(30_000);

class CustomerElsewhere extends ConnectionRouter {
  public route(model: Class<ModelBase> | undefined, base: string): string {
    return model === Customer ? 'second' : base;
  }

  public hasOwnTable(model: Class<ModelBase>): boolean {
    return model !== Customer;
  }
}

for (const transport of TRANSPORTS) {
  describe(`invalidating a model on a routed connection on ${transport}`, function () {
    this.timeout(30_000);
    invalidatingRouted(transport);
  });
}

function invalidatingRouted(transport: string): void {
  let app: TestApp;
  let seen: string[][];

  beforeEach(async () => {
    app = await bootCacheApp({
      transport,
      db: { DefaultConnection: 'main', Connections: [sqlite('main'), sqlite('second')] },
      register: (container) => container.register(CustomerElsewhere).as(ConnectionRouter),
    });
    seen = await heard(app);
  });

  afterEach(async () => {
    await app.dispose();
  });

  it("bumps after the commit of a transaction on the model's routed connection", async () => {
    await Customer.transaction(async () => {
      await invalidator().row(Customer, 1);
      expect(seen).to.deep.eq([]);
    });

    expect(seen).to.deep.eq([['row:customer:1', 'any:customer']]);
  });
}
