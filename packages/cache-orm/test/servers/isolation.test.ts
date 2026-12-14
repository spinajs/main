import 'mocha';
import { expect } from 'chai';
import { cache, rowTag } from '@spinajs/cache';
import { executeSql, sql } from '@spinajs/orm';
import type { ITransactionOptions } from '@spinajs/orm';
import type { TestApp } from '@spinajs/testing';
import { bootCacheApp } from '../support/app.js';
import { ISO_TABLE, IsoDoctor, MYSQL, POSTGRES, barrier, isoDriver, reachable, seedDoctors, serverDb, sqlState } from '../support/servers.js';
import type { Server } from '../support/servers.js';

/** The same read twice in one transaction, while another session changes the row and refills the cache in between. */
async function readTwice(options?: ITransactionOptions): Promise<string[]> {
  const one = () => IsoDoctor.where('Id', 1).cache({ ttl: '1m' });
  const read = barrier(2);
  const written = barrier(2);
  const inside = isoDriver().transaction(async () => {
    const [before] = await one();
    await read();
    await written();
    const [again] = await one();
    return [before.Name, again.Name];
  }, options);
  // outside the transaction's async context: a write that commits and its bump (sent here: no write middleware yet), then a read that stores the new row
  await read();
  await IsoDoctor.update({ Name: 'new' }).where('Id', 1);
  await cache().invalidate([rowTag(ISO_TABLE, '1')]);
  await one();
  await written();
  return inside;
}

function onServer(server: Server, body: () => void): void {
  describe(`a transaction on ${server.label} never sees the cache`, function () {
    this.timeout(30_000);

    let app: TestApp | undefined;

    before(async function () {
      if (await reachable(server)) return;
      if (server.required) throw new Error(`${server.label} at ${server.host}:${server.port} does not answer`);
      this.skip();
    });

    beforeEach(async () => {
      app = await bootCacheApp({ db: serverDb(server) });
      await seedDoctors();
    });

    afterEach(async () => {
      await app?.dispose();
    });

    body();
  });
}

onServer(MYSQL, () => {
  it('repeats its first read at the default level, REPEATABLE READ', async () => {
    const [first] = await executeSql(sql<{ level: string }>`SELECT @@transaction_isolation AS level`, { connection: 'iso' });
    expect(first?.level).to.eq('REPEATABLE-READ');

    expect(await readTwice()).to.deep.eq(['old', 'old']);
  });
});

onServer(POSTGRES, () => {
  it('repeats its first read at REPEATABLE READ', async () => {
    expect(await readTwice({ isolation: 'REPEATABLE READ' })).to.deep.eq(['old', 'old']);
  });

  it('lets SERIALIZABLE refuse a write skew, because the reads reach the database', async () => {
    const onCall = () => IsoDoctor.where('Shift', 1).where('OnCall', 1).cache({ ttl: '1m' });
    await onCall();
    const bothRead = barrier(2);
    const goOffCall = (id: number) =>
      isoDriver().transaction(
        async () => {
          const doctors: IsoDoctor[] = await onCall();
          await bothRead();
          if (doctors.length >= 2) await IsoDoctor.update({ OnCall: 0 }).where('Id', id);
        },
        { isolation: 'SERIALIZABLE' },
      );

    const settled = await Promise.allSettled([goOffCall(1), goOffCall(2)]);

    expect(settled.map((result) => (result.status === 'rejected' ? sqlState(result.reason) : 'committed')).sort()).to.deep.eq(['40001', 'committed']);
    expect(await IsoDoctor.where('OnCall', 1)).to.have.length(1);
  });
});
