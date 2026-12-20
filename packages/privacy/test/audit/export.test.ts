import { AsyncLocalStorage } from 'node:async_hooks';

import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import { AuditReader, AuditStore, audit } from '@spinajs/audit';
import type { AuditInput } from '@spinajs/audit';
import { MemoryAuditReader, MemoryAuditStore } from '@spinajs/audit/testing';
import { AuditTrailTableMigration } from '@spinajs/audit-orm';
import { DI } from '@spinajs/di';
import { Orm } from '@spinajs/orm';
import { runInTenant } from '@spinajs/tenancy';

import { SubjectPrincipalMatcher } from '../../src/audit/index.js';
import type { AuditExport } from '../../src/audit/index.js';
import { privacy } from '../../src/index.js';
import type { SubjectExport } from '../../src/index.js';
import { Member } from '../models/tenancy.js';
import { NewsletterTag } from '../models/erase.js';
import { Order, User } from '../models/shop.js';
import { auditOptions } from '../support/audit.js';
import { boot, shutdown } from '../support/db.js';
import { bootTenants } from '../support/tenants.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

const TABLE = 'audit_privacy_export';
const day = (n: number): Date => new Date(`2026-11-0${n}T10:00:00.000Z`);

const isAuditExport = (part: unknown): part is AuditExport => typeof part === 'object' && part !== null && 'trails' in part && 'unavailable' in part;

function auditOf(exported: SubjectExport): AuditExport {
  const part = exported.extra.audit;
  if (!isAuditExport(part)) throw new Error('the export has no audit part');
  return part;
}

const exportUser = async (id: number): Promise<AuditExport> => auditOf(await privacy().export({ type: 'users', id }));

const about = (dataSubject: string, n: number): AuditInput => ({ kind: 'custom', action: `step.${n}`, dataSubject, data: { n }, at: day(n) });

/** Runs `fn` as principal `user:<id>`, acting for `user:<onBehalfOf>` when given, from 10.0.0.5. */
function as<T>(id: string, onBehalfOf: string | undefined, fn: () => Promise<T>): Promise<T> {
  const principal = { type: 'user', id, ...(onBehalfOf === undefined ? {} : { onBehalfOf: { type: 'user', id: onBehalfOf } }) };
  return (DI.resolve(AsyncLocalStorage) as AsyncLocalStorage<Record<string, unknown>>).run({ Principal: principal, ClientIp: '10.0.0.5' }, fn);
}

class ExportTrailTable extends AuditTrailTableMigration {
  protected override table(): string {
    return TABLE;
  }
}

class FailingReader extends MemoryAuditReader {
  override list(): never {
    throw new Error('the disk is gone');
  }
}

class FailingAuditStore extends MemoryAuditStore {
  override reader(): Promise<AuditReader | undefined> {
    return Promise.resolve(new FailingReader());
  }
}

class Person42Matcher extends SubjectPrincipalMatcher {
  public isSubject(principal: string, dataSubject: string): boolean {
    return principal === 'user:42' && dataSubject === 'users:42';
  }
}

async function seed(): Promise<void> {
  await User.insert({ Id: 42, Email: 'ann@example.com', Name: 'Ann' });
  await User.insert({ Id: 7, Email: 'bob@example.com', Name: 'Bob' });
  await Order.insert({ Id: 10, UserId: 42, DeliveryAddress: 'street 10', Amount: 5 });
  await Order.insert({ Id: 12, UserId: 7, DeliveryAddress: 'street 12', Amount: 5 });
  await Order.update({ Amount: 6 }).where('Id', 10);
}

describe('privacy/audit: extra.audit of an export', function () {
  this.timeout(30000);

  afterEach(shutdown);

  it('lists the history events about users:42 only, oldest first', async () => {
    await boot({ ...auditOptions(), extra: NewsletterTag });
    await seed();
    const history = (await exportUser(42)).trails.history;
    const about42 = MemoryAuditStore.events('history').filter((e) => e.dataSubject === 'users:42');
    expect(history.map((e) => [e.action, e.subject?.type, e.subject?.id, e.dataSubject])).to.deep.eq([
      ['insert', 'users', '42', 'users:42'],
      ['insert', 'orders', '10', 'users:42'],
      ['update', 'orders', '10', 'users:42'],
    ]);
    expect(history.map((e) => e.seq)).to.deep.eq(about42.map((e) => e.seq));
  });

  it('exports the events of users:42 on every boot connection that holds the trail table, merged by time', async () => {
    await boot({ ...auditOptions({ trails: { orm: { store: 'TableAuditStore', connection: 'sqlite', table: TABLE, onFailure: 'reject' } } }), extra: NewsletterTag });
    const orm = await DI.resolve(Orm);
    for (const connection of ['sqlite', 'remote']) {
      const driver = orm.Connections.get(connection);
      if (!driver) throw new Error(`no connection ${connection}`);
      await new ExportTrailTable().up(driver);
    }
    // Step 3 is the first event on remote: neither the order of the connections nor seq alone sorts it right.
    await audit().record([about('users:42', 1), about('users:42', 2), about('users:42', 4), about('users:7', 5)], { trail: 'orm' });
    await audit().record([about('users:42', 3)], { trail: 'orm', connection: 'remote' });
    expect((await exportUser(42)).trails.orm.map((e) => e.action)).to.deep.eq(['step.1', 'step.2', 'step.3', 'step.4']);
  });

  it('leaves a kept trail out, and lists the trails it cannot read by data subject as unavailable', async () => {
    await boot({ ...auditOptions({ trails: { legal: { store: 'MemoryAuditStore' }, masked: { store: 'MemoryAuditStore', mask: ['dataSubject'] }, omitted: { store: 'MemoryAuditStore', omit: ['dataSubject'] }, log: { store: 'LogAuditStore' } }, keep: ['legal'] }), extra: NewsletterTag });
    await audit().record(about('users:42', 1), { trail: 'legal' });
    await audit().record(about('users:42', 1), { trail: 'masked' });
    const part = await exportUser(42);
    expect(Object.keys(part.trails).sort()).to.deep.eq(['default', 'history']);
    expect(part.unavailable.map((u) => u.trail)).to.deep.eq(['security', 'masked', 'omitted', 'log']);
    expect(part.unavailable[0].reason).to.match(/"security" hashes dataSubject without audit.hashKey.secret/);
    expect(part.unavailable[1].reason).to.match(/masks or omits dataSubject/);
    expect(part.unavailable[2].reason).to.match(/"omitted" masks or omits dataSubject/);
    expect(part.unavailable[3].reason).to.match(/LogAuditStore.*cannot be read/);
  });

  it('fails the export when a trail cannot be read for another reason', async () => {
    await boot({ ...auditOptions({ trails: { broken: { store: 'FailingAuditStore' } }, register: (c) => c.register(FailingAuditStore).as(AuditStore) }), extra: NewsletterTag });
    await expect(privacy().export({ type: 'users', id: 42 })).to.be.rejectedWith(/audit trail 'broken' cannot be read: the disk is gone/);
  });

  it('fails the export when a trail names a store that is not registered', async () => {
    await boot({ ...auditOptions({ trails: { ghost: { store: 'NoSuchAuditStore' } } }), extra: NewsletterTag });
    await expect(privacy().export({ type: 'users', id: 42 })).to.be.rejectedWith(/audit trail 'ghost' cannot be read: .*no AuditStore is registered/);
  });

  it("names every other party 'other' and drops the client address", async () => {
    await boot({ ...auditOptions(), extra: NewsletterTag });
    await as('7', undefined, () => audit().record(about('users:42', 1), { mode: 'confirmed' }));
    await as('7', '42', () => audit().record(about('users:42', 2), { mode: 'confirmed' }));
    expect(MemoryAuditStore.events('default').map((e) => [e.actor, e.onBehalfOf, e.origin])).to.deep.eq([
      ['user:7', undefined, '10.0.0.5'],
      ['user:7', 'user:42', '10.0.0.5'],
    ]);
    const exported = (await exportUser(42)).trails.default;
    expect(exported.map((e) => [e.actor, e.onBehalfOf])).to.deep.eq([
      ['other', undefined],
      ['other', 'other'],
    ]);
    expect(exported.map((e) => 'origin' in e)).to.deep.eq([false, false]);
  });

  it('keeps the principal a SubjectPrincipalMatcher recognises as the person', async () => {
    await boot({ ...auditOptions({ register: (c) => c.register(Person42Matcher).as(SubjectPrincipalMatcher) }), extra: NewsletterTag });
    await as('42', undefined, () => audit().record(about('users:42', 1), { mode: 'confirmed' }));
    await as('7', '42', () => audit().record(about('users:42', 2), { mode: 'confirmed' }));
    const exported = (await exportUser(42)).trails.default;
    expect(exported.map((e) => [e.actor, e.onBehalfOf])).to.deep.eq([
      ['user:42', undefined],
      ['other', 'user:42'],
    ]);
    expect(exported.map((e) => 'origin' in e)).to.deep.eq([false, false]);
  });

  it('asks the matcher with the export key on a trail that hashes dataSubject', async () => {
    const options = auditOptions({ register: (c) => c.register(Person42Matcher).as(SubjectPrincipalMatcher) });
    const trails = { default: { store: 'MemoryAuditStore' }, history: { store: 'MemoryAuditStore' }, hashed: { store: 'MemoryAuditStore', hash: ['dataSubject'] } };
    await boot({ ...options, config: { ...options.config, audit: { trails, data: { rules: [{ models: '*' }] }, hashKey: { secret: 'privacy-export-test-secret-of-32-characters' } } }, extra: NewsletterTag });
    await as('42', undefined, () => audit().record(about('users:42', 1), { trail: 'hashed', mode: 'confirmed' }));
    const [event] = (await exportUser(42)).trails.hashed;
    expect(event.dataSubject).to.not.eq('users:42');
    expect(event.actor).to.eq('user:42');
  });

  it('exports every page of a trail, past the first 1000 events', async () => {
    await boot({ ...auditOptions(), extra: NewsletterTag });
    const inputs = Array.from({ length: 2101 }, (_, i): AuditInput => ({ kind: 'custom', action: `bulk.${i}`, dataSubject: i % 3 === 2 ? 'users:7' : 'users:42', data: { i } }));
    for (let from = 0; from < inputs.length; from += 500) await audit().record(inputs.slice(from, from + 500), { mode: 'confirmed' });
    const about42 = MemoryAuditStore.events('default').filter((e) => e.dataSubject === 'users:42');
    expect(about42).to.have.length(1401);
    const exported = (await exportUser(42)).trails.default;
    expect(exported.map((e) => e.seq)).to.deep.eq(about42.map((e) => e.seq));
  });
});

describe('privacy/audit: extra.audit of an export in two tenants', function () {
  this.timeout(30000);

  afterEach(shutdown);

  it("holds inside acme only acme's events", async () => {
    await bootTenants(auditOptions());
    for (const tenant of ['acme', 'globex']) await runInTenant(tenant, async () => await Member.update({ Email: `new@${tenant}.example` }).where('Id', 42));
    const exported = await runInTenant('acme', () => privacy().export({ type: 'members', id: 42 }));
    expect(auditOf(exported).trails.history.map((e) => [e.action, e.tenant, e.dataSubject])).to.deep.eq([['update', 'acme', 'members:42']]);
  });
});
