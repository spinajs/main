import * as chai from 'chai';
import { expect } from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { DI } from '@spinajs/di';
import { Orm } from '@spinajs/orm';
import { JobModel } from '@spinajs/queue';
import {
  Clock,
  DbClock,
  FakeClock,
  NonRetryableError,
  RunAbortedError,
  ScheduleValidationError,
} from '../src/index.js';
import { applySchedulerSchema } from './support/config.js';
import { bootTestEnv, disposeTestEnv } from './support/env.js';

chai.use(chaiAsPromised);

const connection = (name: string) => DI.get(Orm)!.Connections.get(name)!;

describe('scheduler config', () => {
  it('fills the defaults of a partial section, nested blocks included', async () => {
    await bootTestEnv();
    const { ok, value } = await applySchedulerSchema({ tick: 500, retention: { runs: '10d' } });
    expect(ok).to.eq(true);
    expect(value).to.deep.include({ tick: 500, leaseTtl: 60_000, events: { pollInterval: 1000 } });
    expect(value.retention).to.deep.eq({ enabled: true, schedule: '30 3 * * *', runs: '10d', logs: '7d', errors: '90d' });
  });

  it('error classes carry their data', () => {
    expect(new RunAbortedError('timeout').reason).to.eq('timeout');
    expect(new NonRetryableError('x')).to.be.instanceOf(Error);
    expect(new ScheduleValidationError(['a', 'b']).message)
      .to.contain(' - a')
      .and.contain(' - b');
  });

  it('boots the test environment with a FakeClock and sqlite', async () => {
    const { clock } = await bootTestEnv({ now: '2026-01-05T10:00:00Z' });
    expect(DI.resolve(Clock)).to.eq(clock);
    expect(clock).to.be.instanceOf(FakeClock);
    expect(clock.now()).to.eq(Date.parse('2026-01-05T10:00:00Z'));
  });

  it('gives every boot fresh sqlite databases with the queue tables', async () => {
    await bootTestEnv();
    expect([...DI.get(Orm)!.Connections.keys()]).to.include.members(['sqlite', 'queue']);
    expect(await JobModel.all()).to.deep.eq([]);
    await connection('sqlite')
      .schema()
      .createTable('leftover', (t) => t.int('id'));
    expect(await connection('sqlite').schema().tableExists('leftover')).to.eq(true);

    await bootTestEnv();
    expect(await connection('sqlite').schema().tableExists('leftover')).to.eq(false);
  });

  it('resolves DbClock against the FakeClock of the latest boot', async () => {
    await bootTestEnv({ now: '2026-01-05T10:00:00Z' });
    await DI.resolve(DbClock).sync();

    const { clock } = await bootTestEnv({ now: '2026-03-01T08:00:00Z' });
    clock.dbSkewMs = 5000;
    const db = DI.resolve(DbClock);
    expect(await db.sync()).to.eq(Date.parse('2026-03-01T08:00:05Z'));
    await clock.advance(1000);
    expect(db.now()).to.eq(Date.parse('2026-03-01T08:00:06Z'));
  });

  after(() => disposeTestEnv());
});
