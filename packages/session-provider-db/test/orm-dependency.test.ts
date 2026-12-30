import 'mocha';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect } from 'chai';
import sinon from 'sinon';
import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { Orm, PendingMigrationsException } from '@spinajs/orm';
import { UserSession } from '@spinajs/authn-session';
import { DbSessionStore } from '../src/index.js';
import { DbSessionTestConfiguration, bootStore, bootStoreAlone, disposeStore } from './support.js';

const alice = { type: 'user', id: 'alice' };

describe('db session provider and the Orm', function () {
  this.timeout(30000);

  let folder: string;
  let Filename: string;

  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), 'session-db-'));
    Filename = join(folder, 'sessions.sqlite');
  });

  afterEach(async () => {
    sinon.restore();
    await disposeStore();
    await rm(folder, { recursive: true, force: true });
  });

  it('works when nothing resolved the Orm before the store', async () => {
    await bootStore({}, { Filename });

    const store = await bootStoreAlone({ Filename });

    await store.save(new UserSession({ SessionId: 's-1', Subject: alice, State: 'active', Data: new Map() }));
    expect((await store.restore('s-1'))?.Subject.id).to.equal('alice');
  });

  it('refuses to start on a database with pending migrations', async () => {
    const error: unknown = await bootStoreAlone({ Filename }).then(
      () => undefined,
      (err: unknown) => err,
    );

    expect(error).to.be.instanceOf(PendingMigrationsException);
  });

  it('is disposed before the connections close', async () => {
    await bootStore({}, { Filename });
    await disposeStore();
    const app = DI.child({ isolateSingletons: true });
    app.register(DbSessionTestConfiguration).as(Configuration);
    await app.resolve(Configuration);
    await app.resolve(DbSessionStore);
    const store = sinon.spy(DbSessionStore.prototype, 'dispose');
    const orm = sinon.spy(Orm.prototype, 'dispose');

    await app.dispose();

    expect(store.firstCall.calledBefore(orm.firstCall)).to.equal(true);
  });
});
