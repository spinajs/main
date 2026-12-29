import { expect } from 'chai';
import 'mocha';
import '@spinajs/log';
import '@spinajs/orm-sqlite';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { audit } from '@spinajs/audit';
import { DI } from '@spinajs/di';
import { Orm } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';

import { AuditArchiveTableMigration, AuditOutboxTableMigration, AuditSealTableMigration, AuditTrailTableMigration, auditBacklog, pruneAudit, sealAudit, shipAudit } from '../src/index.js';
import { event, tableRows } from './support/events.js';

class SealedTable extends AuditTrailTableMigration {
  protected override table(): string {
    return 'audit_sealed';
  }
}

class PlainTable extends AuditTrailTableMigration {
  protected override table(): string {
    return 'audit_plain';
  }
}

class ShippedTable extends AuditArchiveTableMigration {
  protected override table(): string {
    return 'audit_shipped';
  }
}

const TRAILS = {
  sealed: { connection: 'main', onFailure: 'reject', integrity: 'sealed' },
  plain: { connection: 'main', onFailure: 'reject', retentionDays: 1 },
  shipped: { connection: 'main', onFailure: 'reject', store: 'OutboxAuditStore', sink: 'ArchiveAuditSink', archiveConnection: 'main' },
};

/** As in a script or a command of the spinajs bin, nothing resolved the Orm before the call. */
describe('audit maintenance called before the Orm resolved', function () {
  this.timeout(20000);
  let dir: string;
  let app: TestApp | undefined;

  const boot = async (): Promise<TestApp> => {
    app = await createTestApp({
      config: {
        logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'trace', target: 'Empty' }] },
        db: { DefaultConnection: 'main', StrictTableCheck: false, Connections: [{ Driver: 'orm-driver-sqlite', Name: 'main', Filename: join(dir, 'audit.sqlite') }] },
        audit: { trails: TRAILS },
      },
    });
    return app;
  };

  const main = async (): Promise<OrmDriver> => {
    const driver = (await DI.resolve(Orm)).Connections.get('main');
    if (!driver) throw new Error('no connection main');
    return driver;
  };

  const count = async (table: string): Promise<number> => (await tableRows(await main(), table, 'rowid')).length;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'audit-maintenance-boot-'));
    await migrateTestDatabase((await boot()).container);
    const driver = await main();
    for (const migration of [new SealedTable(), new PlainTable(), new ShippedTable(), new AuditOutboxTableMigration(), new AuditSealTableMigration()]) await migration.up(driver);
    for (const trail of Object.keys(TRAILS)) await audit().record(event(1), { trail });
    await app?.dispose();
    await boot();
    expect(DI.get(Orm)).to.not.exist;
  });

  afterEach(async () => {
    await app?.dispose();
    await rm(dir, { recursive: true, force: true });
  });

  it('ships the buffered events', async () => {
    expect(await shipAudit()).to.deep.eq({ shipped: 1, failed: [] });
    expect([await count('audit_outbox'), await count('audit_shipped')]).to.deep.eq([0, 1]);
  });

  it('reports the backlog', async () => {
    expect((await auditBacklog()).map((b) => [b.trail, b.connection, b.pending])).to.deep.eq([['shipped', 'main', 1]]);
  });

  it('seals the events', async () => {
    expect(await sealAudit({ settleMs: 0 })).to.deep.eq({ sealed: 1, failed: [] });
    expect(await count('audit_seal')).to.eq(1);
  });

  it('prunes the events past their retention', async () => {
    expect(await pruneAudit({ now: new Date('2100-01-01T00:00:00Z') })).to.eq(1);
    expect(await count('audit_plain')).to.eq(0);
  });
});
