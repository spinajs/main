import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import { AuditConfigError, audit } from '@spinajs/audit';
import type { AuditEvent, AuditInput } from '@spinajs/audit';
import { DI } from '@spinajs/di';
import { FrameworkLogger } from '@spinajs/log';

import { AuditArchiveTableMigration, AuditOutboxTableMigration, AuditSealTableMigration, AuditTrailTableMigration, OutboxAuditStore, TableAuditStore, sealAudit, shipAudit } from '../src/index.js';
import { AuditBatchRecorded, archiveAuditBatch } from '../src/queue/index.js';
import { TestDb } from './support/db.js';
import { event, setTrail, tableRows } from './support/events.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

const TABLE = 'nul_trail';
const ARCHIVE = 'nul_archive';

class TrailTable extends AuditTrailTableMigration {
  protected override table(): string {
    return TABLE;
  }
}

class ArchiveTable extends AuditArchiveTableMigration {
  protected override table(): string {
    return ARCHIVE;
  }
}

/** The ids the package reported lost while `run` ran. */
async function lost(run: () => Promise<unknown>): Promise<string[]> {
  const ids: string[] = [];
  const own = Object.getOwnPropertyDescriptor(FrameworkLogger.prototype, 'error');
  const error = (fields: { ids?: string }, message: string): void => {
    if (typeof message === 'string' && message.startsWith('audit: trail ${trail} lost')) ids.push(...(fields.ids ?? '').split(','));
  };
  Object.defineProperty(FrameworkLogger.prototype, 'error', { value: error, configurable: true, writable: true });
  try {
    await run();
  } finally {
    if (own) Object.defineProperty(FrameworkLogger.prototype, 'error', own);
  }
  return ids;
}

const read = (id: string, extra: Partial<AuditInput> = {}): AuditInput => ({ kind: 'read', action: 'file.read', subject: { type: 'file', id }, ...extra });

describe('audit-orm: an event the database refuses', function () {
  this.timeout(60000);
  let db: TestDb;

  before(async () => {
    db = await TestDb.open();
  });

  after(async () => {
    await db?.close();
  });

  for (const dialect of ['sqlite', 'pglite'] as const) {
    describe(dialect, () => {
      const driver = () => db.driver(dialect);
      const migrations = () => [new TrailTable(), new ArchiveTable(), new AuditOutboxTableMigration(), new AuditSealTableMigration()];
      const ids = async (table = TABLE) => (await tableRows(driver(), table)).map((r) => r.subject_id);
      const stored = (raw: string, escaped: string) => (dialect === 'pglite' ? escaped : raw);

      beforeEach(async () => {
        const connection = db.connectionName(dialect);
        setTrail('direct', { store: 'TableAuditStore', table: TABLE, connection, integrity: 'sealed', retry: { attempts: 1 } });
        setTrail('shipped', { store: 'OutboxAuditStore', sink: 'ArchiveAuditSink', reader: 'ArchiveAuditReader', table: ARCHIVE, connection, archiveConnection: connection, integrity: 'sealed' });
        // spinajs-orm-ignore ORM102: DDL statements of the test setup
        for (const m of migrations()) await m.up(driver());
      });

      afterEach(async () => {
        await audit().flush();
        setTrail('direct', undefined);
        setTrail('shipped', undefined);
        // spinajs-orm-ignore ORM102: DDL statements of the test teardown
        for (const m of migrations()) await m.down(driver());
      });

      it('an id with a NUL does not lose the deferred events written with it, and is read back as it was', async () => {
        const reported = await lost(async () => {
          for (const id of ['1', 'a\0b', '3']) await audit().record(read(id), { trail: 'direct' });
          await audit().flush();
        });

        expect(reported).to.deep.eq([]);
        expect(await ids()).to.deep.eq(['1', stored('a\0b', '%nul:a%00b'), '3']);
        expect((await audit().trail('direct').since(0)).map((e) => e.subject?.id)).to.deep.eq(['1', 'a\0b', '3']);
      });

      it('keeps a NUL in every text of an event, and cuts a context value to its column', async () => {
        const text = event(1, { action: 'x\0y', subject: { type: 't\0', id: '%\0' }, actor: `user:\0${'a'.repeat(94)}`, onBehalfOf: 'user:\0', traceId: '\0', origin: '\0', tenant: 'a\0c', decisionId: '\0', idempotencyKey: '\0', dataSubject: 'p\0', data: { q: 'a\0b' } });
        await DI.resolve(TableAuditStore).append({ trail: audit().trail('direct').config, events: [text, event(2)] });

        const [back] = await audit().trail('direct').since(0);
        const { seq: _seq, redacted: _redacted, actor, ...rest } = back;
        const { actor: sent, ...expected } = text;
        expect(rest).to.deep.eq(expected);
        expect(sent.startsWith(actor), actor).to.eq(true);
        expect((await audit().trail('direct').byActor(sent)).map((e) => e.id)).to.deep.eq([text.id]);
      });

      it('finds and erases by subject and by person, and tells look-alikes apart', async () => {
        const names = ['a\0b', 'a%00b', '%nul:a%00b'];
        for (const id of names) await audit().record(read(id, { dataSubject: `p-${id}`, data: { v: 1 } }), { trail: 'direct', mode: 'confirmed' });
        const trail = audit().trail('direct');

        for (const id of names) {
          expect((await trail.of({ type: 'file', id })).map((e) => e.subject?.id)).to.deep.eq([id]);
          expect((await trail.about(`p-${id}`)).map((e) => e.dataSubject)).to.deep.eq([`p-${id}`]);
        }
        expect(await trail.forget({ type: 'file', id: names[0] })).to.eq(1);
        expect(await trail.forgetDataSubject(`p-${names[1]}`)).to.eq(1);
        expect(await trail.forgetSubjects('file', names)).to.eq(1);
        expect((await tableRows(driver(), TABLE)).filter((r) => r.action === 'file.read').map((r) => r.data)).to.deep.eq(['', '', '']);
        await sealAudit({ trail: 'direct', settleMs: 0 });
        expect(await trail.verify())
          .to.include({ tampered: undefined, redacted: 3 })
          .and.to.have.deep.property('unexplainedRedactions', []);
      });

      it('a row written before the escape verifies as it was sealed, also one that looks escaped', async () => {
        const old = event(1, { subject: { type: 'file', id: 'x' } });
        await DI.resolve(TableAuditStore).append({ trail: audit().trail('direct').config, events: [old, event(2)] });
        await driver().update().in(TABLE).update({ subject_id: '%nul:a%00b' }).where('id', old.id);
        await sealAudit({ trail: 'direct', settleMs: 0 });

        expect(await audit().trail('direct').verify()).to.include({ tampered: undefined, intact: 2 });
      });

      it('ships through the buffer into the archive, is deduplicated, erased and verified there', async () => {
        const odd = event(1, { subject: { type: 'file', id: 'a\0b' }, dataSubject: 'p\0' });
        const store = DI.resolve(OutboxAuditStore);
        const config = audit().trail('shipped').config;
        await store.append({ trail: config, events: [odd, event(2)] });
        expect(await shipAudit({ trail: 'shipped' })).to.deep.eq({ shipped: 2, failed: [] });
        await store.append({ trail: config, events: [odd] });
        expect(await shipAudit({ trail: 'shipped' })).to.deep.eq({ shipped: 1, failed: [] });

        const trail = audit().trail('shipped');
        expect((await trail.since(0)).map((e) => e.subject?.id)).to.deep.eq(['a\0b', 'c2']);
        await store.append({ trail: config, events: [event(3, { subject: odd.subject })] });
        expect(await trail.forget({ type: 'file', id: 'a\0b' })).to.eq(2);
        await shipAudit({ trail: 'shipped' });
        await sealAudit({ trail: 'shipped', settleMs: 0 });
        expect(await trail.verify())
          .to.include({ tampered: undefined, redacted: 2 })
          .and.to.have.deep.property('unexplainedRedactions', []);
      });

      it('a message for an erased subject or person is blanked on arrival', async () => {
        const wire = (e: AuditEvent) => ({ ...e, at: e.at.toISOString() });
        const receive = (...events: AuditEvent[]) => archiveAuditBatch(new AuditBatchRecorded({ Trail: 'shipped', Source: 'app', Events: events.map(wire) }));
        const erasure = (n: number, subject: { type: string; id: string }, dataSubject?: string) => event(n, { action: 'erasure', subject, dataSubject });
        await receive(event(1, { subject: { type: 'file', id: 'a\0b' } }));
        await receive(erasure(8, { type: 'file', id: 'a\0b' }), erasure(9, { type: 'data_subject', id: 'p\0' }, 'p\0'));
        await receive(event(2, { subject: { type: 'file', id: 'a\0b' } }), event(3, { dataSubject: 'p\0' }), event(4));

        const payloads = new Map((await tableRows(driver(), ARCHIVE)).map((r) => [r.id, r.data]));
        expect([1, 2, 3, 4].map((n) => payloads.get(event(n).id) === '')).to.deep.eq([true, true, true, false]);
      });

      if (dialect === 'pglite') {
        // spinajs-orm-ignore ORM102: DDL statement of the test setup
        const refuse = (id: string) => driver().schema().raw(`ALTER TABLE ${TABLE} ADD CONSTRAINT refused_id CHECK (subject_id <> '${id}')`);

        it('an event the database refuses is lost alone, and reported', async () => {
          await refuse('refused');
          const reported = await lost(async () => {
            for (const id of ['1', 'refused', '3']) await audit().record(read(id), { trail: 'direct' });
            await audit().flush();
          });
          expect(await ids()).to.deep.eq(['1', '3']);
          expect(reported).to.have.length(1);
        });

        it('an id too long once escaped is refused at the call, and lost alone in an archive', async () => {
          const long = `\0${'x'.repeat(254)}`;
          await expect(audit().record(read(long), { trail: 'direct' })).to.be.rejectedWith(AuditConfigError, 'audit: subject.id must be 1 to 255 characters (262 once its NUL characters are escaped)');

          const inTheArchive = await lost(() => archiveAuditBatch(new AuditBatchRecorded({ Trail: 'shipped', Source: 'app', Events: [event(1), event(2, { subject: { type: 'file', id: long } }), event(3)].map((e) => ({ ...e, at: e.at.toISOString() })) })));
          expect(await ids(ARCHIVE)).to.deep.eq(['c1', 'c3']);
          expect(inTheArchive).to.deep.eq([event(2).id]);
        });

        it('a batch over one insert keeps each event once when one is refused', async () => {
          await refuse('refused');
          const names = Array.from({ length: 60 }, (_, i) => (i === 55 ? 'refused' : `n${i}`));
          await lost(async () => {
            for (const id of names) await audit().record(read(id), { trail: 'direct' });
            await audit().flush();
          });
          expect(await ids()).to.deep.eq(names.filter((n) => n !== 'refused'));
        });
      }
    });
  }
});
