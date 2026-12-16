import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import { AuditReader, AuditStore, audit } from '@spinajs/audit';
import type { AuditAppend, StoredAuditEvent, TrailConfig } from '@spinajs/audit';
import { MemoryAuditReader, MemoryAuditStore } from '@spinajs/audit/testing';
import { DI } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { Orm, QueryMiddleware, UpdateQueryBuilder } from '@spinajs/orm';
import type { QueryBuilder } from '@spinajs/orm';
import { runInTenant } from '@spinajs/tenancy';

import { ErasureFailed, PrivacyConfigError, privacy } from '../../src/index.js';
import type { ErasureReport } from '../../src/index.js';
import { Member } from '../models/tenancy.js';
import { NewsletterTag, RemoteCustomerNote, RemoteNote } from '../models/erase.js';
import { Customer, CustomerNote } from '../models/graph.js';
import { Newsletter, Order, OrderNote, User } from '../models/shop.js';
import { auditOptions, eventsOf } from '../support/audit.js';
import { boot, shutdown } from '../support/db.js';
import { bootTenants } from '../support/tenants.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

// Device and Phonebook (shop.ts) are personal models no relation reaches.
const eraseUser = (id: number): Promise<ErasureReport> => privacy().erase({ type: 'users', id }, { allowUnreachable: true });

const redactedOf = (events: readonly StoredAuditEvent[]): boolean[] => events.map((e) => e.redacted);

async function erasureFailure(id: number): Promise<ErasureFailed> {
  const err: unknown = await eraseUser(id).then(
    () => undefined,
    (e: unknown) => e,
  );
  if (!(err instanceof ErasureFailed)) throw new Error(`expected ErasureFailed, got ${String(err)}`);
  return err;
}

/** Users 42 and 7, an order, a note and a newsletter each; tag 1 points at 42's newsletter. Every write keeps history. */
async function seedShop(): Promise<void> {
  await User.insert({ Id: 42, Email: 'ann@example.com', Name: 'Ann' });
  await User.insert({ Id: 7, Email: 'bob@example.com', Name: 'Bob' });
  for (const [order, user] of [[10, 42], [12, 7]]) await Order.insert({ Id: order, UserId: user, DeliveryAddress: `street ${order}`, Amount: 5 });
  for (const [note, order] of [[100, 10], [101, 12]]) await OrderNote.insert({ Id: note, OrderId: order, Text: `note ${note}` });
  for (const [letter, user] of [[20, 42], [21, 7]]) await Newsletter.insert({ Id: letter, UserId: user, Email: `${user}@example.com`, SubscribedAt: '2026-01-01 00:00:00' });
  for (const [tag, letter] of [[1, 20], [2, 21]]) await NewsletterTag.insert({ Id: tag, NewsletterId: letter, Label: `tag ${tag}` });
}

/** Records on `trail` the update of a row whose subject the resolver turns into users:42. */
const recordOn = (trail: string, type = 'users', id = '42'): Promise<void> => audit().record({ kind: 'data', action: 'update', subject: { type, id }, data: { changed: ['Email'] } }, { trail, onFailure: 'reject' });

class BrokenReader extends MemoryAuditReader {
  override redactDataSubject(): Promise<number> {
    return Promise.reject(new Error('the disk is gone'));
  }
}

class BrokenAuditStore extends MemoryAuditStore {
  override reader(): Promise<AuditReader | undefined> {
    return Promise.resolve(new BrokenReader());
  }
}

/** Lists, but was written before the data-subject erasures: it keeps their refusing defaults. */
class ListOnlyReader extends AuditReader {
  list(): Promise<readonly StoredAuditEvent[]> {
    return Promise.resolve([]);
  }
  redact(): Promise<number> {
    return Promise.resolve(0);
  }
  prune(): Promise<number> {
    return Promise.resolve(0);
  }
}

class ListOnlyAuditStore extends AuditStore {
  append(_write: AuditAppend): Promise<void> {
    return Promise.resolve();
  }
  reader(): Promise<AuditReader | undefined> {
    return Promise.resolve(new ListOnlyReader());
  }
}

class SwitchReader extends MemoryAuditReader {
  static failing = false;

  override redactDataSubject(trail: TrailConfig, dataSubject: string): Promise<number> {
    return SwitchReader.failing ? Promise.reject(new Error('the trail is down')) : super.redactDataSubject(trail, dataSubject);
  }

  override redactSubjects(trail: TrailConfig, type: string, ids: readonly string[]): Promise<ReadonlyMap<string, number>> {
    return SwitchReader.failing ? Promise.reject(new Error('the trail is down')) : super.redactSubjects(trail, type, ids);
  }
}

class SwitchAuditStore extends MemoryAuditStore {
  override reader(): Promise<AuditReader | undefined> {
    return Promise.resolve(new SwitchReader());
  }
}

class CountingReader extends MemoryAuditReader {
  static calls: [string, string, number][] = [];

  override redactSubjects(trail: TrailConfig, type: string, ids: readonly string[]): Promise<ReadonlyMap<string, number>> {
    CountingReader.calls.push([trail.name, type, ids.length]);
    return super.redactSubjects(trail, type, ids);
  }
}

class CountingAuditStore extends MemoryAuditStore {
  override reader(): Promise<AuditReader | undefined> {
    return Promise.resolve(new CountingReader());
  }
}

describe('privacy/audit: erasure of audit payloads', function () {
  this.timeout(30000);

  let report: ErasureReport;

  before(async () => {
    await boot({ ...auditOptions({ trails: { legal: { store: 'MemoryAuditStore' } }, keep: ['legal'] }), extra: NewsletterTag });
    await seedShop();
    await recordOn('legal');
    report = await eraseUser(42);
  });
  after(shutdown);

  it("redacts every history event about users:42, the erasure's own included, and leaves user 7's", () => {
    for (const [type, id] of [['users', '42'], ['orders', '10'], ['newsletters', '20']]) {
      const events = eventsOf('history', type, id);
      expect(events.length, `${type}:${id}`).to.be.greaterThan(1);
      expect(redactedOf(events), `${type}:${id}`).to.not.include(false);
    }
    expect(eventsOf('history', 'newsletters', '20').map((e) => e.action)).to.include('delete');
    for (const [type, id] of [['users', '7'], ['orders', '12'], ['order_notes', '101'], ['newsletters', '21']]) expect(redactedOf(eventsOf('history', type, id)), `${type}:${id}`).to.deep.eq([false]);
  });

  it('redacts the unstamped events of a row two hops away through the keys the erasure wrote', () => {
    const notes = eventsOf('history', 'order_notes', '100');
    expect(notes.map((e) => [e.action, e.dataSubject, e.redacted])).to.deep.eq([
      ['insert', undefined, true],
      ['update', undefined, true],
    ]);
  });

  it('leaves the events of a nullified row, which is not the subject’s, and a kept trail', () => {
    expect(eventsOf('history', 'newsletter_tags', '1').map((e) => [e.action, e.redacted])).to.deep.eq([
      ['insert', false],
      ['update', false],
    ]);
    expect(redactedOf(eventsOf('legal', 'users', '42'))).to.deep.eq([false]);
  });

  it('reports the erased trails and the security trail as not erasable, and records one privacy.erasure', () => {
    expect(report.audit?.erased).to.deep.eq(['default', 'history']);
    expect(report.audit?.partial).to.deep.eq([]);
    expect(report.audit?.notErasable.map((n) => n.trail)).to.deep.eq(['security']);
    expect(report.audit?.notErasable[0].reason).to.match(/LogAuditStore.*cannot be read/);
    const records = MemoryAuditStore.events('default').filter((e) => e.action === 'privacy.erasure');
    expect(records.map((e) => [e.kind, e.subject, e.dataSubject])).to.deep.eq([['custom', { type: 'data_subject', id: 'users:42' }, undefined]]);
    expect(records[0].data).to.deep.include({ subjectErased: true, partial: [], notErasable: ['security'] });
  });

  it('keeps the first privacy.erasure record readable through a second erasure', async () => {
    await eraseUser(42);
    const records = MemoryAuditStore.events('default').filter((e) => e.action === 'privacy.erasure');
    expect(records.map((e) => e.redacted)).to.deep.eq([false, false]);
    expect(records[0].data).to.have.property('redacted');
  });

  it('records privacy.export when the subject is exported', async () => {
    const exported = await privacy().export({ type: 'users', id: 7 });
    const rows = Object.values(exported.models).reduce((n, list) => n + list.length, 0);
    const records = MemoryAuditStore.events('default').filter((e) => e.action === 'privacy.export');
    expect(records.map((e) => [e.kind, e.subject, e.data])).to.deep.eq([['custom', { type: 'data_subject', id: 'users:7' }, { rows }]]);
    expect(rows).to.be.greaterThan(0);
  });
});

describe('privacy/audit: trails that cannot be erased by data subject', function () {
  this.timeout(30000);

  afterEach(shutdown);

  async function bootWith(trails: Readonly<Record<string, object>>, register?: (container: IContainer) => void): Promise<void> {
    await boot({ ...auditOptions({ trails, register }), extra: NewsletterTag });
    await seedShop();
  }

  it('forgets a trail that masks dataSubject per row and reports it partial', async () => {
    await bootWith({ masked: { store: 'MemoryAuditStore', mask: ['dataSubject'] } });
    await recordOn('masked', 'orders', '10');
    await recordOn('masked', 'consents', '1');
    const report = await eraseUser(42);
    expect(report.audit?.partial.map((p) => p.trail)).to.deep.eq(['masked']);
    expect(report.audit?.erased).to.include('masked');
    expect(redactedOf(eventsOf('masked', 'orders', '10'))).to.deep.eq([true]);
    expect(redactedOf(eventsOf('masked', 'consents', '1'))).to.deep.eq([false]);
  });

  it('fails the erasure when a readable trail cannot be erased, naming the trail', async () => {
    await bootWith({ broken: { store: 'BrokenAuditStore' } }, (c) => c.register(BrokenAuditStore).as(AuditStore));
    const err = await erasureFailure(42);
    expect(err.audit.map((a) => a.error)).to.satisfy((errors: string[]) => errors.some((e) => /audit trail 'broken' could not be erased: the disk is gone/.test(e)));
  });

  it('fails the erasure when a trail lists but cannot redact by data subject; it is not reported as not erasable', async () => {
    await bootWith({ listonly: { store: 'ListOnlyAuditStore' } }, (c) => c.register(ListOnlyAuditStore).as(AuditStore));
    const err = await erasureFailure(42);
    expect(err.audit.map((a) => a.error).join()).to.match(/audit trail 'listonly' could not be erased: .*cannot redact by data subject/);
    expect(err.report.audit).to.eq(undefined);
  });

  it('fails the erasure when the probe fails for any reason but a missing reader', async () => {
    await bootWith({ ghost: { store: 'NoSuchAuditStore' } });
    const err = await erasureFailure(42);
    expect(err.audit.map((a) => a.error).join()).to.match(/audit trail 'ghost' cannot be read: .*NoSuchAuditStore/);
    // Every trail is probed before any is forgotten: history, listed before ghost, is left as it was.
    expect(redactedOf(eventsOf('history', 'users', '42'))).to.not.include(true);
    expect(redactedOf(eventsOf('history', 'orders', '10'))).to.not.include(true);
  });

  it('forgets after a failure: forgetAudit(err.report) redacts the history of the deleted and blanked rows', async () => {
    await bootWith({ history: { store: 'SwitchAuditStore' } }, (c) => c.register(SwitchAuditStore).as(AuditStore));
    SwitchReader.failing = true;
    try {
      const err = await erasureFailure(42);
      expect(eventsOf('history', 'newsletters', '20').map((e) => [e.action, e.redacted])).to.deep.include(['delete', false]);
      SwitchReader.failing = false;
      await privacy().forgetAudit(err.report);
    } finally {
      SwitchReader.failing = false;
    }
    expect(eventsOf('history', 'newsletters', '20').map((e) => [e.action, e.redacted])).to.deep.eq([
      ['insert', true],
      ['delete', true],
    ]);
    expect(redactedOf(eventsOf('history', 'order_notes', '100'))).to.deep.eq([true, true]);
  });

  it('forgets 1000 rows of one table with one call per trail and one erasure record per row that had events', async () => {
    await bootWith({ history: { store: 'CountingAuditStore' } }, (c) => c.register(CountingAuditStore).as(AuditStore));
    const driver = (await DI.resolve(Orm)).Connections.get('sqlite');
    if (!driver) throw new Error('no sqlite connection');
    const notes = Array.from({ length: 1000 }, (_, i) => ({ Id: 1000 + i, OrderId: 10, Text: `bulk ${i}` }));
    for (let at = 0; at < notes.length; at += 200) await driver.insert().into('order_notes').values(notes.slice(at, at + 200));
    CountingReader.calls = [];
    await eraseUser(42);
    expect(CountingReader.calls.filter(([, type]) => type === 'order_notes')).to.deep.eq([['history', 'order_notes', 1001]]);
    const erasures = MemoryAuditStore.events('history').filter((e) => e.action === 'erasure' && e.subject?.type === 'order_notes');
    expect(erasures).to.have.length(1001);
  });
});

describe('privacy/audit: two tenants', function () {
  this.timeout(30000);

  afterEach(shutdown);

  it("forgets inside acme only: globex's events about members:42 stay", async () => {
    await bootTenants(auditOptions());
    for (const tenant of ['acme', 'globex']) await runInTenant(tenant, async () => await Member.update({ Email: `new@${tenant}.example` }).where('Id', 42));
    await runInTenant('acme', () => privacy().erase({ type: 'members', id: 42 }, { allowUnreachable: true }));
    const events = (tenant: string) => eventsOf('history', 'members', '42').filter((e) => e.tenant === tenant);
    expect(events('acme').map((e) => [e.action, e.dataSubject, e.redacted])).to.deep.eq([
      ['update', 'members:42', true],
      ['update', 'members:42', true],
    ]);
    expect(events('globex').map((e) => [e.action, e.dataSubject, e.redacted])).to.deep.eq([['update', 'members:42', false]]);
  });
});

let failUsers = false;
let failNotes = false;

class FailsUserWrites extends QueryMiddleware {
  public beforeQueryExecution(query: QueryBuilder): void {
    if (failUsers && query instanceof UpdateQueryBuilder && query.Model?.name === 'User') throw new Error('users table locked');
    if (failNotes && query instanceof UpdateQueryBuilder && query.Model?.name === 'CustomerNote') throw new Error('notes locked');
  }
}

describe('privacy/audit: an erasure that failed before the subject', function () {
  this.timeout(30000);

  after(shutdown);

  it("forgets the events of the rows that committed and keeps users:42's, whose row remains", async () => {
    await boot({ ...auditOptions({ register: (c) => c.register(FailsUserWrites).as(QueryMiddleware) }), extra: RemoteNote });
    await User.insert({ Id: 42, Email: 'ann@example.com', Name: 'Ann' });
    await RemoteNote.insert({ Id: 1, UserId: 42, Text: 'remote' });
    await recordOn('history');
    failUsers = true;
    try {
      const err = await erasureFailure(42);
      expect(err.message).to.match(/users table locked/);
    } finally {
      failUsers = false;
    }
    const driver = (await DI.resolve(Orm)).Connections.get('sqlite');
    if (!driver) throw new Error('no sqlite connection');
    const [user] = await driver.select<Record<string, unknown>[]>().from('users').where('Id', 42);
    expect(user).to.include({ Email: 'ann@example.com' });
    expect(redactedOf(eventsOf('history', 'remote_notes', '1'))).to.not.include(false).and.not.be.empty;
    expect(eventsOf('history', 'users', '42').filter((e) => e.action === 'update' && !e.redacted)).to.have.length(1);
    expect(MemoryAuditStore.events('default').filter((e) => e.action === 'privacy.erasure').map((e) => e.data)).to.deep.eq([{ redacted: { default: 0, history: 2 }, subjectErased: false, partial: [], notErasable: ['security'] }]);
  });

  it("forgets the committed rows of a customer, whose model has no personal columns, and keeps customers:1's while its notes remain", async () => {
    await boot({ ...auditOptions({ register: (c) => c.register(FailsUserWrites).as(QueryMiddleware) }), extra: [Customer, CustomerNote, RemoteCustomerNote] });
    await Customer.insert({ Id: 1, AccountManagerId: null });
    await CustomerNote.insert({ Id: 1, CustomerId: 1, Text: 'call back' });
    await RemoteCustomerNote.insert({ Id: 1, CustomerId: 1, Text: 'remote' });
    failNotes = true;
    try {
      const err: unknown = await privacy()
        .erase({ type: 'customers', id: 1 }, { allowUnreachable: true })
        .then(
          () => undefined,
          (e: unknown) => e,
        );
      if (!(err instanceof ErasureFailed)) throw new Error(`expected ErasureFailed, got ${String(err)}`);
      expect(err.report.steps.map((s) => [s.model, s.committed])).to.deep.include.members([['RemoteCustomerNote', true], ['CustomerNote', false]]);
    } finally {
      failNotes = false;
    }
    expect(redactedOf(eventsOf('history', 'remote_customer_notes', '1'))).to.not.include(false).and.not.be.empty;
    expect(redactedOf(eventsOf('history', 'customer_notes', '1'))).to.deep.eq([false]);
  });
});

describe("privacy/audit: erase inside the caller's transaction on a connection the erasure does not write", function () {
  this.timeout(30000);

  before(async () => {
    await boot(auditOptions());
    await User.insert({ Id: 42, Email: 'ann@example.com', Name: 'Ann' });
  });
  after(shutdown);

  it('is refused: the recorder names every ORM connection, so a transaction on one the erasure does not write is refused too', async () => {
    const remote = (await DI.resolve(Orm)).Connections.get('remote');
    if (!remote) throw new Error('no remote connection');
    await expect(remote.transaction(() => eraseUser(42))).to.be.rejectedWith(PrivacyConfigError, /outside the transaction open on connection remote$/);
    expect(MemoryAuditStore.events('default').filter((e) => e.action === 'privacy.erasure')).to.deep.eq([]);
    expect(redactedOf(eventsOf('history', 'users', '42'))).to.deep.eq([false]);
  });
});
