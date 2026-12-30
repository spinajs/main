import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { cache } from '@spinajs/cache';
import type { TagBump } from '@spinajs/cache';
import { AsyncService } from '@spinajs/di';
import { MessageBus } from '@spinajs/message-bus';
import { ProcessBus } from '@spinajs/message-bus/testing';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';
import { CacheTagLogWriteFailed, DbMessageTransport, DbTagBus } from '../src/index.js';
import { CACHE_TAG_LOG_TABLE } from '../src/tag-log.js';
import { SILENT_LOGGER, bootCacheApp, driverNamed, mainDriver, otherProcess, otherTransport, statements } from './support/app.js';
import { logRows } from './support/log.js';
import { Customer } from './support/models.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

const dropLog = (): PromiseLike<unknown> => mainDriver().schema().dropTable(CACHE_TAG_LOG_TABLE);

describe('DbMessageTransport', function () {
  this.timeout(30_000);

  let app: TestApp;
  let bus: MessageBus;
  let here: string[][];
  let transport: DbMessageTransport;
  let other: ProcessBus;
  let there: string[][];

  const hear = (on: MessageBus, heard: string[][]): Promise<void> => new Promise((resolve) => void on.subscribe(({ tags }) => heard.push([...tags]), resolve));

  beforeEach(async () => {
    app = await bootCacheApp();
    bus = await app.resolve(MessageBus);
    transport = await otherTransport();
    other = new ProcessBus(transport);
    here = [];
    there = [];
    await Promise.all([hear(bus, here), hear(other, there)]);
  });

  afterEach(async () => {
    await other.dispose();
    await app.dispose();
  });

  const own = async (): Promise<DbMessageTransport> => {
    const found = await bus.transport();
    if (!(found instanceof DbMessageTransport)) throw new Error('the bus does not use DbMessageTransport');
    return found;
  };

  it('carries a message to the other processes as it was sent, and not back into its own', async () => {
    await bus.publish(['a', 'b']);
    await other.publish(['c']);
    there.length = 0;
    await transport.poll();
    await (await own()).poll();

    expect(there).to.deep.eq([['a', 'b']]);
    expect(here).to.deep.eq([['a', 'b'], ['c']]);
  });

  it('commits and rolls back a message with the transaction of its publisher', async () => {
    await expect(
      mainDriver().transaction(async () => {
        await bus.publish(['a']);
        throw new Error('roll back');
      }),
    ).to.be.rejectedWith('roll back');
    expect(here).to.deep.eq([['a']]);
    await mainDriver().transaction(() => bus.publish(['b']));
    await transport.poll();

    expect(here).to.deep.eq([['a'], ['b'], ['b']]);
    expect(there).to.deep.eq([['b']]);
  });

  it('writes on cache.orm.tagLog.connection: a transaction on another connection does not hold the message', async () => {
    await driverNamed('reports').transaction(async () => {
      await bus.publish(['a']);
      await transport.poll();
    });

    expect(await logRows(driverNamed('reports'))).to.deep.eq([]);
    expect([here, there]).to.deep.eq([[['a']], [['a']]]);
  });

  it('carries an invalidation of the cache', async () => {
    await cache().invalidate(['report:total']);
    await transport.poll();

    expect([here, there]).to.deep.eq([[['report:total']], [['report:total']]]);
  });

  // CacheService listens on both: a row that both read would drop its tag a second time, up to one poll later.
  it('shares the log with DbTagBus, and each reads its own rows only', async () => {
    const bumps: TagBump[] = [];
    const tagBus = otherProcess();
    const stop = tagBus.subscribe((heard) => bumps.push(...heard));
    await tagBus.poll();
    await (await app.resolve(DbTagBus)).publish([{ tag: 'bump', version: '1' }]);
    await bus.publish(['message']);
    await tagBus.poll();
    await transport.poll();
    stop();

    expect([bumps, there]).to.deep.eq([[{ tag: 'bump', version: '1' }], [['message']]]);
  });

  it('drops a value once for a write and once for an invalidation: what is cached right after stays through the next polls', async () => {
    const list = (): Promise<unknown> => Promise.resolve(Customer.where('Name', 'ann').cache({ ttl: '1m' }));
    const total = (compute: () => Promise<string>): Promise<string> => cache().wrap('total', { ttl: '1m', tags: ['report:total'] }, compute);
    await list();
    await Customer.insert({ Id: 1, Name: 'ann' });
    await cache().invalidate(['report:total']);
    const sql = statements();
    await list();
    await total(() => Promise.resolve('kept'));
    for (let poll = 0; poll < 2; poll += 1) {
      await (await own()).poll();
      await (await app.resolve(DbTagBus)).poll();
    }
    await list();

    expect(sql.selects('customer')).to.have.length(1);
    expect(await total(() => Promise.resolve('computed again'))).to.eq('kept');
  });

  it('names the tag log when the message of a transaction cannot be written, and the plain error outside one', async () => {
    // Both transports know the table by now, so its loss is a failure and not a missing migration.
    await bus.publish(['a']);
    await dropLog();
    const outside: unknown = await bus.publish(['b']).catch((error: unknown) => error);

    await expect(mainDriver().transaction(() => bus.publish(['c']))).to.be.rejectedWith(CacheTagLogWriteFailed, 'cache_tag_log');
    expect(outside).to.be.instanceOf(Error).and.not.instanceOf(CacheTagLogWriteFailed);
    expect(here).to.deep.eq([['a'], ['b'], ['c']]);
  });

  it('keeps a message in the process when the log is missing from the start', async () => {
    await dropLog();
    await transport.send({ origin: 'x', tags: ['a'] });
  });

  it('writes a message that a server resolved after the Orm sends while it ends', async () => {
    let tags: string[] = [];
    class Server extends AsyncService {
      public override async dispose(): Promise<void> {
        await bus.publish(['last']);
        tags = (await logRows()).map((row) => row.tag);
      }
    }
    await app.resolve(Server);
    await app.container.dispose();

    expect([tags.at(-1), bus.Disposed]).to.deep.eq(['last', true]);
  });

  it('stops reading when its bus is disposed', async () => {
    await bus.publish(['a']);
    await other.dispose();

    expect(await transport.poll()).to.eq(0);
    expect(there).to.deep.eq([]);
  });

  it('keeps the messages in the process when the application has no Orm', async () => {
    await other.dispose();
    await app.dispose();
    app = await createTestApp({ config: { logger: SILENT_LOGGER } });
    bus = await app.resolve(MessageBus);
    here = [];
    await hear(bus, here);
    await bus.publish(['a']);

    expect(await bus.transport()).to.be.instanceOf(DbMessageTransport);
    expect(here).to.deep.eq([['a']]);
  });
});
