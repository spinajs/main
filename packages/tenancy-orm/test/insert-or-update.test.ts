import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { OrmException, UniqueViolation } from '@spinajs/orm';
import type { TestApp } from '@spinajs/testing';
import { InvalidOperation } from '@spinajs/exceptions';
import { bootApp } from './support/app.js';
import { Invoice } from './support/models.js';
import { everywhere, inTenant } from './support/scope.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

const stored = async (): Promise<string[]> => (await everywhere(() => Invoice.query())).map((row) => `${row.Id}:${row.code}:${row.tenant_id}`).sort();

describe('insertOrUpdate() of a new tenant model with a key', function () {
  this.timeout(30_000);

  let app: TestApp;

  before(async () => {
    app = await bootApp();
  });

  after(async () => {
    await app?.dispose();
  });

  beforeEach(async () => {
    await everywhere(async () => {
      await Invoice.destroy().where('Id', '>', 0);
      await Invoice.insert({ Id: 1, code: 'A', status: 'open', tenant_id: 't1' });
      await Invoice.insert({ Id: 2, code: 'B', status: 'open', tenant_id: 't2' });
    });
  });

  it("updates the tenant's own row and inserts a key no row has", async () => {
    await inTenant('t1', () => new Invoice({ Id: 1, code: 'A2', status: 'open', tenant_id: 't1' }).insertOrUpdate());
    await inTenant('t1', () => new Invoice({ Id: 3, code: 'C', status: 'open', tenant_id: 't1' }).insertOrUpdate());

    expect(await stored()).to.deep.eq(['1:A2:t1', '2:B:t2', '3:C:t1']);
  });

  it("answers UniqueViolation, as insert() does, for the key of another tenant's row and leaves that row alone", async () => {
    const write = (method: 'insert' | 'insertOrUpdate') => inTenant('t1', () => (method === 'insert' ? new Invoice({ Id: 2, code: 'X', status: 'open', tenant_id: 't1' }).insert() : new Invoice({ Id: 2, code: 'X', status: 'open', tenant_id: 't1' }).insertOrUpdate())).catch((err: unknown) => err);

    const refused = await write('insertOrUpdate');

    expect(refused).to.be.instanceOf(UniqueViolation);
    expect((refused as Error).message).to.eq(((await write('insert')) as Error).message);
    expect(await stored()).to.deep.eq(['1:A:t1', '2:B:t2']);
  });

  it('needs the tenant column set: the UPDATE runs first, and only an insert fills it in', async () => {
    await expect(inTenant('t1', () => new Invoice({ Id: 3, code: 'C', status: 'open' }).insertOrUpdate())).to.be.rejectedWith(OrmException, 'Field tenant_id cannot be null');
    await expect(inTenant('t1', () => new Invoice({ Id: 3, code: 'C', status: 'open', tenant_id: 't2' }).insertOrUpdate())).to.be.rejectedWith(InvalidOperation, 'a row never changes its tenant');

    expect(await stored()).to.deep.eq(['1:A:t1', '2:B:t2']);
  });
});
