import { DI } from '@spinajs/di';
import { SortOrder } from '@spinajs/orm';
import { expect } from 'chai';
import 'mocha';
import { bootUow, captureStatements, registerUowConnection, UowClient, UowOrder } from './uowFixture.js';

describe('sqlite selectCount() of a paged query', function () {
  this.timeout(25000);

  before(() => registerUowConnection());

  beforeEach(async () => {
    await bootUow();
    await UowClient.insert({ Name: 'acme' });
    for (const Total of [10, 20, 30, 40, 50]) {
      await UowOrder.insert({ Total, client_id: 1 });
    }
  });

  afterEach(() => {
    DI.clearCache();
  });

  const page = (skip: number) => UowOrder.where('Total', '>', 10).order('Total', SortOrder.DESC).take(2).skip(skip);

  for (const skip of [0, 2, 10]) {
    it(`counts every matching row with skip(${skip})`, async () => {
      expect(await page(skip).selectCount()).to.eq(4);
    });
  }

  it('a clone counts, and the page itself keeps its order and its offset', async () => {
    const query = page(2);

    expect(await query.clone().selectCount()).to.eq(4);

    expect((await query).map((o) => o.Total)).to.deep.eq([30, 20]);
  });

  it('sends neither an ORDER BY nor an OFFSET, also for a sort by a relation column', async () => {
    const capture = captureStatements();
    const total = await UowOrder.where('Total', '>', 10).order('Client.Name', SortOrder.ASC).order('Total', SortOrder.ASC).skip(2).selectCount();
    capture.restore();

    expect(total).to.eq(4);
    expect(capture.statements).to.have.length(1);
    expect(capture.statements[0].expression).not.to.match(/ORDER BY|OFFSET/);
  });
});
