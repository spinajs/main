import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import type { IConfigLike } from '@spinajs/configuration';
import { _modelProxyFactory, MigrationTransactionMode, Orm } from '@spinajs/orm';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import { __mutex__, OrmMutex, dbNowMs } from '../src/index';

import chaiAsPromised from 'chai-as-promised';
import * as chai from 'chai';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { join, normalize, resolve } from 'path';
import { Mutex, mutex_create, mutex_get, mutex_delete, mutex_acquire, mutex_release, mutex_wait, mutex_renew, processIdentity } from '@spinajs/threading';
import '@spinajs/log';
import '@spinajs/orm-sqlite';
import { DateTime } from 'luxon';
import * as sinon from 'sinon';

chai.use(chaiAsPromised);

function dir(path: string) {
  return resolve(normalize(join(process.cwd(), 'test', path)));
}

export class ConnectionConf extends FrameworkConfiguration {
  // The tests are written against no package config; the file sources would load every installed @spinajs package's.
  protected loadSources(): void {
    this.Sources = [];
  }

  protected onLoad(): IConfigLike {
    return {
      logger: {
        targets: [
          {
            name: 'Empty',
            type: 'ConsoleTarget',
          },
        ],

        rules: [{ name: '*', level: 'trace', target: 'Empty' }],
      },

      db: {
        DefaultConnection: 'sqlite',
        Connections: [
          {
            Driver: 'orm-driver-sqlite',
            Filename: ':memory:',
            Name: 'sqlite',
            Migration: {
              Table: 'orm_migrations',
              Transaction: {
                Mode: MigrationTransactionMode.PerMigration,
              },
            },
          },
        ],
      },
    };
  }
}

describe('orm-threading', function () {
  this.timeout(15000);
  before(() => {
    DI.register(OrmMutex).as(Mutex);
    DI.register(ConnectionConf).as(Configuration);
  });

  beforeEach(async () => {
    await DI.resolve(Configuration, [null, null, [dir('./config')]]);
    await migrateTestDatabase();
  });

  afterEach(async () => {
    sinon.restore();
    DI.clearCache();
  });

  it('Should create', async () => {
    await mutex_create({
      Name: 'test',
      Holder: 'test-1',
    });

    const m = await __mutex__.get('test');
    expect(m).to.be.not.null;
    expect(m.Name).to.eq('test');
    expect(m.Holder).to.eq('test-1');
    expect(m.Locked).to.eq(false);
  });

  it('should delete', async () => {
    await mutex_create({
      Name: 'test',
      Holder: 'test-1',
    });

    let m = await __mutex__.get('test');
    expect(m).to.be.not.null;

    const r = await mutex_delete({
      Name: 'test',
      Holder: 'test-1',
    });

    expect(r).to.be.true;

    m = await __mutex__.get('test');
    expect(m).to.be.undefined;
  });

  it('Should not delete if holder not same', async () => {
    await mutex_create({
      Name: 'test',
      Holder: 'test-1',
    });

    const r = await mutex_delete({
      Name: 'test',
      Holder: 'test-2',
    });

    expect(r).to.be.false;

    let m = await __mutex__.get('test');
    expect(m).to.be.not.null;
  });

  it('Should create on acquire', async () => {
    const result = await mutex_acquire({
      Name: 'test',
      Holder: 'test-1',
    });

    expect(result.Locked).to.be.true;

    let m = await __mutex__.get('test');
    expect(m).to.be.not.null;
    expect(m.Locked).to.be.true;
    expect(m.Holder).to.eq('test-1');
  });

  it('should acquire', async () => {
    await mutex_create({
      Name: 'test',
      Holder: 'test-1',
    });

    let m = await __mutex__.get('test');
    expect(m.Locked).to.be.false;

    await mutex_acquire({
      Name: 'test',
      Holder: 'test-1',
    });

    await m.refresh();

    expect(m.Locked).to.be.true;
  });

  it('Should grant a free lock to only one of two racing holders', async () => {
    await mutex_create({ Name: 'test', Holder: 'test-1' });

    const results = await Promise.all([mutex_acquire({ Name: 'test', Holder: 'test-1' }), mutex_acquire({ Name: 'test', Holder: 'test-2' })]);

    expect(results.filter((r) => r.Locked)).to.have.length(1);
  });

  it('Should return the locked state and stamp Updated_at on acquire', async () => {
    await mutex_create({ Name: 'test', Holder: 'test-1' });
    const before = await __mutex__.get('test');

    const r = await mutex_acquire({ Name: 'test', Holder: 'test-1' });
    expect(r.Mutex.Locked).to.be.true;

    await before.refresh();
    expect(before.Updated_at.toMillis()).to.be.gt(before.Created_at.toMillis());
  });

  it('Should not delete a locked mutex', async () => {
    await mutex_acquire({ Name: 'test', Holder: 'test-1' });

    const r = await mutex_delete({ Name: 'test', Holder: 'test-1' });

    expect(r).to.be.false;
    expect(await __mutex__.get('test')).to.be.not.undefined;
  });

  it('Should resolve wait for a mutex that does not exist', async () => {
    expect(await mutex_wait('missing', 1000)).to.be.true;
  });

  it('should release', async () => {
    const r = await mutex_acquire({
      Name: 'test',
      Holder: 'test-1',
    });

    let m = await __mutex__.get('test');
    expect(m.Locked).to.be.true;

    await mutex_release(r.Mutex);

    await m.refresh();
    expect(m.Locked).to.be.false;
  });

  it('should not release by other holder', async () => {
    const r = await mutex_acquire({
      Name: 'test',
      Holder: 'test-1',
    });

    let m = await __mutex__.get('test');
    expect(m.Locked).to.be.true;

    await mutex_release({
      Name: 'test',
      Holder: 'test-2',
    });

    await m.refresh();
    expect(m.Locked).to.be.true;
  });

  it('Should delete on release', async () => {
    const r = await mutex_acquire({
      Name: 'test',
      Holder: 'test-1',
    });

    const m = await __mutex__.get('test');
    expect(m.Locked).to.be.true;

    await mutex_release(r.Mutex, true);

    const m2 = await __mutex__.get('test');
    expect(m2).to.be.undefined;
  });

  it('Should get', async () => {
    const r = await mutex_acquire({
      Name: 'test',
      Holder: 'test-1',
    });

    const m = await mutex_get('test');
    expect(m).to.be.not.null;
    expect(m?.Name).to.eq('test');
    expect(m?.Holder).to.eq('test-1');

    const m2 = await mutex_get('test2');
    expect(m2).to.be.undefined;
  });

  it('should wait', async () => {
    const r = await mutex_acquire({
      Name: 'test',
      Holder: 'test-1',
    });

    setTimeout(async () => {
      await mutex_release({
        Name: 'test',
        Holder: 'test-1',
      });
    }, 3000);

    const start = DateTime.now();

    await mutex_wait('test');

    const diff = DateTime.now().diff(start);
    expect(diff.milliseconds).to.be.gt(2500);
  });

  it('Should stop checking once a check of wait() failed', async () => {
    DI.get(Configuration)!.set('threading.mutex.checkInterval', 10);
    const mutex = await DI.resolve(Mutex);
    const get = sinon.stub(mutex, 'get').rejects(new Error('no database'));

    await expect(mutex.wait('test')).to.be.rejectedWith('no database');
    const checks = get.callCount;
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(get.callCount).to.eq(checks);
  });

  describe('schema and clock', () => {
    it('Should create the LockedUntil column', async () => {
      const orm = await DI.resolve(Orm);
      const columns = await orm.Connections.get('sqlite')!.schema().tableInfo('__mutex__');

      expect(columns.map((c) => c.Name)).to.include('LockedUntil');
    });

    it('Should read epoch ms from the sqlite clock', async () => {
      const orm = await DI.resolve(Orm);
      const now = await dbNowMs(orm.Connections.get('sqlite')!);

      expect(Math.abs(now - Date.now())).to.be.lessThan(2000);
    });

    it('Should read the clock of the connection, whatever its driver is called', async () => {
      const orm = await DI.resolve(Orm);
      const driver = orm.Connections.get('sqlite')!;
      sinon.stub(driver, 'clock').returns({ epochMillis: () => Promise.resolve(1234) } as unknown as ReturnType<typeof driver.clock>);

      expect(await dbNowMs(driver)).to.eq(1234);
    });
  });
  describe('default holder', () => {
    it('Should use the process identity when Holder is not given', async () => {
      const r = await mutex_acquire({ Name: 'test' });

      expect(r.Locked).to.be.true;
      const m = await __mutex__.get('test');
      expect(m.Holder).to.eq(processIdentity());
    });

    it('Should not share a lock with another replica of the same app', async () => {
      const appName = DI.get(Configuration)!.get<string>('app.name', 'spina-js');
      await mutex_acquire({ Name: 'test', Holder: appName });

      const r = await mutex_acquire({ Name: 'test' });

      expect(r.Locked).to.be.false;
    });

    it('Should use threading.mutex.holder when configured', async () => {
      DI.get(Configuration)!.set('threading.mutex.holder', 'fixed-holder');

      await mutex_acquire({ Name: 'test' });

      const m = await __mutex__.get('test');
      expect(m.Holder).to.eq('fixed-holder');
    });

    it('Should prefer an explicit Holder over the configured one', async () => {
      DI.get(Configuration)!.set('threading.mutex.holder', 'fixed-holder');

      await mutex_acquire({ Name: 'test', Holder: 'explicit' });

      const m = await __mutex__.get('test');
      expect(m.Holder).to.eq('explicit');
    });
  });
  describe('atomic acquire', () => {
    it('Should not acquire when locked by another holder', async () => {
      await mutex_acquire({ Name: 'test', Holder: 'test-1' });

      const r = await mutex_acquire({ Name: 'test', Holder: 'test-2' });

      expect(r.Locked).to.be.false;
      expect(r.Mutex.Holder).to.eq('test-1');
      const m = await __mutex__.get('test');
      expect(m.Holder).to.eq('test-1');
    });

    it('Should grant exactly one of concurrent acquires on an existing mutex', async () => {
      await mutex_create({ Name: 'test', Holder: 'creator' });

      const results = await Promise.all(Array.from({ length: 10 }, (_v, i) => mutex_acquire({ Name: 'test', Holder: `replica-${i}` })));

      const winners = results.filter((r) => r.Locked);
      expect(winners).to.have.length(1);
      const m = await __mutex__.get('test');
      expect(m.Holder).to.eq(winners[0].Mutex.Holder);
    });

    it('Should grant exactly one of concurrent acquires on a missing mutex', async () => {
      const results = await Promise.all(Array.from({ length: 10 }, (_v, i) => mutex_acquire({ Name: 'test', Holder: `replica-${i}` })));

      expect(results.filter((r) => r.Locked)).to.have.length(1);
    });

    it('Should let the holder acquire again, and free it with one release', async () => {
      expect((await mutex_acquire({ Name: 'test', Holder: 'test-1' })).Locked).to.be.true;
      expect((await mutex_acquire({ Name: 'test', Holder: 'test-1' })).Locked).to.be.true;

      await mutex_release({ Name: 'test', Holder: 'test-1' });

      const m = await __mutex__.get('test');
      expect(m.Locked).to.be.false;
    });
  });
  describe('lock expiry', () => {
    const T0 = 1_000_000;
    let now: sinon.SinonStub;

    beforeEach(() => {
      now = sinon.stub(DI.resolve(Mutex) as any, 'now').resolves(T0);
    });

    afterEach(() => {
      sinon.restore();
    });

    it('Should store LockedUntil = now + ttl', async () => {
      await mutex_acquire({ Name: 'test', Holder: 'test-1', ttl: 5000 });

      expect((await mutex_get('test'))!.LockedUntil).to.eq(T0 + 5000);
    });

    it('Should use threading.mutex.ttl when ttl is not given', async () => {
      DI.get(Configuration)!.set('threading.mutex.ttl', 2000);

      await mutex_acquire({ Name: 'test', Holder: 'test-1' });

      expect((await mutex_get('test'))!.LockedUntil).to.eq(T0 + 2000);
    });

    it('Should never expire with ttl 0', async () => {
      await mutex_acquire({ Name: 'test', Holder: 'test-1', ttl: 0 });
      now.resolves(T0 + 10 * 365 * 24 * 3600 * 1000);

      const r = await mutex_acquire({ Name: 'test', Holder: 'test-2' });

      expect((await mutex_get('test'))!.LockedUntil).to.be.null;
      expect(r.Locked).to.be.false;
    });

    it('Should not let another holder take a lock that has not expired', async () => {
      await mutex_acquire({ Name: 'test', Holder: 'test-1', ttl: 5000 });
      now.resolves(T0 + 4999);

      expect((await mutex_acquire({ Name: 'test', Holder: 'test-2', ttl: 5000 })).Locked).to.be.false;
    });

    it('Should let another holder take an expired lock', async () => {
      await mutex_acquire({ Name: 'test', Holder: 'test-1', ttl: 5000 });
      now.resolves(T0 + 5001);

      const r = await mutex_acquire({ Name: 'test', Holder: 'test-2', ttl: 5000 });

      expect(r.Locked).to.be.true;
      expect(r.Mutex.Holder).to.eq('test-2');
      expect(r.Mutex.LockedUntil).to.eq(T0 + 5001 + 5000);
    });

    it('Should extend the lock on renew', async () => {
      await mutex_acquire({ Name: 'test', Holder: 'test-1', ttl: 5000 });
      now.resolves(T0 + 4000);

      expect(await mutex_renew({ Name: 'test', Holder: 'test-1', ttl: 5000 })).to.be.true;
      expect((await mutex_get('test'))!.LockedUntil).to.eq(T0 + 9000);

      now.resolves(T0 + 6000);
      expect((await mutex_acquire({ Name: 'test', Holder: 'test-2', ttl: 5000 })).Locked).to.be.false;
    });

    it('Should not renew a lock another holder took over', async () => {
      await mutex_acquire({ Name: 'test', Holder: 'test-1', ttl: 5000 });
      now.resolves(T0 + 6000);
      await mutex_acquire({ Name: 'test', Holder: 'test-2', ttl: 5000 });

      expect(await mutex_renew({ Name: 'test', Holder: 'test-1', ttl: 5000 })).to.be.false;
    });

    it('Should not renew a released lock', async () => {
      await mutex_acquire({ Name: 'test', Holder: 'test-1', ttl: 5000 });
      await mutex_release({ Name: 'test', Holder: 'test-1' });

      expect(await mutex_renew({ Name: 'test', Holder: 'test-1', ttl: 5000 })).to.be.false;
    });

    it('Should clear LockedUntil on release', async () => {
      await mutex_acquire({ Name: 'test', Holder: 'test-1', ttl: 5000 });

      await mutex_release({ Name: 'test', Holder: 'test-1' });

      expect((await mutex_get('test'))!.LockedUntil).to.be.null;
    });

    it('Should reject a negative ttl', async () => {
      await expect(mutex_acquire({ Name: 'test', Holder: 'test-1', ttl: -1 })).to.be.rejected;
    });

    it('Should treat an expired lock as released in wait()', async () => {
      await mutex_acquire({ Name: 'test', Holder: 'test-1', ttl: 5000 });
      now.resolves(T0 + 6000);

      expect(await mutex_wait('test', 2000)).to.be.true;
    });
  });
});
