import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { QueryResultCache, UnitOfWork, WriteObserver } from '@spinajs/orm';
import type { CaptureInterest, CapturedWrite, ResultCacheMiss, SelectQueryBuilder, WriteStatement } from '@spinajs/orm';
import { bootUow, registerUowConnection, rows, UowClient } from './uowFixture.js';

const lookups: string[] = [];
let answer: unknown[] | undefined;

/** A cache that would answer every select it is offered with `answer`. */
class AnsweringResultCache extends QueryResultCache {
  public async lookup(query: SelectQueryBuilder): Promise<unknown[] | ResultCacheMiss | undefined> {
    lookups.push(query.Table);
    return answer;
  }
}

const captured: CapturedWrite[] = [];

class ClientRecorder extends WriteObserver {
  public interest({ model }: WriteStatement): CaptureInterest | undefined {
    return model === UowClient ? { columns: '*', transactional: false } : undefined;
  }

  public async observe(write: CapturedWrite): Promise<void> {
    captured.push(write);
  }
}

// The ORM's own reads that feed an observer or a write decision must see the database, whatever a cache would answer.
describe('QueryResultCache: the ORM reads that must see the database', function () {
  this.timeout(10000);

  before(() => {
    registerUowConnection();
    DI.register(AnsweringResultCache).as(QueryResultCache);
    DI.register(ClientRecorder).as(WriteObserver);
  });

  after(() => {
    DI.unregister(AnsweringResultCache);
    DI.unregister(ClientRecorder);
  });

  beforeEach(async () => {
    answer = undefined;
    await bootUow();
    await UowClient.insert({ Name: 'ann' });
    lookups.length = 0;
    captured.length = 0;
  });

  afterEach(() => DI.clearCache());

  it('hands a write observer the rows the database holds before and after the write', async () => {
    answer = [{ Id: 1, Name: 'forged' }];

    await UowClient.update({ Name: 'bob' }).where('Id', 1);

    const change = captured[0]?.rows[0];
    expect({ before: change?.before?.Name, after: change?.after?.Name }).to.deep.equal({ before: 'ann', after: 'bob' });
    expect(lookups).to.have.length(0);
  });

  // A reload that read no row would turn the update into an insert of a row that exists.
  it('rebases a unit of work reload on the row the database holds', async () => {
    const client: UowClient = await UowClient.get(1);
    lookups.length = 0;
    answer = [];

    client.Name = 'ann2';
    await UnitOfWork.save(client, { reload: true });

    expect(lookups).to.have.length(0);
    answer = undefined;
    expect((await rows<{ Name: string }>('uow_client')).map((r) => r.Name)).to.deep.equal(['ann2']);
  });
});
