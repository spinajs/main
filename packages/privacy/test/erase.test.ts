import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import { DI } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { Orm, QueryMiddleware, UpdateQueryBuilder, WriteObserver } from '@spinajs/orm';
import type { CaptureInterest, CapturedWrite, OrmDriver, QueryBuilder, WriteStatement } from '@spinajs/orm';
import { runAcrossTenants, runInTenant } from '@spinajs/tenancy';

import { ErasureFailed, PrivacyConfigError, PrivacyListener, privacy } from '../src/index.js';
import type { ErasureReport, PrivacyEvent } from '../src/index.js';
import { Alias, LabelNote, LetterPart, MailPart, NewsletterLink, NewsletterTag, RemoteLabel, RemoteLetter, RemoteNote, RemoteTag, Stamp, TagNote } from './models/erase.js';
import { Address, Customer, CustomerNote, GRAPH_MODELS, Team, TeamMember } from './models/graph.js';
import { Holder, Spot } from './models/keys.js';
import { Seat } from './models/refused.js';
import { CONFIG, boot, shutdown } from './support/db.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

type Row = Record<string, unknown>;

const SEED: Record<string, Row[]> = {
  addresses: [{ Id: 1, Street: 'Main 1', DoorCode: '1234', Internal: 'x' }, { Id: 3, Street: 'Shared 3', DoorCode: '5678', Internal: 'y' }],
  users: [
    { Id: 42, Email: 'ann@example.com', Name: 'Ann', ManagerId: null, TeamId: 5, AddressId: 1 },
    { Id: 7, Email: 'bob@example.com', Name: 'Bob', ManagerId: 42, TeamId: 5, AddressId: 3 },
    { Id: 9, Email: 'cid@example.com', Name: 'Cid', ManagerId: null, TeamId: 5, AddressId: null },
    { Id: 43, Email: 'dan@example.com', Name: 'Dan', ManagerId: null, TeamId: null, AddressId: 3 },
    { Id: 44, Email: 'eve@example.com', Name: 'Eve', ManagerId: null, TeamId: null, AddressId: null },
    { Id: 45, Email: 'fay@example.com', Name: 'Fay', ManagerId: null, TeamId: null, AddressId: null },
  ],
  teams: [{ Id: 5, OwnerId: 42 }],
  team_members: [{ Id: 1, TeamId: 5, UserId: 42, Nickname: 'ann' }, { Id: 2, TeamId: 5, UserId: 9, Nickname: 'cid' }],
  orders: [{ Id: 10, UserId: 42, DeliveryAddress: 'Main 1', Amount: 5 }, { Id: 12, UserId: 7, DeliveryAddress: 'Side 2', Amount: 7 }, { Id: 7, UserId: 43, DeliveryAddress: 'Shared 3', Amount: 1 }],
  order_notes: [{ Id: 100, OrderId: 10, ReplyToId: null, Text: 'ring twice' }, { Id: 101, OrderId: 12, ReplyToId: null, Text: 'leave at door' }],
  newsletters: [{ Id: 20, UserId: 42, Email: 'ann@example.com', SubscribedAt: '2026-01-01 00:00:00' }, { Id: 21, UserId: 7, Email: 'bob@example.com', SubscribedAt: '2026-01-01 00:00:00' }],
  newsletter_tags: [{ Id: 1, NewsletterId: 20, Label: 'vip' }, { Id: 2, NewsletterId: 21, Label: 'new' }],
  messages: [{ Id: 30, SenderId: 42, RecipientId: 7, Body: 'hi Bob' }, { Id: 31, SenderId: 7, RecipientId: 9, Body: 'hi Cid' }],
};

async function sqlite(name = 'sqlite'): Promise<OrmDriver> {
  const driver = (await DI.resolve(Orm)).Connections.get(name);
  if (!driver) throw new Error(`no ${name} connection`);
  return driver;
}

async function seed(tables: Record<string, Row[]>): Promise<void> {
  const driver = await sqlite();
  for (const [table, rows] of Object.entries(tables)) if (rows.length > 0) await driver.insert().into(table).values(rows);
}

async function row(table: string, id: number): Promise<Row | undefined> {
  return (await (await sqlite()).select<Row[]>().from(table).where('Id', id))[0];
}

// Device and Phonebook (shop.ts) are personal models no relation reaches.
const eraseUser = (id: number): Promise<ErasureReport> => privacy().erase({ type: 'users', id }, { allowUnreachable: true });

const step = (report: ErasureReport, model: string, action?: string) => report.steps.find((s) => s.model === model && (action === undefined || s.action === action));

describe('erase', function () {
  this.timeout(30000);

  let first: ErasureReport;

  before(async () => {
    await boot({ extra: [...GRAPH_MODELS.keys(), NewsletterTag, Alias] });
    await seed(SEED);
    await seed({ aliases: [
      { Id: 1, UserId: 42, Handle: 'ann' },
      { Id: 2, UserId: 42, Handle: 'annie' },
    ] });
    first = await eraseUser(42);
  });
  after(shutdown);

  it('blanks the personal columns of user 42, deletes the newsletters after nullifying their tags, and reports keys', async () => {
    expect(await row('orders', 10)).to.include({ DeliveryAddress: null, Amount: 5 });
    expect(await row('order_notes', 100)).to.include({ Text: null });
    expect(await row('users', 42)).to.include({ Email: 'erased:users:42', Name: null });
    expect(await row('addresses', 1)).to.include({ Street: null, DoorCode: null, Internal: 'x' });
    expect(await row('newsletters', 20)).to.eq(undefined);
    expect(await row('newsletter_tags', 1)).to.include({ NewsletterId: null, Label: 'vip' });
    expect([(await row('aliases', 1))?.Handle, (await row('aliases', 2))?.Handle]).to.deep.eq(['erased:aliases:1', 'erased:aliases:2']);
    expect(await row('messages', 30)).to.include({ Body: null });
    expect(await row('users', 7)).to.include({ Email: 'bob@example.com' });
    expect(first.steps.map((s) => [s.model, s.action, s.rows, s.keys, s.committed])).to.deep.include.members([
      ['NewsletterTag', 'nullify', 1, ['1'], true],
      ['Newsletter', 'delete', 1, ['20'], true],
      ['Order', 'blank', 1, ['10'], true],
      ['User', 'blank', 1, ['42'], true],
      ['Address', 'outward', 1, ['1'], true],
    ]);
    expect(first.steps[0].action).to.eq('nullify');
    expect(first.scope).to.deep.eq({ acrossTenants: false });
  });

  it('erases two users in a row under a unique email', async () => {
    await eraseUser(44);
    await eraseUser(45);
    expect([(await row('users', 44))?.Email, (await row('users', 45))?.Email]).to.deep.eq(['erased:users:44', 'erased:users:45']);
  });

  it('does not reach other people: the managed user and a member of the owned team', async () => {
    expect(await row('users', 7)).to.include({ Email: 'bob@example.com', Name: 'Bob' });
    expect(await row('users', 9)).to.include({ Email: 'cid@example.com' });
    expect(await row('team_members', 2)).to.include({ Nickname: 'cid' });
    expect(await row('team_members', 1)).to.include({ Nickname: null });
    expect(await row('messages', 31)).to.include({ Body: 'hi Cid' });
  });

  it('leaves an outward row another person references and reports it shared', async () => {
    const report = await eraseUser(43);
    expect(step(report, 'Address', 'shared')).to.deep.include({ keys: ['3'], rows: 1 });
    expect(step(report, 'Address', 'outward')).to.eq(undefined);
    expect(await row('addresses', 3)).to.include({ Street: 'Shared 3' });
  });

  it('runs again: blanking is idempotent, the deleted rows are gone', async () => {
    const again = await eraseUser(42);
    expect(step(again, 'User')).to.deep.include({ action: 'blank', rows: 1 });
    expect(step(again, 'Newsletter')).to.deep.include({ action: 'delete', rows: 0 });
  });
});

const seen: string[] = [];

class History extends WriteObserver {
  public readonly keepsHistory = true;

  public interest(): CaptureInterest {
    return { columns: '*', transactional: false, unrecorded: [] };
  }

  public observe(write: CapturedWrite): Promise<void> {
    seen.push(`${write.kind} ${write.model.name}`);
    return Promise.resolve();
  }
}

class DeleteHistory extends WriteObserver {
  public readonly keepsHistory = true;

  public interest(statement: WriteStatement): CaptureInterest | undefined {
    return statement.kind === 'delete' ? { columns: '*', transactional: false, unrecorded: [] } : undefined;
  }

  public observe(): Promise<void> {
    return Promise.resolve();
  }
}

class AddressHistory extends WriteObserver {
  public readonly keepsHistory = true;

  public interest(statement: WriteStatement): CaptureInterest | undefined {
    return statement.kind === 'update' && 'DeliveryAddress' in statement.query.Value ? { columns: '*', transactional: false, unrecorded: [] } : undefined;
  }

  public observe(): Promise<void> {
    return Promise.resolve();
  }
}

class RequiredOnly extends PrivacyListener {
  public readonly required = true;

  public on(): Promise<void> {
    return Promise.resolve();
  }
}

class AuditEraser extends RequiredOnly {
  public readonly erasesAudit = true;
}

/** Erases the audit, but its failure would not fail the erasure. */
class AuditEraserOnly extends PrivacyListener {
  public readonly erasesAudit = true;

  public on(): Promise<void> {
    return Promise.resolve();
  }
}

async function bootHistory(listener?: new () => PrivacyListener): Promise<void> {
  await boot({
    register: (c: IContainer) => {
      c.register(History).as(WriteObserver);
      if (listener) c.register(listener).as(PrivacyListener);
    },
  });
  await seed({ users: [{ Id: 42, Email: 'ann@example.com', Name: 'Ann' }], orders: [{ Id: 10, UserId: 42, DeliveryAddress: 'Main 1', Amount: 5 }] });
}

describe('erase with a history trail', function () {
  this.timeout(30000);

  afterEach(shutdown);

  it('refuses unless a required listener erases the audit, and writes nothing', async () => {
    for (const listener of [undefined, RequiredOnly, AuditEraserOnly]) {
      await bootHistory(listener);
      await expect(eraseUser(42)).to.be.rejectedWith(PrivacyConfigError, /history trail \(.*User.*\); import @spinajs\/privacy\/audit/);
      expect(await row('users', 42)).to.include({ Email: 'ann@example.com' });
    }
  });

  it('runs with a required listener that erases the audit; the observer sees one update per blanked table', async () => {
    await bootHistory(AuditEraser);
    seen.length = 0;
    await eraseUser(42);
    expect(seen.sort()).to.deep.eq(['update Order', 'update User']);
  });

  it('asks the observers with the statement kind erasure writes: a history of deletes refuses only the deleted model', async () => {
    await boot({ register: (c: IContainer) => c.register(DeleteHistory).as(WriteObserver) });
    await expect(eraseUser(42)).to.be.rejectedWith(PrivacyConfigError, /history trail \(Newsletter\);/);
  });

  it('asks the observers with the columns erasure blanks: a history of address changes refuses only Order', async () => {
    await boot({ register: (c: IContainer) => c.register(AddressHistory).as(WriteObserver) });
    await expect(eraseUser(42)).to.be.rejectedWith(PrivacyConfigError, /history trail \(Order\);/);
  });
});

let down = true;
const told: PrivacyEvent[] = [];

class RequiredRecorder extends PrivacyListener {
  public readonly required = true;

  public on(event: PrivacyEvent): Promise<void> {
    told.push(event);
    return down ? Promise.reject(new Error('audit store down')) : Promise.resolve();
  }
}

describe('erase with a failing required listener', function () {
  this.timeout(30000);

  before(async () => {
    await boot({ register: (c: IContainer) => c.register(RequiredRecorder).as(PrivacyListener) });
    await seed({
      users: [{ Id: 42, Email: 'ann@example.com', Name: 'Ann' }, { Id: 43, Email: 'dan@example.com', Name: 'Dan' }],
      orders: [{ Id: 10, UserId: 42, DeliveryAddress: 'Main 1', Amount: 5 }],
    });
  });
  after(shutdown);

  it('rejects with the whole report, and forgetAudit tells the listener again', async () => {
    down = true;
    const err: unknown = await eraseUser(42).then(
      () => undefined,
      (e: unknown) => e,
    );
    if (!(err instanceof ErasureFailed)) throw new Error('expected ErasureFailed');
    expect(err.audit.map((a) => a.listener)).to.deep.eq(['RequiredRecorder']);
    expect(err.report.steps.every((s) => s.committed)).to.eq(true);
    expect(step(err.report, 'Order')?.keys).to.deep.eq(['10']);
    down = false;
    told.length = 0;
    const partial = { ...err.report, steps: err.report.steps.map((s, at) => (at === 0 ? { ...s, committed: false } : s)) };
    const replayed = await privacy().forgetAudit(partial);
    expect(told.map((e) => (e.type === 'erased' ? e.report.steps.length : -1))).to.deep.eq([err.report.steps.length - 1]);
    expect(replayed.subject).to.eq('users:42');
  });

  it('replays a report only in the tenant scope it was made in', async () => {
    down = true;
    const err: unknown = await runInTenant('acme', () => eraseUser(43)).then(
      () => undefined,
      (e: unknown) => e,
    );
    if (!(err instanceof ErasureFailed)) throw new Error('expected ErasureFailed');
    expect(err.report.scope).to.deep.eq({ tenant: 'acme', acrossTenants: false });
    down = false;
    await expect(privacy().forgetAudit(err.report)).to.be.rejectedWith(PrivacyConfigError, /made inside tenant acme and is replayed outside any tenant scope/);
    await expect(runAcrossTenants('test', () => privacy().forgetAudit(err.report))).to.be.rejectedWith(PrivacyConfigError, /replayed across tenants/);
    await runInTenant('acme', () => privacy().forgetAudit(err.report));
    // As a report read back from an older JSON file.
    const unscoped = { ...err.report };
    Reflect.deleteProperty(unscoped, 'scope');
    await expect(privacy().forgetAudit(unscoped)).to.be.rejectedWith(PrivacyConfigError, /has no scope/);
    await expect(privacy().forgetAudit({ ...err.report, scope: { acrossTenants: true } })).to.be.rejectedWith(PrivacyConfigError, /made across tenants and is replayed outside any tenant scope/);
  });

  it('refuses to replay a report in which the subject was not erased, and tells no one', async () => {
    down = false;
    told.length = 0;
    const driver = await sqlite();
    await driver.schema().raw("CREATE TRIGGER users_locked BEFORE UPDATE ON users BEGIN SELECT RAISE(ABORT, 'users locked'); END");
    try {
      const err: unknown = await eraseUser(42).then(
        () => undefined,
        (e: unknown) => e,
      );
      if (!(err instanceof ErasureFailed)) throw new Error('expected ErasureFailed');
      expect(err.report.steps.some((s) => s.committed)).to.eq(false);
      await expect(privacy().forgetAudit(err.report)).to.be.rejectedWith(PrivacyConfigError, /the subject's rows still exist; rerun the erasure/);
      expect(told).to.deep.eq([]);
    } finally {
      await driver.schema().raw('DROP TRIGGER users_locked');
    }
  });

  it('refuses to replay a dry-run report, also one edited to read committed, and tells no one', async () => {
    down = false;
    told.length = 0;
    const report = await privacy().erase({ type: 'users', id: 42 }, { allowUnreachable: true, dryRun: true });
    for (const replayed of [report, { ...report, steps: report.steps.map((s) => ({ ...s, committed: true })) }]) {
      await expect(privacy().forgetAudit(replayed)).to.be.rejectedWith(PrivacyConfigError, /is a dry run; rerun the erasure/);
    }
    expect(told).to.deep.eq([]);
  });

  it("refuses a report whose subject step holds another person's key, or no keys, and tells no one", async () => {
    down = true;
    const err: unknown = await eraseUser(42).then(
      () => undefined,
      (e: unknown) => e,
    );
    if (!(err instanceof ErasureFailed)) throw new Error('expected ErasureFailed');
    down = false;
    told.length = 0;
    // users:10: order 10 is a committed step whose keys hold '10', but it is not the subject's step.
    for (const [subject, message] of [
      ['users:43', /report of users:43 did not write the row 43/],
      ['users:10', /report of users:10 did not write the row 10/],
    ] as const) {
      await expect(privacy().forgetAudit({ ...err.report, subject })).to.be.rejectedWith(PrivacyConfigError, message);
    }
    const own = err.report.steps.find((s) => s.model === 'User');
    if (!own) throw new Error('no User step');
    const split = { ...err.report, subject: 'users:43', steps: [...err.report.steps, { ...own, keys: ['43'], committed: false }] };
    await expect(privacy().forgetAudit(split)).to.be.rejectedWith(PrivacyConfigError, /did not write the row 43/);
    const keyless = { ...err.report, steps: err.report.steps.map((s) => (s.model === 'User' ? { ...s, keys: undefined } : s)) };
    await expect(privacy().forgetAudit(keyless)).to.be.rejectedWith(PrivacyConfigError, /did not write the row 42/);
    expect(told).to.deep.eq([]);
    await privacy().forgetAudit(err.report);
    expect(told.map((e) => e.type)).to.deep.eq(['erased']);
  });

  it('refuses a report without a subject step, and one of an unknown subject type, and tells no one', async () => {
    down = false;
    told.length = 0;
    await expect(privacy().forgetAudit({ subject: 'users:42', dryRun: false, scope: { acrossTenants: false }, steps: [] })).to.be.rejectedWith(PrivacyConfigError, /rerun the erasure/);
    await expect(privacy().forgetAudit({ subject: 'ghosts:1', dryRun: false, scope: { acrossTenants: false }, steps: [] })).to.be.rejectedWith(PrivacyConfigError, /no @DataSubject model has the type ghosts/);
    expect(told).to.deep.eq([]);
  });
});

describe('replay for a subject whose model keeps its row', function () {
  this.timeout(30000);

  before(async () => {
    await boot({ extra: [Customer, CustomerNote], register: (c: IContainer) => c.register(RequiredRecorder).as(PrivacyListener) });
    await seed({ customers: [{ Id: 1, AccountManagerId: null }], customer_notes: [{ Id: 1, CustomerId: 1, Text: 'call back' }] });
  });
  after(shutdown);

  const eraseCustomer = async (): Promise<ErasureFailed> => {
    const err: unknown = await privacy()
      .erase({ type: 'customers', id: 1 }, { allowUnreachable: true })
      .then(
        () => undefined,
        (e: unknown) => e,
      );
    if (!(err instanceof ErasureFailed)) throw new Error('expected ErasureFailed');
    return err;
  };

  it('replays a report whose steps committed, and refuses one in which nothing committed', async () => {
    down = true;
    const audited = await eraseCustomer();
    expect(audited.report.steps.map((s) => [s.model, s.committed])).to.deep.eq([['CustomerNote', true]]);
    down = false;
    told.length = 0;
    await privacy().forgetAudit(audited.report);
    expect(told.map((e) => e.type)).to.deep.eq(['erased']);
    const partial = { ...audited.report, steps: [...audited.report.steps, { ...audited.report.steps[0], model: 'RemoteNote', table: 'remote_notes', committed: false }] };
    await expect(privacy().forgetAudit(partial)).to.be.rejectedWith(PrivacyConfigError, /rerun the erasure/);
    // Nothing written: every step committed holds for no steps at all.
    for (const steps of [[], [{ ...audited.report.steps[0], action: 'shared' as const, committed: false }]]) {
      await expect(privacy().forgetAudit({ ...audited.report, steps })).to.be.rejectedWith(PrivacyConfigError, /rerun the erasure/);
    }

    const driver = await sqlite();
    await driver.schema().raw("CREATE TRIGGER notes_locked BEFORE UPDATE ON customer_notes BEGIN SELECT RAISE(ABORT, 'notes locked'); END");
    try {
      const failed = await eraseCustomer();
      told.length = 0;
      await expect(privacy().forgetAudit(failed.report)).to.be.rejectedWith(PrivacyConfigError, /rerun the erasure/);
      expect(told).to.deep.eq([]);
    } finally {
      await driver.schema().raw('DROP TRIGGER notes_locked');
    }
  });
});

let failUsers = false;
let failRemote = false;

class FailsUserWrites extends QueryMiddleware {
  public beforeQueryExecution(query: QueryBuilder): void {
    if (failUsers && query instanceof UpdateQueryBuilder && query.Model?.name === 'User') throw new Error('users table locked');
    if (failRemote && query instanceof UpdateQueryBuilder && query.Model?.name === 'RemoteNote') throw new Error('remote down');
  }
}

class Recording extends PrivacyListener {
  public on(event: PrivacyEvent): Promise<void> {
    told.push(event);
    return Promise.resolve();
  }
}

describe('erase across two connections', function () {
  this.timeout(30000);

  before(async () => {
    await boot({
      // TeamMember is written before RemoteNote in plan order: the subject's connection still runs last.
      extra: [RemoteNote, TeamMember, Team, Address],
      register: (c: IContainer) => {
        c.register(FailsUserWrites).as(QueryMiddleware);
        c.register(Recording).as(PrivacyListener);
      },
    });
    // Address 1 is shared with user 7: reported, never told as erased.
    await seed({ addresses: [{ Id: 1, Street: 'Main 1' }] });
    await seed({
      users: [{ Id: 42, Email: 'ann@example.com', Name: 'Ann', AddressId: 1 }, { Id: 7, Email: 'bob@example.com', Name: 'Bob', AddressId: 1 }],
      orders: [{ Id: 10, UserId: 42, DeliveryAddress: 'Main 1', Amount: 5 }],
      team_members: [{ Id: 1, TeamId: 5, UserId: 42, Nickname: 'ann' }],
    });
    await (await sqlite('remote')).insert().into('remote_notes').values([{ Id: 1, UserId: 42, Text: 'remote' }]);
  });
  after(shutdown);

  it('reports the committed connection and tells it before raising', async () => {
    failUsers = true;
    told.length = 0;
    const err: unknown = await eraseUser(42).then(
      () => undefined,
      (e: unknown) => e,
    );
    failUsers = false;
    if (!(err instanceof ErasureFailed)) throw new Error('expected ErasureFailed');
    expect(err.message).to.match(/failed on connection sqlite \(users table locked\)/);
    expect(err.report.steps.map((s) => [s.model, s.committed])).to.deep.include.members([['RemoteNote', true], ['TeamMember', false], ['Order', false], ['User', false], ['Address', false]]);
    const event = told.find((e) => e.type === 'erased');
    expect(event?.type === 'erased' ? event.report.steps.map((s) => s.model) : []).to.deep.eq(['RemoteNote']);
    expect(await row('orders', 10)).to.include({ DeliveryAddress: 'Main 1' });
    told.length = 0;
    await expect(privacy().forgetAudit(err.report)).to.be.rejectedWith(PrivacyConfigError, /the subject's rows still exist/);
    expect(told).to.deep.eq([]);
  });

  it('tells nothing when nothing committed', async () => {
    failRemote = true;
    told.length = 0;
    await expect(eraseUser(42)).to.be.rejectedWith(ErasureFailed, /remote down/);
    failRemote = false;
    expect(told).to.deep.eq([]);
  });
});

describe("erase inside the caller's transaction", function () {
  this.timeout(30000);

  before(async () => {
    await boot({ extra: [RemoteNote] });
    await seed({ users: [{ Id: 42, Email: 'ann@example.com', Name: 'Ann' }], orders: [{ Id: 10, UserId: 42, DeliveryAddress: 'Main 1', Amount: 5 }] });
    await (await sqlite('remote')).insert().into('remote_notes').values([{ Id: 1, UserId: 42, Text: 'remote' }]);
  });
  after(shutdown);

  const remoteNote = async (): Promise<Row | undefined> => (await (await sqlite('remote')).select<Row[]>().from('remote_notes').where('Id', 1))[0];

  it('refuses before any write, naming the connection', async () => {
    await expect((await sqlite()).transaction(() => eraseUser(42))).to.be.rejectedWith(PrivacyConfigError, /^privacy: erase\(\) commits on each connection and tells its listeners after the commits; call it outside the transaction open on connection sqlite$/);
    expect(await row('users', 42)).to.include({ Email: 'ann@example.com', Name: 'Ann' });
    expect(await row('orders', 10)).to.include({ DeliveryAddress: 'Main 1' });
    expect(await remoteNote()).to.include({ Text: 'remote' });
  });

  it('allows a dry run, which reports the counts', async () => {
    const report = await (await sqlite()).transaction(() => privacy().erase({ type: 'users', id: 42 }, { allowUnreachable: true, dryRun: true }));
    expect(report.dryRun).to.eq(true);
    expect(step(report, 'User')).to.deep.include({ rows: 1, committed: false });
    expect(step(report, 'RemoteNote')).to.deep.include({ rows: 1, committed: false });
  });

  it('refuses a transaction open on another connection the erasure writes', async () => {
    await expect((await sqlite('remote')).transaction(() => eraseUser(42))).to.be.rejectedWith(PrivacyConfigError, /outside the transaction open on connection remote$/);
    expect(await remoteNote()).to.include({ Text: 'remote' });
    expect(await row('users', 42)).to.include({ Email: 'ann@example.com' });
  });
});

class WritesOnRemote extends PrivacyListener {
  public override writesOn(): Iterable<OrmDriver> {
    return [...(DI.get(Orm)?.Connections.values() ?? [])].filter((d) => d.Options.Name === 'remote');
  }

  public on(event: PrivacyEvent): Promise<void> {
    told.push(event);
    return Promise.resolve();
  }
}

describe("erase inside the caller's transaction on a connection only a listener writes", function () {
  this.timeout(30000);

  before(async () => {
    await boot({ register: (c: IContainer) => c.register(WritesOnRemote).as(PrivacyListener) });
    await seed({ users: [{ Id: 42, Email: 'ann@example.com', Name: 'Ann' }] });
  });
  after(shutdown);

  it('refuses before any write and tells no one; a dry run and a run outside it pass', async () => {
    told.length = 0;
    const remote = await sqlite('remote');
    await expect(remote.transaction(() => eraseUser(42))).to.be.rejectedWith(PrivacyConfigError, /outside the transaction open on connection remote$/);
    expect(await row('users', 42)).to.include({ Email: 'ann@example.com' });
    expect(told).to.deep.eq([]);
    expect((await remote.transaction(() => privacy().erase({ type: 'users', id: 42 }, { allowUnreachable: true, dryRun: true }))).dryRun).to.eq(true);
    expect(step(await eraseUser(42), 'User')).to.deep.include({ rows: 1, committed: true });
    expect(told.map((e) => e.type)).to.deep.eq(['erased']);
  });
});

describe('erase across two connections through deleted rows', function () {
  this.timeout(30000);

  before(async () => {
    await boot({ extra: [RemoteLetter, LetterPart], register: (c: IContainer) => c.register(FailsUserWrites).as(QueryMiddleware) });
    await seed({ users: [{ Id: 42, Email: 'ann@example.com', Name: 'Ann' }], letter_parts: [{ Id: 1, LetterId: 1, Text: 'secret' }] });
    await (await sqlite('remote')).insert().into('remote_letters').values([{ Id: 1, UserId: 42, Subject: 'hello' }]);
  });
  after(shutdown);

  it('commits the rows reached through a deleted row before the delete, so a rerun finds them', async () => {
    failUsers = true;
    await expect(eraseUser(42)).to.be.rejectedWith(ErasureFailed, /users table locked/);
    failUsers = false;
    await eraseUser(42);
    expect(await row('letter_parts', 1)).to.eq(undefined);
  });
});

describe('erase across two connections that each delete rows the other reaches through', function () {
  this.timeout(30000);

  before(async () => {
    await boot({ extra: [RemoteLetter, LetterPart, RemoteTag] });
    await seed({ users: [{ Id: 42, Email: 'ann@example.com', Name: 'Ann' }], newsletters: [{ Id: 20, UserId: 42, Email: 'a', SubscribedAt: '2026-01-01 00:00:00' }], letter_parts: [{ Id: 1, LetterId: 1, Text: 'secret' }] });
    await (await sqlite('remote')).insert().into('remote_tags').values([{ Id: 1, NewsletterId: 20, Text: 'tag' }]);
    await (await sqlite('remote')).insert().into('remote_letters').values([{ Id: 1, UserId: 42, Subject: 'hello' }]);
  });
  after(shutdown);

  it('refuses a dry run as it refuses the real run', async () => {
    for (const dryRun of [false, true]) await expect(privacy().erase({ type: 'users', id: 42 }, { allowUnreachable: true, dryRun })).to.be.rejectedWith(PrivacyConfigError, /no order of their commits/);
  });
});

describe('erase across two connections whose cycle runs through rows a subject may not have', function () {
  this.timeout(30000);

  // The plan cycles: tag notes (sqlite) are reached through tags (remote), which are reached through deleted newsletters (sqlite).
  before(async () => {
    await boot({ extra: [RemoteTag, TagNote] });
    await seed({
      users: [{ Id: 42, Email: 'ann@example.com', Name: 'Ann' }, { Id: 7, Email: 'bob@example.com', Name: 'Bob' }, { Id: 43, Email: 'dan@example.com', Name: 'Dan' }],
      newsletters: [{ Id: 20, UserId: 42, Email: 'ann@example.com', SubscribedAt: '2026-01-01 00:00:00' }, { Id: 22, UserId: 43, Email: 'dan@example.com', SubscribedAt: '2026-01-01 00:00:00' }],
      tag_notes: [{ Id: 1, TagId: 1, Text: 'note' }],
    });
    await (await sqlite('remote')).insert().into('remote_tags').values([{ Id: 1, NewsletterId: 20, Text: 'tag' }, { Id: 2, NewsletterId: 22, Text: 'tag' }]);
  });
  after(shutdown);

  const remoteTag = async (id: number): Promise<Row | undefined> => (await (await sqlite('remote')).select<Row[]>().from('remote_tags').where('Id', id))[0];
  const dryRun = (id: number): Promise<ErasureReport> => privacy().erase({ type: 'users', id }, { allowUnreachable: true, dryRun: true });

  it('refuses a user with rows on both sides of the cycle, in a dry run too, and writes nothing', async () => {
    await expect(eraseUser(42)).to.be.rejectedWith(PrivacyConfigError, /no order of their commits/);
    await expect(dryRun(42)).to.be.rejectedWith(PrivacyConfigError, /no order of their commits/);
    expect(await row('users', 42)).to.include({ Email: 'ann@example.com' });
    expect(await row('newsletters', 20)).to.include({ UserId: 42 });
    expect(await row('tag_notes', 1)).to.include({ Text: 'note' });
    expect(await remoteTag(1)).to.include({ NewsletterId: 20, Text: 'tag' });
  });

  it('erases a user with no newsletter: no row of theirs lies in the cycle', async () => {
    expect(step(await dryRun(7), 'User')?.rows).to.eq(1);
    const report = await eraseUser(7);
    expect(step(report, 'User')?.committed).to.eq(true);
    expect(await row('users', 7)).to.not.include({ Email: 'bob@example.com' });
  });

  it('erases a user whose newsletter has a tag but no tag note: only the tags order the connections', async () => {
    expect(step(await dryRun(43), 'RemoteTag', 'nullify')?.rows).to.eq(1);
    await eraseUser(43);
    expect(await row('newsletters', 22)).to.eq(undefined);
    expect(await remoteTag(2)).to.include({ NewsletterId: null, Text: null });
    expect(await remoteTag(1)).to.include({ NewsletterId: 20, Text: 'tag' });
  });
});

describe('erase across two connections whose cycle is cut by a model that is not personal', function () {
  this.timeout(30000);

  before(async () => {
    await boot({ extra: [RemoteLabel, LabelNote] });
    await seed({
      users: [{ Id: 42, Email: 'ann@example.com', Name: 'Ann' }],
      newsletters: [{ Id: 20, UserId: 42, Email: 'ann@example.com', SubscribedAt: '2026-01-01 00:00:00' }],
      label_notes: [{ Id: 1, LabelId: 1, Text: 'note' }],
    });
    await (await sqlite('remote')).insert().into('remote_labels').values([{ Id: 1, NewsletterId: 20 }]);
  });
  after(shutdown);

  it('refuses: the label is keyed by its nullify write alone', async () => {
    await expect(eraseUser(42)).to.be.rejectedWith(PrivacyConfigError, /no order of their commits/);
    expect(await row('label_notes', 1)).to.include({ Text: 'note' });
  });
});

describe('erase across three connections through deleted rows', function () {
  this.timeout(30000);

  before(async () => {
    const db = { ...CONFIG.db, Connections: [...CONFIG.db.Connections, { Driver: 'orm-driver-sqlite', Name: 'third', Filename: ':memory:' }] };
    await boot({ config: { db }, extra: [RemoteLetter, Stamp, MailPart], register: (c: IContainer) => c.register(FailsUserWrites).as(QueryMiddleware) });
    await seed({ users: [{ Id: 42, Email: 'ann@example.com', Name: 'Ann' }], stamps: [{ Id: 1, Code: 'secret-stamp' }] });
    await (await sqlite('remote')).insert().into('remote_letters').values([{ Id: 1, UserId: 42, Subject: 'hello' }]);
    await (await sqlite('third')).insert().into('mail_parts').values([{ Id: 1, MailId: 1, StampId: 1, Text: 'secret' }]);
  });
  after(shutdown);

  it('commits an outward row reached through a deleted row and a nullified key before both, so a rerun finds it', async () => {
    failUsers = true;
    await expect(eraseUser(42)).to.be.rejectedWith(ErasureFailed, /users table locked/);
    failUsers = false;
    await eraseUser(42);
    expect(await row('stamps', 1)).to.include({ Code: null });
  });
});

describe('erase refusals', function () {
  this.timeout(30000);

  afterEach(shutdown);

  it('refuses a blocked plan', async () => {
    await boot({ extra: [NewsletterTag, NewsletterLink] });
    const err: unknown = await eraseUser(42).catch((e: unknown) => e);
    expect(err).to.be.instanceOf(PrivacyConfigError);
    expect((err as Error).message).to.match(/blocked by NewsletterLink\.NewsletterId \(references-deleted-rows\)/).and.not.match(/were not read/);
  });

  it('does not blame a late column read for the unknown nullability of a model that is not placed', async () => {
    await boot({ tables: false, extra: [NewsletterTag, NewsletterLink] });
    const err: unknown = await eraseUser(42).catch((e: unknown) => e);
    expect(err).to.be.instanceOf(PrivacyConfigError);
    expect((err as Error).message).to.match(/\(unknown-nullability\)/).and.not.match(/were not read/);
  });

  it('refuses an unreachable personal model unless allowed; another subject type does not refuse', async () => {
    await boot({ extra: [...GRAPH_MODELS.keys()] });
    await seed({ users: [{ Id: 42, Email: 'ann@example.com', Name: 'Ann' }] });
    await expect(privacy().erase({ type: 'users', id: 42 })).to.be.rejectedWith(PrivacyConfigError, /no data subject's plan reaches the personal models Device, Phonebook/);
    expect(privacy().plan('users').otherSubjects).to.include('CustomerNote');
    expect(step(await eraseUser(42), 'User')).to.deep.include({ rows: 1 });
  });

  it('refuses a model without a single-column primary key', async () => {
    await boot({ extra: Seat });
    await expect(eraseUser(42)).to.be.rejectedWith(PrivacyConfigError, /Seat has no single-column primary key; erasure writes rows by one key column/);
  });

  it('refuses a column found NOT NULL after the registry was built, erased to null', async () => {
    await boot({ tables: false });
    const orm = await DI.resolve(Orm);
    await (await sqlite()).schema().createTable('orders', (t) => {
      t.int('Id').primaryKey().autoIncrement();
      t.int('UserId').notNull();
      t.text('DeliveryAddress').notNull();
    });
    await orm.reloadTableInfo();
    await expect(eraseUser(42)).to.be.rejectedWith(PrivacyConfigError, /Order.DeliveryAddress: the column is NOT NULL, so erasure needs an erasedValue/);
  });
});

const UUID = '3f1d2c4b-5a6e-4f70-8a9b-0c1d2e3f4a5b';

describe('erase of a subject with a uuid key', function () {
  this.timeout(30000);

  before(async () => {
    await boot({ extra: [Holder, Spot] });
    await seed({ spots: [{ Id: 1, Street: 'Main 1' }] });
    await seed({ holders: [{ Id: Buffer.from(UUID.split('-').join(''), 'hex'), SpotId: 1, Name: 'Ann', Handle: 'ann' }] });
  });
  after(shutdown);

  it('blanks its outward row and reports its key as the model text', async () => {
    const report = await privacy().erase({ type: 'holders', id: UUID }, { allowUnreachable: true });
    expect(report.steps.find((s) => s.model === 'Holder')?.keys).to.deep.eq([UUID]);
    expect(report.steps.find((s) => s.model === 'Spot')?.keys).to.deep.eq(['1']);
    expect((await row('spots', 1))?.Street).to.eq(null);
    const [holder] = await (await sqlite()).select<Row[]>().from('holders');
    expect(holder).to.include({ Name: null, Handle: `erased:holders:${UUID}` });
  });
});
