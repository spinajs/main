import { DI } from '@spinajs/di';
import { expect } from 'chai';
import 'mocha';
import { bootUow, registerUowConnection, UowClient, UowOrder } from './uowFixture.js';

async function ids(source: AsyncIterable<UowOrder>): Promise<number[]> {
  const out: number[] = [];
  for await (const row of source) {
    out.push(row.Id);
    // A page that restarts or repeats would loop for ever; twice the row count is enough to see it.
    if (out.length > 10) break;
  }
  return out;
}

// `:memory:` sqlite has no read handle, so stream() pages by keyset (as the keyset suite of stream.test.ts).
describe('stream() by keyset over a join', function () {
  this.timeout(60000);

  before(() => {
    registerUowConnection();
  });

  beforeEach(async () => {
    await bootUow();
    await UowClient.insert({ Name: 'acme' });
    await UowClient.insert({ Name: 'globex' });
    for (const client_id of [2, 1, 2, 1, 2]) {
      await UowOrder.insert({ Total: 10, client_id });
    }
  });

  afterEach(() => DI.clearCache());

  it('pages a query with a join callback in order, and ends', async function () {
    this.timeout(10000);
    const query = UowOrder.query()
      .leftJoin<UowClient>(UowClient, function () {
        this.where('Name', 'acme');
      })
      .order('Id');

    expect(await ids(query.stream({ batchSize: 2 }))).to.deep.equal([1, 2, 3, 4, 5]);
  });

  it('pages a query with a to-one populate in order, and ends', async function () {
    this.timeout(10000);
    const query = UowOrder.query().populate('Client').order('Id');

    expect(await ids(query.stream({ batchSize: 2 }))).to.deep.equal([1, 2, 3, 4, 5]);
  });

  it('pages a query with an explicit alias and a join in order, and ends', async function () {
    this.timeout(10000);
    const query = UowOrder.query()
      .setAlias('o')
      .leftJoin<UowClient>(UowClient, function () {
        this.where('Name', 'acme');
      })
      .order('Id');

    expect(await ids(query.stream({ batchSize: 2 }))).to.deep.equal([1, 2, 3, 4, 5]);
  });
});
