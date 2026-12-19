import { AsyncLocalStorage } from 'node:async_hooks';

import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import { DI } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { CaptureReadScope, Orm, QueryMiddleware, SelectQueryBuilder } from '@spinajs/orm';
import type { QueryBuilder } from '@spinajs/orm';

import { PersonalDataScope, PrivacyConfigError, PrivacyListener, privacy, tellPrivacyListeners } from '../src/index.js';
import type { PrivacyEvent } from '../src/index.js';
import { GRAPH_MODELS, Login } from './models/graph.js';
import { Holder, Spot } from './models/keys.js';
import { Seat } from './models/refused.js';
import { Order } from './models/shop.js';
import { boot, shutdown } from './support/db.js';
import { TestPersonalDataScope } from './support/scope.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

const inCapture = new AsyncLocalStorage<true>();
const HIDDEN_ORDER = 11;

class FlaggingCaptureScope extends CaptureReadScope {
  public run<T>(fn: () => Promise<T>): Promise<T> {
    return inCapture.run(true, fn);
  }
}

/** Stands in for an authorization filter: hides order 11 from every select outside the capture read scope. */
class HidesAnOrder extends QueryMiddleware {
  public beforeQueryExecution(query: QueryBuilder): void {
    if (query instanceof SelectQueryBuilder && query.Model?.name === 'Order' && !inCapture.getStore()) query.where('Id', '!=', HIDDEN_ORDER);
  }
}

const told: PrivacyEvent[] = [];

class Failing extends PrivacyListener {
  public on(): Promise<void> {
    return Promise.reject(new Error('listener down'));
  }
}

class RequiredFailing extends PrivacyListener {
  public readonly required = true;

  public on(): Promise<void> {
    return Promise.reject(new Error('required down'));
  }
}

class Recording extends PrivacyListener {
  public on(event: PrivacyEvent): Promise<void> {
    told.push(event);
    return Promise.resolve();
  }
}

function register(container: IContainer): void {
  container.register(FlaggingCaptureScope).as(CaptureReadScope);
  container.register(HidesAnOrder).as(QueryMiddleware);
  container.register(Failing).as(PrivacyListener);
  container.register(RequiredFailing).as(PrivacyListener);
  container.register(Recording).as(PrivacyListener);
}

const SEED: Record<string, Record<string, unknown>[]> = {
  addresses: [
    { Id: 1, Street: 'Main 1', DoorCode: '1234', Internal: 'x' },
    { Id: 2, Street: 'Side 2', DoorCode: '9999', Internal: 'y' },
  ],
  users: [
    { Id: 42, Email: 'ann@example.com', Name: 'Ann', ManagerId: null, TeamId: 5, AddressId: 1 },
    { Id: 7, Email: 'bob@example.com', Name: 'Bob', ManagerId: 42, TeamId: 5, AddressId: 2 },
  ],
  teams: [{ Id: 5, OwnerId: 42 }],
  team_members: [
    { Id: 1, TeamId: 5, UserId: 42, Nickname: 'ann' },
    { Id: 2, TeamId: 5, UserId: 7, Nickname: 'bob' },
  ],
  orders: [
    { Id: 10, UserId: 42, DeliveryAddress: 'Main 1', Amount: 5 },
    { Id: HIDDEN_ORDER, UserId: 42, DeliveryAddress: 'Main 1', Amount: 6 },
    { Id: 12, UserId: 7, DeliveryAddress: 'Side 2', Amount: 7 },
  ],
  order_notes: [
    { Id: 100, OrderId: 10, Text: 'ring twice' },
    { Id: 101, OrderId: 12, Text: 'leave at door' },
  ],
  newsletters: [
    { Id: 20, UserId: 42, Email: 'ann@example.com', SubscribedAt: '2026-01-01 00:00:00' },
    { Id: 21, UserId: 7, Email: 'bob@example.com', SubscribedAt: '2026-01-01 00:00:00' },
  ],
  messages: [
    { Id: 30, SenderId: 42, RecipientId: 7, Body: 'hi Bob' },
    { Id: 31, SenderId: 7, RecipientId: 42, Body: 'hi Ann' },
    { Id: 32, SenderId: 7, RecipientId: 7, Body: 'note to self' },
  ],
  logins: [
    { Id: 40, UserId: 42, Ip: '10.0.0.1', DeletedAt: '2026-01-01 00:00:00' },
    { Id: 41, UserId: 42, Ip: '10.0.0.2', DeletedAt: null },
  ],
  drafts: [{ Id: 50, UserId: 42, Body: 'old', ArchivedAt: '2026-01-01 00:00:00' }],
};

const ids = (rows: readonly Readonly<Record<string, unknown>>[] | undefined): unknown[] => (rows ?? []).map((r) => r.Id);

const driver = async () => {
  const connection = (await DI.resolve(Orm)).Connections.get('sqlite');
  if (!connection) throw new Error('no sqlite connection');
  return connection;
};

async function bootSeeded(config?: Readonly<Record<string, unknown>>): Promise<void> {
  await boot({ extra: [...GRAPH_MODELS.keys()], register, ...(config ? { config } : {}) });
  const sqlite = await driver();
  for (const [table, rows] of Object.entries(SEED)) await sqlite.insert().into(table).values(rows);
}

async function rowsOf42(): Promise<void> {
  const out = await privacy().export({ type: 'users', id: 42 });
  expect(out.subject).to.eq('users:42');
  expect(ids(out.models.User)).to.deep.eq([42]);
  expect(ids(out.models.Order)).to.have.members([10, HIDDEN_ORDER]);
  expect(ids(out.models.OrderNote)).to.deep.eq([100]);
  expect(ids(out.models.Newsletter)).to.deep.eq([20]);
  expect(ids(out.models.TeamMember)).to.deep.eq([1]);
  expect(ids(out.models.Message)).to.have.members([30, 31]);
  expect(out.models.Address).to.deep.eq([{ Id: 1, Street: 'Main 1' }]);
}

describe('subject export', function () {
  this.timeout(30000);

  before(() => bootSeeded());
  after(shutdown);
  beforeEach(() => {
    told.length = 0;
  });

  it('returns the rows of user 42 and no row of user 7', rowsOf42);

  it('holds soft-deleted and archived rows', async () => {
    expect((await Login.query().where('UserId', 42)).map((l) => l.Id)).to.deep.eq([41]);
    const found = await privacy().export({ type: 'users', id: 42 });
    expect(ids(found.models.Login)).to.have.members([40, 41]);
    expect(ids(found.models.Draft)).to.deep.eq([50]);
  });

  it('leaves out an outward row that a row outside the plan references', async () => {
    const sqlite = await driver();
    await sqlite.insert().into('depots').values([{ Id: 1, AddressId: 1 }]);
    try {
      expect((await privacy().export({ type: 'users', id: 42 })).models.Address).to.deep.eq([]);
    } finally {
      await sqlite.del().from('depots').where('Id', 1);
    }
  });

  it('does not reach rows of other subjects through a shared table', async () => {
    const out = await privacy().export({ type: 'users', id: 42 });
    expect(out.models.TeamMember.map((r) => r.UserId)).to.deep.eq([42]);
    expect(ids(out.models.Team)).to.deep.eq([5]);
  });

  it('exports empty arrays for a subject with no rows', async () => {
    const out = await privacy().export({ type: 'users', id: 999 });
    expect(Object.values(out.models).every((rows) => rows.length === 0)).to.eq(true);
    expect(out.models).to.include.keys('User', 'Order');
  });

  it('refuses an unknown subject type', async () => {
    await expect(privacy().export({ type: 'robots', id: 1 })).to.be.rejectedWith(PrivacyConfigError, /robots/);
  });

  it('tells the listeners, and logs a failing one instead of raising it', async () => {
    const out = await privacy().export({ type: 'users', id: 42 });
    const rows = Object.values(out.models).reduce((n, list) => n + list.length, 0);
    expect(told).to.deep.eq([{ type: 'exported', subject: 'users:42', rows }]);
  });

  it('returns the failures of required listeners only, after telling every listener', async () => {
    const outcome = await tellPrivacyListeners({ type: 'retained', model: 'Order', table: 'orders', keys: ['10'] }, { warn: () => undefined });
    expect(outcome.failures).to.deep.eq([{ listener: 'RequiredFailing', error: 'required down' }]);
    expect(told.map((e) => e.type)).to.deep.eq(['retained']);
  });

  it('leaves out an outward row another person references too', async () => {
    const sqlite = await driver();
    await sqlite.insert().into('users').values([{ Id: 9, Email: 'cid@example.com', Name: 'Cid', ManagerId: null, TeamId: null, AddressId: 1 }]);
    try {
      expect((await privacy().export({ type: 'users', id: 42 })).models.Address).to.deep.eq([]);
    } finally {
      await sqlite.del().from('users').where('Id', 9);
    }
  });

  it('reads past a filter that hides rows outside the capture read scope', async () => {
    expect((await Order.query().where('UserId', 42)).map((o) => o.Id)).to.deep.eq([10]);
    expect(ids((await privacy().export({ type: 'users', id: 42 })).models.Order)).to.include(HIDDEN_ORDER);
  });
});

describe('subject export of a model with a composite key', function () {
  this.timeout(30000);

  before(() => boot({ extra: Seat }));
  after(shutdown);

  it('refuses to read its rows by one part of the key', async () => {
    await expect(privacy().export({ type: 'users', id: 42 })).to.be.rejectedWith(PrivacyConfigError, /Seat has a composite primary key \(TeamId, UserId\)/);
  });
});

describe('subject export one key per statement', function () {
  this.timeout(30000);

  before(() => bootSeeded({ privacy: { erase: { chunk: 1 } } }));
  after(shutdown);

  it('returns the same rows of user 42', rowsOf42);
});

const UUID = '3f1d2c4b-5a6e-4f70-8a9b-0c1d2e3f4a5b';

describe('subject export of a subject with a uuid key', function () {
  this.timeout(30000);

  before(async () => {
    await boot({ extra: [Holder, Spot] });
    const sqlite = await driver();
    await sqlite.insert().into('spots').values([{ Id: 1, Street: 'Main 1' }]);
    await sqlite.insert().into('holders').values([{ Id: Buffer.from(UUID.split('-').join(''), 'hex'), SpotId: 1, Name: 'Ann' }]);
  });
  after(shutdown);

  it('exports the outward row and the key as the model writes it', async () => {
    const found = await privacy().export({ type: 'holders', id: UUID });
    expect(found.models.Holder).to.deep.eq([{ Id: UUID, SpotId: 1, Name: 'Ann', Handle: null }]);
    expect(ids(found.models.Spot)).to.deep.eq([1]);
  });
});

class ColumnsReadLate extends TestPersonalDataScope {
  public ready(): Promise<void> {
    return Promise.reject(new Error('columns not read'));
  }
}

describe('subject export with a scope that reads its columns late', function () {
  this.timeout(30000);

  before(() => boot({ scope: false, register: (c: IContainer) => c.register(ColumnsReadLate).as(PersonalDataScope) }));
  after(shutdown);

  it('awaits PersonalDataScope.ready() before it reads the plan', async () => {
    await expect(privacy().export({ type: 'users', id: 42 })).to.be.rejectedWith(/columns not read/);
  });
});
