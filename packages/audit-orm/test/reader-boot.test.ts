import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import '@spinajs/log';
import '@spinajs/orm-sqlite';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { audit } from '@spinajs/audit';
import { DI } from '@spinajs/di';
import { Orm } from '@spinajs/orm';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';

import { AuditArchiveTableMigration, AuditTrailTableMigration, pruneAudit } from '../src/index.js';
import { archiveEvents } from '../src/ship/archive-sink.js';
import { event, setTrail, tableRows } from './support/events.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

class SignedTable extends AuditTrailTableMigration {
  protected override table(): string {
    return 'audit_signed';
  }
}

class ShippedTable extends AuditArchiveTableMigration {
  protected override table(): string {
    return 'audit_shipped';
  }
}

class KeptTable extends AuditArchiveTableMigration {
  protected override table(): string {
    return 'audit_kept';
  }
}

const TRAILS = {
  signed: { connection: 'main', onFailure: 'reject' },
  shipped: { connection: 'main', store: 'OutboxAuditStore', sink: 'ArchiveAuditSink', reader: 'ArchiveAuditReader', archiveConnection: 'main' },
};

/** A trail whose archive is `audit_kept`; `default` is an alias of the connection `main`. */
const archived = (archiveConnection: string, retentionDays: number) => ({ store: 'OutboxAuditStore', sink: 'ArchiveAuditSink', reader: 'ArchiveAuditReader', table: 'audit_kept', archiveConnection, retentionDays });

/** As in a command of the spinajs bin, nothing resolved the Orm before the read. */
describe('a trail used before the Orm resolved', function () {
  this.timeout(20000);
  let dir: string;
  let app: TestApp | undefined;

  const boot = async (): Promise<TestApp> => {
    app = await createTestApp({
      config: {
        logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'trace', target: 'Empty' }] },
        db: { DefaultConnection: 'main', StrictTableCheck: false, Connections: [{ Driver: 'orm-driver-sqlite', Name: 'main', Filename: join(dir, 'audit.sqlite') }] },
        audit: { trails: { ...TRAILS, keep: archived('main', 3650) } },
      },
    });
    return app;
  };

  before(async () => {
    dir = await mkdtemp(join(tmpdir(), 'audit-reader-boot-'));
    const { orm } = await migrateTestDatabase((await boot()).container);
    const driver = orm.Connections.get('main');
    if (!driver) throw new Error('no connection main');
    await new SignedTable().up(driver);
    await new ShippedTable().up(driver);
    await new KeptTable().up(driver);
    await audit().record({ kind: 'action', action: 'contract.signed' }, { trail: 'signed' });
    await archiveEvents(driver, 'audit_shipped', 'main', [event(1)]);
    await archiveEvents(driver, 'audit_kept', 'main', [event(1), event(2)]);
    await app?.dispose();
  });

  beforeEach(async () => {
    await boot();
    expect(DI.get(Orm)).to.not.exist;
  });

  afterEach(async () => {
    await app?.dispose();
  });

  after(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  for (const trail of Object.keys(TRAILS)) {
    it(`reads the trail ${trail}`, async () => {
      expect((await audit().trail(trail).since(0)).map((e) => e.action)).to.deep.eq(['contract.signed']);
    });
  }

  // The answer of the table check is kept per configuration, so each case has one of its own.
  const cases = [
    { name: 'as the first call', retentionDays: 1, first: () => Promise.resolve() },
    { name: 'after a write that found no Orm', retentionDays: 2, first: () => expect(audit().record({ kind: 'action', action: 'contract.signed' }, { trail: 'signed' })).to.be.rejectedWith('audit: no ORM connection "main"') },
  ];
  for (const { name, retentionDays, first } of cases) {
    it(`prunes nothing of an archive that two trails share through an alias, ${name}`, async () => {
      setTrail('short', archived('default', retentionDays));
      await first();

      await expect(pruneAudit({ now: new Date('2026-11-21T10:00:00.000Z') })).to.be.rejectedWith('trails "keep" and "short" both use table "audit_kept"');
      const orm = DI.get(Orm);
      const driver = orm?.Connections.get('main');
      if (!driver) throw new Error('no connection main');
      expect(await tableRows(driver, 'audit_kept')).to.have.length(2);
    });
  }
});
