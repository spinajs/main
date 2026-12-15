import { AsyncLocalStorage } from 'node:async_hooks';
import { audit } from '@spinajs/audit';
import type { StoredAuditEvent } from '@spinajs/audit';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { Clock, DbTimeSource } from '@spinajs/durable';
import { FakeClock } from '@spinajs/durable/testing';
import { MigrationTransactionMode } from '@spinajs/orm';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import '@spinajs/orm-sqlite';
import '@spinajs/log';
// Registers JobModel and the queue_jobs migrations on the `queue` connection.
import '@spinajs/queue';
import { MemoryAuditStore } from '@spinajs/audit/testing';
import { WorkflowEngine } from '@spinajs/workflow';
import '../../src/index.js';

export interface TestEnvOptions {
  /** The `audit.workflow` section; `undefined` leaves it out. */
  workflowAudit?: Record<string, unknown>;
  trails?: Record<string, unknown>;
  /** Top-level config keys applied last, e.g. `tenancy`. */
  extra?: Record<string, unknown>;
}

let current: TestEnvOptions = {};

const sqlite = (name: string) => ({
  Driver: 'orm-driver-sqlite',
  Filename: ':memory:',
  Name: name,
  Migration: { Table: 'orm_migrations', Transaction: { Mode: MigrationTransactionMode.PerMigration } },
});

export const TRAILS = {
  ops: { store: 'MemoryAuditStore', retry: { attempts: 1 } },
  strict: { store: 'MemoryAuditStore', onFailure: 'reject', retry: { attempts: 1 } },
};

class AuditWorkflowTestConf extends FrameworkConfiguration {
  protected onLoad() {
    return {
      logger: {
        targets: [{ name: 'Empty', type: 'BlackHoleTarget', layout: '{message}' }],
        rules: [{ name: '*', level: 'error', target: 'Empty' }],
      },
      system: { dirs: { workflows: [] } },
      db: { DefaultConnection: 'sqlite', Connections: [sqlite('sqlite'), sqlite('queue')], Aliases: { workflow: 'sqlite' } },
      workflow: { enabled: false, tick: 1000, concurrency: 1, leaseTtl: 60_000, shutdownGrace: 2000, retry: { attempts: 1 } },
      audit: { trails: current.trails ?? TRAILS, ...(current.workflowAudit === undefined ? {} : { workflow: current.workflowAudit }) },
      ...current.extra,
    };
  }
}

/** A workflow engine on sqlite in memory, with the trails `ops` and `strict` in a `MemoryAuditStore`. */
export async function bootWorkflowWithAudit(options: TestEnvOptions = {}): Promise<{ clock: FakeClock }> {
  await DI.dispose();
  current = options;
  const clock = new FakeClock('2026-12-15T10:00:00.000Z');
  DI.register(() => clock).as(Clock);
  DI.register(() => clock.dbSource).as(DbTimeSource);
  DI.register(AuditWorkflowTestConf).as(Configuration);
  await DI.resolve(Configuration);
  await migrateTestDatabase();
  return { clock };
}

export const requestStore = (): AsyncLocalStorage<Record<string, unknown>> => DI.resolve(AsyncLocalStorage) as AsyncLocalStorage<Record<string, unknown>>;

export async function engine(): Promise<WorkflowEngine> {
  return await DI.resolve(WorkflowEngine, [{ replicaId: 'r1' }]);
}

export async function recorded(trail = 'ops'): Promise<readonly StoredAuditEvent[]> {
  await audit().flush();
  return MemoryAuditStore.events(trail);
}
