import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import { AsyncLocalStorage } from 'node:async_hooks';
import { AuditConfigError, AuditWriteFailed, audit, trailConfig } from '@spinajs/audit';
import type { AuditPage } from '@spinajs/audit';
import type { AuditEvent, AuditInput, AuditQuery, TrailConfig } from '@spinajs/audit';
import { DI } from '@spinajs/di';
import { PostgresCatalogReader } from '@spinajs/orm-postgres';
import { SqliteCatalogReader } from '@spinajs/orm-sqlite';
import sinon from 'sinon';
import { QueryMiddleware, SelectQueryBuilder, UpdateQueryBuilder } from '@spinajs/orm';
import type { OrmDriver, QueryBuilder } from '@spinajs/orm';
import { TableAuditReader, auditEventColumns, insertRows, rowsOf, storedColumns } from '../src/index.js';
import { DIALECTS, TestDb } from './support/db.js';
import { confinedToAcme, inTenant } from './support/scope.js';
import { trailTableOn } from '../src/trail-tables.js';
import type { Dialect } from './support/db.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

// Each trail owns its table, also when the trails sit on different connections.
const tableOf = (dialect: string): string => `audit_t_${dialect}`;
const SOURCED = 'audit_sourced';
const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';
const patient = { type: 'patient', id: '17' };
const trailOf = (dialect: string): string => `t_${dialect}`;
const TRAILS = Object.fromEntries(DIALECTS.map((d) => [trailOf(d), { connection: d, table: tableOf(d), onFailure: 'reject', retry: { attempts: 1, delay: 1 } }]));
const day = (n: number): Date => new Date(`2026-11-0${n}T10:00:00.000Z`);
const order = (id: string, dataSubject: string): AuditInput => ({ kind: 'data', action: 'update', subject: { type: 'orders', id }, dataSubject, data: { n: 1 }, at: day(1) });

// The shape of a reader over an archive: one table on one connection, the events of several sources told apart by a column.
class SourcedReader extends TableAuditReader {
  constructor(private readonly connection: OrmDriver) {
    super();
  }

  protected override driver(): OrmDriver {
    return this.connection;
  }

  protected override table(): string {
    return SOURCED;
  }

  protected override hasSourceColumn(): boolean {
    return true;
  }
}

// The reader of docs/audit 10: the trail's table under another name, filled by a sink of its own.
class LegacyReader extends TableAuditReader {
  protected override table(trail: TrailConfig): string {
    return `legacy_${trail.table}`;
  }
}

describe('TableAuditReader', function () {
  this.timeout(60000);
  let db: TestDb;

  const as = (id: string, traceId: string | undefined, fn: () => Promise<void>): Promise<void> => (DI.resolve(AsyncLocalStorage) as AsyncLocalStorage<Record<string, unknown>>).run({ Principal: { type: 'user', id }, traceId }, fn);

  before(async () => {
    db = await TestDb.open({ trails: TRAILS });
  });

  after(async () => {
    await db?.close();
  });

  it('a subclass over a table with a source column reads, redacts and prunes one source', async () => {
    const driver = db.driver('sqlite');
    await driver.schema().dropTable(SOURCED).ifExists();
    await driver.schema().createTable(SOURCED, (table) => {
      table.bigint('seq').primaryKey().autoIncrement();
      table.string('source', 64).notNull();
      auditEventColumns(table);
    });
    const event = (id: string, at: Date): AuditEvent => ({ id, at, kind: 'data', action: 'update', subject: patient, outcome: 'ok', actor: 'user:u1', data: { n: 1 } });
    await insertRows(driver, SOURCED, [
      { source: 'orders', ...storedColumns(event('e1', day(1))) },
      { source: 'billing', ...storedColumns(event('e2', day(2))) },
    ]);

    const reader = new SourcedReader(driver);
    const trail = trailConfig(trailOf('sqlite'));
    const page = { order: 'asc', limit: 10 } as const;
    expect((await reader.list(trail, { ...page, source: 'orders' })).map((e) => e.id)).to.deep.eq(['e1']);
    expect(await reader.list(trail, page)).to.deep.eq([]);
    expect(await reader.redact(trail, patient, 'billing')).to.eq(1);
    expect(await reader.redact(trail, patient, 'billing')).to.eq(0);
    expect((await reader.list(trail, { ...page, source: 'billing' })).map((e) => [e.id, e.redacted, e.data])).to.deep.eq([['e2', true, {}]]);
    expect(await reader.prune(trail, day(9), 'orders')).to.eq(1);
    expect(await reader.prune(trail, day(9))).to.eq(1);
    await driver.schema().dropTable(SOURCED).ifExists();
  });

  it("records the erasure on the source it redacted, also when the trail's own connection has no table", async function () {
    if (!db.has('pglite')) this.skip();
    const stored: AuditEvent = { id: 'e9', at: day(1), kind: 'data', action: 'update', subject: patient, outcome: 'ok', actor: 'user:u1', data: { n: 1 } };
    await db.migrate('pglite', tableOf('sqlite'));
    await insertRows(db.driver('pglite'), tableOf('sqlite'), [storedColumns(stored)]);

    // The trail's connection is sqlite, where audit_t does not exist at this point, and the trail rejects a failed write.
    expect(await audit().trail(trailOf('sqlite')).forget(patient, 'pglite')).to.eq(1);
    expect((await db.rows('pglite', tableOf('sqlite'))).map((r) => [r.action, r.data])).to.deep.eq([
      ['update', ''],
      ['erasure', '{"redacted":1}'],
    ]);
    await db.drop('pglite', tableOf('sqlite'));
  });

  it('marks each statement that reads or erases trail events with the column of its scope, a read of every scope as unconfined, and no write', async function () {
    if (!db.has('pglite')) this.skip();
    const trail = trailOf('sqlite');
    const table = tableOf('sqlite');
    const seen: string[] = [];
    const markOf = (query: QueryBuilder): string => `${query.Context.scopedBy ?? '-'}/${query.Context.unconfined ?? '-'}`;
    class MarkRecorder extends QueryMiddleware {
      afterQueryCreation(): void {}
      beforeQueryExecution(query: QueryBuilder): void {
        if (query.Table === table) seen.push(`${query.constructor.name} ${markOf(query)}`);
      }
      afterQueryExecution(): void {}
    }
    await db.migrate('sqlite', table);
    await db.migrate('pglite', table);
    DI.register(MarkRecorder).as(QueryMiddleware);
    DI.uncache(Array.ofType(QueryMiddleware));
    try {
      await audit().record({ kind: 'data', action: 'update', subject: patient, data: { n: 1 }, at: day(1) }, { trail });
      await audit().trail(trail).since(0);
      await audit().trail(trail).since(0, { allScopes: true });
      await audit().trail(trail).forget({ type: 'patient', id: '99' });
      const scoped = (builder: string): string => `${builder} tenant/-`;
      // record, since, since of every scope, then forget: redact here, record the erasure, redact on pglite, look for the subject there
      expect(seen).to.deep.eq(['InsertQueryBuilder -/-', scoped('SelectQueryBuilder'), `SelectQueryBuilder -/audit trail "${trail}"`, scoped('UpdateQueryBuilder'), 'InsertQueryBuilder -/-', scoped('UpdateQueryBuilder'), scoped('SelectQueryBuilder')]);
    } finally {
      DI.unregister(MarkRecorder);
      DI.uncache(MarkRecorder);
      DI.uncache(Array.ofType(QueryMiddleware));
      await db.drop('sqlite', table);
      await db.drop('pglite', table);
    }
  });

  it('reads and erases only the events of one scope under a package that confines scoped statements', async () => {
    const trail = trailOf('sqlite');
    const table = tableOf('sqlite');
    await db.migrate('sqlite', table);
    try {
      await inTenant('acme', () => audit().record({ kind: 'data', action: 'update', subject: patient, data: { n: 1 }, at: day(1) }, { trail }));
      await inTenant('globex', () => audit().record({ kind: 'data', action: 'update', subject: patient, data: { n: 2 }, at: day(2) }, { trail }));
      await confinedToAcme(async () => {
        expect((await audit().trail(trail).of(patient)).map((e) => [e.tenant, e.data])).to.deep.eq([['acme', { n: 1 }]]);
        expect(await audit().trail(trail).forget(patient)).to.eq(1);
      });
      const rows = (await db.rows('sqlite', table)).map((r) => [r.tenant, r.action, r.data === '' ? 'blank' : 'kept']);
      expect(rows).to.deep.eq([['acme', 'update', 'blank'], ['globex', 'update', 'kept'], [null, 'erasure', 'kept']]);
    } finally {
      await db.drop('sqlite', table);
    }
  });

  for (const other of DIALECTS.filter((d) => d !== 'sqlite')) {
    it(`forgets a subject on every connection that holds the trail table, sqlite and ${other}, recording the erasure on each`, async function () {
      if (!db.has(other)) this.skip();
      const trail = trailOf('sqlite');
      const table = tableOf('sqlite');
      const update = (n: number): AuditInput => ({ kind: 'data', action: 'update', subject: patient, data: { n }, at: day(n) });
      await db.migrate('sqlite', table);
      await db.migrate(other, table);
      try {
        await audit().record(update(1), { trail });
        await audit().record([update(2), update(3)], { trail, connection: db.connectionName(other) });

        expect(await audit().trail(trail).forget(patient)).to.eq(3);
        const actions = async (dialect: Dialect): Promise<unknown[][]> => (await db.rows(dialect, table)).map((r) => [r.action, r.data]);
        expect(await actions('sqlite')).to.deep.eq([
          ['update', ''],
          ['erasure', '{"redacted":1}'],
        ]);
        expect(await actions(other)).to.deep.eq([
          ['update', ''],
          ['update', ''],
          ['erasure', '{"redacted":2}'],
        ]);

        // Nothing of this subject on the other connection: its erasure is recorded on the trail's connection only.
        expect(await audit().trail(trail).forget({ type: 'patient', id: '99' })).to.eq(0);
        expect(await db.rows('sqlite', table)).to.have.length(3);
        expect(await db.rows(other, table)).to.have.length(3);
      } finally {
        await db.drop('sqlite', table);
        await db.drop(other, table);
      }
    });
  }

  for (const other of DIALECTS.filter((d) => d !== 'sqlite')) {
    it(`forgets a data subject on every connection that holds the trail table, sqlite and ${other}, recording the erasure on each`, async function () {
      if (!db.has(other)) this.skip();
      const trail = trailOf('sqlite');
      const table = tableOf('sqlite');
      await db.migrate('sqlite', table);
      await db.migrate(other, table);
      try {
        await audit().record(order('1', 'users:42'), { trail });
        await audit().record([order('2', 'users:42'), order('3', 'users:7')], { trail, connection: db.connectionName(other) });

        expect(await audit().trail(trail).forgetDataSubject('users:42')).to.eq(2);
        const actions = async (dialect: Dialect): Promise<unknown[][]> => (await db.rows(dialect, table)).map((r) => [r.action, r.data_subject, r.data]);
        expect(await actions('sqlite')).to.deep.eq([
          ['update', 'users:42', ''],
          ['erasure', 'users:42', '{"redacted":1}'],
        ]);
        expect(await actions(other)).to.deep.eq([
          ['update', 'users:42', ''],
          ['update', 'users:7', '{"n":1}'],
          ['erasure', 'users:42', '{"redacted":1}'],
        ]);

        // Nothing of this person on the other connection: the erasure is recorded on the trail's connection only.
        expect(await audit().trail(trail).forgetDataSubject('users:9')).to.eq(0);
        expect(await db.rows('sqlite', table)).to.have.length(3);
        expect(await db.rows(other, table)).to.have.length(3);
      } finally {
        await db.drop('sqlite', table);
        await db.drop(other, table);
      }
    });

    it(`reads a data subject on every connection with aboutEach, sqlite and ${other}`, async function () {
      if (!db.has(other)) this.skip();
      const trail = trailOf('sqlite');
      const table = tableOf('sqlite');
      await db.migrate('sqlite', table);
      await db.migrate(other, table);
      try {
        await audit().record(order('1', 'users:42'), { trail });
        await audit().record([order('2', 'users:42'), order('3', 'users:7')], { trail, connection: db.connectionName(other) });
        const pages: AuditPage[] = [];
        for await (const page of audit().trail(trail).aboutEach('users:42')) pages.push(page);
        expect(pages.map((p) => [p.connection, p.events.map((e) => e.subject?.id)])).to.deep.eq([
          [undefined, ['1']],
          [db.connectionName(other), ['2']],
        ]);
      } finally {
        await db.drop('sqlite', table);
        await db.drop(other, table);
      }
    });

    it(`reads a window on every connection with sinceEach, page by page, sqlite and ${other}`, async function () {
      if (!db.has(other)) this.skip();
      const trail = trailOf('sqlite');
      const table = tableOf('sqlite');
      const update = (n: number): AuditInput => ({ kind: 'data', action: 'update', subject: patient, data: { n }, at: day(n) });
      await db.migrate('sqlite', table);
      await db.migrate(other, table);
      try {
        await audit().record([update(1), update(2), { kind: 'read', action: 'patient.read', subject: patient, at: day(2) }], { trail });
        await audit().record([update(3), update(4), update(5), update(9)], { trail, connection: db.connectionName(other) });
        const pages: AuditPage[] = [];
        for await (const page of audit().trail(trail).sinceEach(0, { kinds: ['data'], to: day(5), limit: 2, allScopes: true })) pages.push(page);
        expect(pages.map((p) => [p.connection, p.events.map((e) => e.data)])).to.deep.eq([
          [undefined, [{ n: 1 }, { n: 2 }]],
          [db.connectionName(other), [{ n: 3 }, { n: 4 }]],
          [db.connectionName(other), [{ n: 5 }]],
        ]);
      } finally {
        await db.drop('sqlite', table);
        await db.drop(other, table);
      }
    });
  }

  it('sinceEach confines every connection to the scope, every scope with allScopes, and resumes one connection by source', async function () {
    if (!db.has('pglite')) this.skip();
    const trail = trailOf('sqlite');
    const table = tableOf('sqlite');
    const pg = db.connectionName('pglite');
    const ev = (n: number): AuditInput => ({ kind: 'data', action: 'update', subject: patient, data: { n }, at: day(n) });
    await db.migrate('sqlite', table);
    await db.migrate('pglite', table);
    try {
      await inTenant('acme', () => audit().record(ev(1), { trail }));
      await inTenant('globex', () => audit().record(ev(2), { trail }));
      await inTenant('acme', () => audit().record([ev(3), ev(4)], { trail, connection: pg }));
      await inTenant('globex', () => audit().record(ev(5), { trail, connection: pg }));
      const read = async (seq: number, q: AuditQuery): Promise<unknown[]> => {
        const out: unknown[] = [];
        for await (const page of audit().trail(trail).sinceEach(seq, q)) out.push([page.connection, page.events.map((e) => [e.tenant, e.data])]);
        return out;
      };
      await confinedToAcme(async () => {
        expect(await read(0, {})).to.deep.eq([
          [undefined, [['acme', { n: 1 }]]],
          [pg, [['acme', { n: 3 }], ['acme', { n: 4 }]]],
        ]);
        expect(await read(0, { allScopes: true })).to.deep.eq([
          [undefined, [['acme', { n: 1 }], ['globex', { n: 2 }]]],
          [pg, [['acme', { n: 3 }], ['acme', { n: 4 }], ['globex', { n: 5 }]]],
        ]);
      });
      expect(await read(1, { source: pg })).to.deep.eq([[pg, [['acme', { n: 4 }], ['globex', { n: 5 }]]]]);
    } finally {
      await db.drop('sqlite', table);
      await db.drop('pglite', table);
    }
  });

  it('sinceEach refuses a trail whose table no connection holds, and still fails when only another connection holds it', async function () {
    if (!db.has('pglite')) this.skip();
    const trail = trailOf('sqlite');
    const table = tableOf('sqlite');
    const read = async (): Promise<unknown> => (await audit().trail(trail).sinceEach(0).next()).value;
    await expect(read()).to.be.rejectedWith(AuditConfigError, `audit: trail "${trail}" has no table ${table} on any connection, or no right to read it; is it migrated?`);

    await db.migrate('pglite', table);
    try {
      await expect(read()).to.be.rejectedWith('no such table').and.eventually.not.be.instanceOf(AuditConfigError);
    } finally {
      await db.drop('pglite', table);
    }
  });

  it('sinceEach does not take a connection it cannot look at for a missing table', async () => {
    const refused = sinon.stub(SqliteCatalogReader.prototype, 'tableInfo').rejects(new Error('catalog refused'));
    try {
      await expect(audit().trail(trailOf('sqlite')).sinceEach(0).next()).to.be.rejectedWith(AuditWriteFailed, 'on connection "sqlite", so nothing was read: catalog refused');
    } finally {
      refused.restore();
    }
  });

  it('names a connection it cannot look at, and erases nothing', async function () {
    if (!db.has('pglite')) this.skip();
    const trail = trailOf('sqlite');
    const table = tableOf('sqlite');
    await db.migrate('sqlite', table);
    const pglite = db.driver('pglite');
    let refused: sinon.SinonStub | undefined;
    try {
      await audit().record({ kind: 'data', action: 'update', subject: patient, data: { n: 1 }, at: day(1) }, { trail });
      refused = sinon.stub(PostgresCatalogReader.prototype, 'tableInfo').rejects(new Error('catalog refused'));
      await expect(audit().trail(trail).forget(patient)).to.be.rejectedWith(`audit: forget on trail "${trail}" could not look for table ${table} on connection "${pglite.Options.Name}", so nothing was erased: catalog refused`);
      expect((await db.rows('sqlite', table)).map((r) => r.data)).to.deep.eq(['{"n":1}']);
    } finally {
      refused?.restore();
      await db.drop('sqlite', table);
    }
  });

  it('reads a missing table as none, also from a driver that answers null for it (MSSQL)', async () => {
    expect(await trailTableOn({ tableInfo: () => Promise.resolve(null) }, 'audit_missing')).to.eq('none');
    expect(await trailTableOn(db.driver('sqlite').schema(), 'audit_missing')).to.eq('none');
  });

  it('reads only the events of one data subject', async () => {
    const trail = trailOf('sqlite');
    const table = tableOf('sqlite');
    await db.migrate('sqlite', table);
    try {
      await audit().record([order('1', 'users:42'), order('2', 'users:7'), order('3', 'users:42')], { trail });
      expect((await audit().trail(trail).about('users:42')).map((e) => [e.subject?.id, e.dataSubject])).to.deep.eq([
        ['1', 'users:42'],
        ['3', 'users:42'],
      ]);
    } finally {
      await db.drop('sqlite', table);
    }
  });

  it('forgets a data subject again without blanking its own erasure record', async () => {
    const trail = trailOf('sqlite');
    const table = tableOf('sqlite');
    await db.migrate('sqlite', table);
    try {
      await audit().record(order('1', 'users:42'), { trail });
      expect(await audit().trail(trail).forgetDataSubject('users:42')).to.eq(1);
      expect(await audit().trail(trail).forgetDataSubject('users:42')).to.eq(0);
      expect((await db.rows('sqlite', table)).map((r) => [r.action, r.data])).to.deep.eq([
        ['update', ''],
        ['erasure', '{"redacted":1}'],
        ['erasure', '{"redacted":0}'],
      ]);
    } finally {
      await db.drop('sqlite', table);
    }
  });

  it('redacts many subjects in chunks of 500 keys, blanking at most 500 rows per statement', async () => {
    const trail = trailOf('sqlite');
    const table = tableOf('sqlite');
    const counted = { select: 0, update: 0 };
    // Bindings of each UPDATE: the blank value, the keys, the blank value again.
    const keysPerUpdate: number[] = [];
    class StatementCounter extends QueryMiddleware {
      afterQueryCreation(): void {}
      beforeQueryExecution(query: QueryBuilder): void {
        if (query.Table !== table) return;
        if (query instanceof SelectQueryBuilder) counted.select += 1;
        if (query instanceof UpdateQueryBuilder) {
          counted.update += 1;
          keysPerUpdate.push(...[query.toDB()].flat().map((c) => (c.bindings ?? []).length - 2));
        }
      }
      afterQueryExecution(): void {}
    }
    await db.migrate('sqlite', table);
    const ids = Array.from({ length: 1200 }, (_unused, i) => `o${i}`);
    const events = ids.slice(0, 600).flatMap((id) => Array.from({ length: 5 }, (_unused, n): AuditEvent => ({ id: `${id}-${n}`, at: day(1), kind: 'data', action: 'update', subject: { type: 'orders', id }, outcome: 'ok', actor: 'user:u1', data: { n } })));
    await insertRows(db.driver('sqlite'), table, events.map(storedColumns));
    DI.register(StatementCounter).as(QueryMiddleware);
    DI.uncache(Array.ofType(QueryMiddleware));
    try {
      const redacted = await new TableAuditReader().redactSubjects(trailConfig(trail), 'orders', ids);
      expect([...redacted.keys()].sort()).to.deep.eq(ids.slice(0, 600).sort());
      expect([...redacted.values()].every((count) => count === 5)).to.eq(true);
      expect(counted).to.deep.eq({ select: 3, update: 6 });
      expect(keysPerUpdate).to.deep.eq([500, 500, 500, 500, 500, 500]);
    } finally {
      DI.unregister(StatementCounter);
      DI.uncache(StatementCounter);
      DI.uncache(Array.ofType(QueryMiddleware));
      await db.drop('sqlite', table);
    }
  });

  it('blanks the rows it selected by seq, the primary key, never by the unindexed id', async () => {
    const trail = trailOf('sqlite');
    const table = tableOf('sqlite');
    const updates: string[] = [];
    class UpdateRecorder extends QueryMiddleware {
      afterQueryCreation(): void {}
      beforeQueryExecution(query: QueryBuilder): void {
        if (query.Table === table && query instanceof UpdateQueryBuilder) updates.push(...[query.toDB()].flat().flatMap((c) => (c.expression === null ? [] : [c.expression])));
      }
      afterQueryExecution(): void {}
    }
    await db.migrate('sqlite', table);
    await audit().record([order('1', 'users:42'), order('2', 'users:7'), order('1', 'users:7')], { trail });
    DI.register(UpdateRecorder).as(QueryMiddleware);
    DI.uncache(Array.ofType(QueryMiddleware));
    try {
      expect(await audit().trail(trail).forgetSubjects('orders', ['1'])).to.eq(2);
      expect(updates).to.deep.eq([`UPDATE \`${table}\` SET \`data\` = ? WHERE \`seq\` IN (?,?) AND \`data\` <> ?`]);
      expect((await db.rows('sqlite', table)).map((r) => [r.action, r.subject_id, r.data === '' ? 'blank' : 'kept'])).to.deep.eq([
        ['update', '1', 'blank'],
        ['update', '2', 'kept'],
        ['update', '1', 'blank'],
        ['erasure', '1', 'kept'],
      ]);
    } finally {
      DI.unregister(UpdateRecorder);
      DI.uncache(UpdateRecorder);
      DI.uncache(Array.ofType(QueryMiddleware));
      await db.drop('sqlite', table);
    }
  });

  it('confines a data-subject erasure to the caller tenant', async () => {
    const trail = trailOf('sqlite');
    const table = tableOf('sqlite');
    await db.migrate('sqlite', table);
    try {
      await inTenant('acme', () => audit().record(order('1', 'users:42'), { trail }));
      await inTenant('globex', () => audit().record(order('2', 'users:42'), { trail }));
      await confinedToAcme(async () => {
        expect((await audit().trail(trail).about('users:42')).map((e) => e.tenant)).to.deep.eq(['acme']);
        expect(await audit().trail(trail).forgetDataSubject('users:42')).to.eq(1);
        expect(await audit().trail(trail).forgetSubjects('orders', ['2'])).to.eq(0);
      });
      const rows = (await db.rows('sqlite', table)).map((r) => [r.tenant, r.action, r.data === '' ? 'blank' : 'kept']);
      expect(rows).to.deep.eq([['acme', 'update', 'blank'], ['globex', 'update', 'kept'], [null, 'erasure', 'kept']]);
    } finally {
      await db.drop('sqlite', table);
    }
  });

  it('leaves a table of the trail name without the trail columns alone', async function () {
    if (!db.has('pglite')) this.skip();
    const trail = trailOf('sqlite');
    const table = tableOf('sqlite');
    await db.migrate('sqlite', table);
    await db.driver('pglite').schema().dropTable(table).ifExists();
    await db
      .driver('pglite')
      .schema()
      .createTable(table, (t) => {
        t.string('subject_type', 64);
        t.string('subject_id', 64);
        t.longtext('data');
      });
    try {
      await db.driver('pglite').insert().into(table).values({ subject_type: patient.type, subject_id: patient.id, data: 'kept' });
      await audit().record({ kind: 'data', action: 'update', subject: patient, data: { n: 1 }, at: day(1) }, { trail });

      expect(await audit().trail(trail).forget(patient)).to.eq(1);
      expect((await db.rows('sqlite', table)).map((r) => r.data)).to.deep.eq(['', '{"redacted":1}']);
      expect(rowsOf(await db.driver('pglite').select().from(table)).map((r) => r.data)).to.deep.eq(['kept']);
    } finally {
      await db.drop('sqlite', table);
      await db.driver('pglite').schema().dropTable(table).ifExists();
    }
  });

  it('erases through a subclass over another table on its own connection only', async function () {
    if (!db.has('pglite')) this.skip();
    const trail = trailConfig(trailOf('sqlite'));
    const legacy = `legacy_${tableOf('sqlite')}`;
    const stored: AuditEvent = { id: 'e1', at: day(1), kind: 'data', action: 'update', subject: patient, outcome: 'ok', actor: 'user:u1', data: { n: 1 } };
    for (const dialect of ['sqlite', 'pglite'] as const) {
      await db.migrate(dialect, legacy);
      await insertRows(db.driver(dialect), legacy, [storedColumns(stored)]);
    }
    try {
      const reader = new LegacyReader();
      const redactions: unknown[] = [];
      for await (const redaction of reader.redactEach(trail, patient)) redactions.push(redaction);
      expect(redactions).to.deep.eq([{ connection: undefined, redacted: 1 }]);
      expect((await db.rows('pglite', legacy)).map((r) => r.data)).to.deep.eq(['{"n":1}']);
    } finally {
      await db.drop('sqlite', legacy);
      await db.drop('pglite', legacy);
    }
  });

  for (const dialect of DIALECTS) {
    describe(dialect, () => {
      const trail = trailOf(dialect);

      before(function () {
        if (!db.has(dialect)) this.skip();
      });

      beforeEach(async () => {
        await db.migrate(dialect, tableOf(dialect));
        await as('u1', TRACE, () =>
          audit().record(
            [
              { kind: 'read', action: 'patient.read', subject: patient, data: { columns: ['ssn'] }, at: day(1) },
              { kind: 'action', action: 'report.export', at: day(2) },
            ],
            { trail },
          ),
        );
        await as('u2', undefined, () => audit().record({ kind: 'data', action: 'update', subject: patient, data: { changed: ['ward'] }, at: day(3) }, { trail }));
      });

      afterEach(async () => {
        await db.drop(dialect, tableOf(dialect));
      });

      it('answers by actor, by subject and by trace, oldest first', async () => {
        const events = audit().trail(trail);
        expect((await events.byActor('user:u1')).map((e) => e.action)).to.deep.eq(['patient.read', 'report.export']);

        const about = await events.of(patient);
        expect(about.map((e) => [e.actor, e.kind, e.data])).to.deep.eq([
          ['user:u1', 'read', { columns: ['ssn'] }],
          ['user:u2', 'data', { changed: ['ward'] }],
        ]);
        expect(about[0]).to.include({ outcome: 'ok', traceId: TRACE, redacted: false });
        expect(about[0].subject).to.deep.eq(patient);
        expect(about[0].at.toISOString()).to.eq(day(1).toISOString());
        expect(about[1].seq).to.be.greaterThan(about[0].seq);
        expect(await events.byTrace(TRACE)).to.have.length(2);
      });

      it('pages by seq and narrows by kind, action and time', async () => {
        const events = audit().trail(trail);
        const first = await events.since(0, { limit: 2 });
        expect(first.map((e) => e.action)).to.deep.eq(['patient.read', 'report.export']);
        expect((await events.since(first[1].seq)).map((e) => e.action)).to.deep.eq(['update']);
        expect((await events.since(0, { kinds: ['read', 'data'] })).map((e) => e.kind)).to.deep.eq(['read', 'data']);
        expect(await events.since(0, { actions: ['report.export'] })).to.have.length(1);
        expect((await events.since(0, { from: new Date('2026-11-02T00:00:00.000Z'), to: new Date('2026-11-02T23:00:00.000Z') })).map((e) => e.action)).to.deep.eq(['report.export']);
        expect(await events.since(0, { kinds: [] })).to.deep.eq([]);
        expect((await events.since(0, { subjectType: 'patient', order: 'desc' })).map((e) => e.action)).to.deep.eq(['update', 'patient.read']);
        expect((await events.of(patient, { order: 'desc', limit: 1 })).map((e) => e.action)).to.deep.eq(['update']);
      });

      it('blanks an event of another kind named erasure, and keeps the erasure records forget wrote', async () => {
        const events = audit().trail(trail);
        await events.forget(patient);
        await audit().record({ kind: 'action', action: 'erasure', subject: patient, data: { email: 'a@example.com' } }, { trail });

        expect(await events.forget(patient)).to.eq(1);
        const erasures = (await db.rows(dialect, tableOf(dialect))).filter((r) => r.action === 'erasure').map((r) => [r.kind, r.data]);
        expect(erasures).to.deep.eq([
          ['custom', '{"redacted":2}'],
          ['action', ''],
          ['custom', '{"redacted":1}'],
        ]);
      });

      it('redacts a subject, keeps the payload hashes and records the erasure', async () => {
        const before = await db.rows(dialect, tableOf(dialect));
        const events = audit().trail(trail);
        expect(await events.forget(patient)).to.eq(2);

        expect((await events.of(patient)).map((e) => [e.action, e.redacted, e.data])).to.deep.eq([
          ['patient.read', true, {}],
          ['update', true, {}],
          ['erasure', false, { redacted: 2 }],
        ]);
        const rows = await db.rows(dialect, tableOf(dialect));
        expect(rows.map((r) => r.data)).to.deep.eq(['', '{}', '', '{"redacted":2}']);
        const withoutData = ({ data: _data, ...rest }: Record<string, unknown>): Record<string, unknown> => rest;
        expect(rows.slice(0, 3).map(withoutData)).to.deep.eq(before.map(withoutData));
      });

      it('keeps a subject as spelled and erases that spelling only', async () => {
        const events = audit().trail(trail);
        const user = (id: string) => ({ type: 'user', id });
        await audit().record(['Łukasz-7', 'ABC', 'abc'].map((id): AuditInput => ({ kind: 'data', action: 'update', subject: user(id), data: { name: 'Łukasz Żółć' } })), { trail });

        expect(await events.forget(user('abc'))).to.eq(1);
        const [lukasz] = await events.of(user('Łukasz-7'));
        expect([lukasz?.subject, lukasz?.data]).to.deep.eq([user('Łukasz-7'), { name: 'Łukasz Żółć' }]);
        expect((await events.of(user('ABC'))).map((e) => [e.subject?.id, e.redacted])).to.deep.eq([['ABC', false]]);
      });

      it('matches subject ids and data subjects byte for byte when it erases', async () => {
        const of = (id: string, dataSubject: string): AuditInput => ({ kind: 'data', action: 'update', subject: { type: 'orders', id }, dataSubject, data: { n: 1 }, at: day(1) });
        await audit().record([of('Ab', 'Users:42'), of('ab', 'users:7'), of('ab ', 'users:42 '), of('c', 'users:42')], { trail });
        expect(await audit().trail(trail).forgetSubjects('orders', ['ab'])).to.eq(1);
        expect(await audit().trail(trail).forgetDataSubject('users:42')).to.eq(1);
        const rows = (await db.rows(dialect, tableOf(dialect))).filter((r) => r.subject_type === 'orders' && r.action === 'update');
        expect(rows.map((r) => [r.subject_id, r.data === '' ? 'blank' : 'kept'])).to.deep.eq([
          ['Ab', 'kept'],
          ['ab', 'blank'],
          ['ab ', 'kept'],
          ['c', 'blank'],
        ]);
      });

      it('lists and redacts the events of one data subject, keeping their hashes', async () => {
        await audit().record([order('1', 'users:42'), order('2', 'users:7'), order('3', 'users:42')], { trail });
        const config = trailConfig(trail);
        const reader = new TableAuditReader();
        expect((await reader.list(config, { dataSubject: 'users:42', order: 'asc', limit: 100 })).map((e) => e.subject?.id)).to.deep.eq(['1', '3']);
        const before = (await db.rows(dialect, tableOf(dialect))).filter((r) => r.data_subject === 'users:42');
        expect(await reader.redactDataSubject(config, 'users:42')).to.eq(2);
        const after = (await db.rows(dialect, tableOf(dialect))).filter((r) => r.data_subject === 'users:42');
        expect(after.map((r) => [r.data, r.data_hash])).to.deep.eq(before.map((r) => ['', r.data_hash]));
        expect((await db.rows(dialect, tableOf(dialect))).filter((r) => r.data_subject === 'users:7').map((r) => r.data)).to.deep.eq(['{"n":1}']);
      });

      it('prunes more than one chunk', async () => {
        const old = Array.from({ length: 501 }, (_unused, i): AuditEvent => ({ id: `p${i}`, at: day(4), kind: 'action', action: 'old', outcome: 'ok', actor: 'user:u1', data: {} }));
        await insertRows(db.driver(dialect), tableOf(dialect), old.map(storedColumns));
        expect(await new TableAuditReader().prune(trailConfig(trail), day(5))).to.eq(504);
        expect(await db.rows(dialect, tableOf(dialect))).to.have.length(0);
      });
    });
  }
});
