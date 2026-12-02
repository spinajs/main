import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { MigrationTransactionMode } from '@spinajs/orm';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import '@spinajs/orm-sqlite';
import '@spinajs/log';
// Registers JobModel and the queue_jobs migrations on the `queue` connection.
import '@spinajs/queue';
import '@spinajs/audit/testing';
import { Clock, DbTimeSource, FakeClock } from '@spinajs/scheduler';
import '../../src/index.js';

let auditSection: Record<string, unknown> = {};

const sqlite = (name: string) => ({
  Driver: 'orm-driver-sqlite',
  Filename: ':memory:',
  Name: name,
  Migration: { Table: 'orm_migrations', Transaction: { Mode: MigrationTransactionMode.PerMigration } },
});

class AuditSchedulerTestConf extends FrameworkConfiguration {
  protected onLoad() {
    return {
      logger: {
        targets: [{ name: 'Empty', type: 'BlackHoleTarget', layout: '{message}' }],
        rules: [{ name: '*', level: 'error', target: 'Empty' }],
      },
      db: { DefaultConnection: 'sqlite', Connections: [sqlite('sqlite'), sqlite('queue')] },
      scheduler: { tick: 1000, leaseTtl: 60_000, shutdownGrace: 2000, progressFlush: 1000, schedules: [], retention: { enabled: false } },
      audit: {
        trails: { ops: { store: 'MemoryAuditStore', retry: { attempts: 1 } } },
        scheduler: { trail: 'ops', ...auditSection },
      },
    };
  }
}

/** A scheduler on sqlite in memory with the trail `ops` in a `MemoryAuditStore`; `scheduler` is laid over `audit.scheduler`. */
export async function bootSchedulerWithAudit(scheduler: Record<string, unknown> = {}, now = '2026-01-05T10:00:30Z'): Promise<{ clock: FakeClock }> {
  await DI.dispose();
  auditSection = scheduler;
  const clock = new FakeClock(now);
  DI.register(() => clock).as(Clock);
  DI.register(() => clock.dbSource).as(DbTimeSource);
  DI.register(AuditSchedulerTestConf).as(Configuration);
  await DI.resolve(Configuration);
  await migrateTestDatabase();
  return { clock };
}
