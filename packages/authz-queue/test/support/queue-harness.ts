import { AsyncLocalStorage } from 'node:async_hooks';

import { DI } from '@spinajs/di';
import { Orm, OrmMigrationGuard, OrmMigrator } from '@spinajs/orm';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import '@spinajs/orm-sqlite';
import { DefaultQueueService, Job, QueueClient, QueueJob, QueueMessageHook, QueueService, QueueTrackingHook, SystemTask } from '@spinajs/queue';
import type { IQueueMessage } from '@spinajs/queue';
import type { BehaviourHarness, HarnessSession, JobRun, JobSpec, QueueHandle, QueueMessage } from '@spinajs/authz-testing';
import { hostHarness } from '@spinajs/authz-testing';
import type { AuthzService } from '@spinajs/authz';

import { AuthzQueueHook } from '../../src/index.js';
import { AuthzQueueTrackingHook } from '../../src/job/index.js';

import { MemoryBroker, MemoryQueueClient } from './memory-client.js';
import './memory-client.js';

const MIGRATION = { Table: 'orm_migrations', Transaction: { Mode: 'PerMigration' } };

interface Active {
  readonly authz: AuthzService;
  readonly runs: Map<string, JobRun>;
  readonly checks: Map<string, NonNullable<JobSpec['checks']>>;
}

// DI keys a class by its name, and a message names its class, so a job class is made once and reads the running case from here.
let active: Active | undefined;
const classes = new Map<string, { cls: typeof QueueJob; runAs?: 'initiator' | 'system' }>();

function jobClass(name: string, runAs?: 'initiator' | 'system'): typeof QueueJob {
  const known = classes.get(name);
  if (known) {
    if (known.runAs !== runAs) throw new Error(`queueHarness: job ${name} is declared with runAs ${known.runAs} and ${runAs}`);
    return known.cls;
  }

  class Spec extends QueueJob {
    RetryCount = 0;

    async execute(): Promise<unknown> {
      const { authz, runs, checks } = active!;
      const principal = authz.current();
      const decisions: Awaited<ReturnType<AuthzService['check']>>[] = [];
      for (const check of checks.get(name) ?? []) decisions.push(await authz.check({ principal, permission: check.permission, resource: check.resource }));
      runs.set(this.JobId, { principal, decisions });
      return 'ok';
    }
  }
  Object.defineProperty(Spec, 'name', { value: name });
  Job(runAs ? { runAs } : undefined)(Spec);
  if (runAs === 'system') SystemTask('a behaviour spec job that runs as SYSTEM')(Spec);
  classes.set(name, { cls: Spec as unknown as typeof QueueJob, runAs });
  return Spec as unknown as typeof QueueJob;
}

// The hooks hold the AuthzDomains of the host that was installed when DI built them, and each case installs its own.
function forgetHooks(): void {
  DI.uncache(AuthzQueueHook);
  DI.uncache(AuthzQueueTrackingHook);
  DI.uncache(QueueMessageHook);
  DI.uncache(QueueTrackingHook);
}

/** Real QueueService and consumer over an in-memory transport and an in-memory SQLite job table. */
export function queueHarness(): BehaviourHarness {
  let seq = 0;
  let connection = '';

  return hostHarness({
    facets: ['queue'],

    register(host) {
      connection = `authz-queue-test-${++seq}`;
      host.setConfig(['authz', 'queue', 'domain'], host.domain);
      host.setConfig(['authz', 'orm', 'domain'], host.domain);
      // authz-orm's runtime guard throws only in the test env.
      host.setConfig(['process', 'env', 'APP_ENV'], 'test');
      host.setConfig(['db'], {
        DefaultConnection: 'queue',
        Aliases: { authz: 'default' },
        Connections: [{ Driver: 'orm-driver-sqlite', Filename: ':memory:', Name: 'queue', Migration: MIGRATION }],
      });
      host.setConfig(['queue'], {
        default: connection,
        routing: {},
        connections: [{ service: 'MemoryQueueClient', name: connection, defaultQueueChannel: '/queue/test', defaultTopicChannel: '/topic/test', options: { broker: connection } }],
      });
      host.setConfig(['logger'], { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'trace', target: 'Empty' }] });
    },

    async extend(host, session: HarnessSession): Promise<Partial<HarnessSession>> {
      const authz = session.authz as unknown as AuthzService;
      forgetHooks();
      const runs = new Map<string, JobRun>();
      const jobs = new Map<string, typeof QueueJob>();

      active = { authz, runs, checks: new Map() };
      for (const spec of host.world.lane?.queue?.jobs ?? []) {
        active.checks.set(spec.name, spec.checks ?? []);
        jobs.set(spec.name, jobClass(spec.name, spec.runAs));
      }

      const { orm } = await migrateTestDatabase();
      const queue = await DI.resolve(QueueService);
      for (const cls of jobs.values()) await queue.consume(cls as never);
      const client = queue.get(connection) as unknown as MemoryQueueClient;

      const handle: QueueHandle = {
        async emit(job: string, payload?: Readonly<Record<string, unknown>>): Promise<QueueMessage> {
          const cls = jobs.get(job);
          if (!cls) throw new Error(`queueHarness: no job ${job} in the world`);
          const id = await (cls as unknown as { emit(v: object): Promise<string | undefined> }).emit({ ...payload });
          const wire = client.published.find((m) => (m as { JobId?: string }).JobId === id);
          if (!wire) throw new Error(`queueHarness: ${job} reached no transport`);
          return wire as unknown as QueueMessage;
        },

        async handle(message: QueueMessage): Promise<JobRun> {
          // The consumer of a real broker runs outside the emitter's async context.
          await DI.resolve(AsyncLocalStorage).exit(() => client.deliver(JSON.parse(JSON.stringify(message)) as unknown as IQueueMessage));
          const run = runs.get((message as { JobId?: string }).JobId ?? '');
          if (!run) throw new Error('queueHarness: the handler did not run');
          return run;
        },
      };

      return {
        lane: { queue: handle },
        async dispose() {
          await queue.dispose();
          await orm.dispose();
          MemoryBroker.drop((client.Options.options as { broker: string }).broker);
          active = undefined;
          DI.uncache(QueueService);
          DI.uncache(DefaultQueueService);
          DI.uncache(QueueClient);
          DI.uncache(MemoryQueueClient);
          DI.uncache(Orm);
          DI.uncache(OrmMigrator);
          DI.uncache(OrmMigrationGuard);
          forgetHooks();
        },
      };
    },
  });
}
