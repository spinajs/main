import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { DI } from '@spinajs/di';
import { FaultInjector, type FaultPointName } from '@spinajs/durable';
import { Event, OUTBOX_TABLE, OutboxWriter, QueueEvent, QueueService } from '@spinajs/queue';
import { MemoryQueueClient } from '@spinajs/queue/testing';
import '@spinajs/tenancy/workflow';
import { Workflow, WorkflowDefinition, WorkflowEngine, WorkflowService, type WorkflowContext } from '@spinajs/workflow';

import { refreshPlacedColumns } from '../src/index.js';
import { bootPlacedApp, rowsOn } from './support/pglite.js';
import type { PlacedApp } from './support/pglite.js';
import { PlacedInvoice, declarePlaced, forgetPlaced, provisionSchema } from './support/placed-models.js';
import { inTenant } from './support/scope.js';
import { seedTenant } from './support/tenants.js';

const expect = chai.expect;
chai.use(chaiAsPromised);

let failAfterBody = false;
let compensationFails = false;

/** Inert until a test arms it; DI keeps the registration for the rest of the process. */
class AfterBodyFails extends FaultInjector {
  public point(name: FaultPointName): void {
    if (failAfterBody && name === 'workflow.after-step-fn') throw new Error('failed after the body');
  }
}
DI.register(AfterBodyFails).as(FaultInjector);

@Event()
class InvoicePlaced extends QueueEvent {
  public InvoiceId: number;
}

const insertInvoice = async (id: number): Promise<void> => {
  await new PlacedInvoice({ Id: id, Total: 10, user_id: 1 }).insert();
};

@Workflow('td6-invoice')
export class InvoiceSaga extends WorkflowDefinition<{ id: number }, string> {
  public async run(ctx: WorkflowContext<{ id: number }>): Promise<string> {
    const write = async (): Promise<string> => {
      await insertInvoice(ctx.input.id);
      return 'written';
    };
    await ctx.step('write', write, { transactional: true, retry: { attempts: 1 } });
    return 'done';
  }
}

@Workflow('td6-wait')
export class WaitSaga extends WorkflowDefinition<null, string> {
  public async run(ctx: WorkflowContext<null>): Promise<string> {
    await ctx.waitForEvent('go');
    return 'done';
  }
}

@Workflow('td6-emit')
export class EmitSaga extends WorkflowDefinition<{ id: number }, string> {
  public async run(ctx: WorkflowContext<{ id: number }>): Promise<string> {
    await ctx.emit('invoice-placed', new InvoicePlaced({ InvoiceId: ctx.input.id }));
    return 'done';
  }
}

/** One step's transaction holds the model row, the outbox row and the journal row. */
@Workflow('td6-write-emit')
export class WriteEmitSaga extends WorkflowDefinition<{ id: number }, string> {
  public async run(ctx: WorkflowContext<{ id: number }>): Promise<string> {
    const writeAndEmit = async (): Promise<string> => {
      await insertInvoice(ctx.input.id);
      await (await DI.resolve(QueueService)).emit(new InvoicePlaced({ InvoiceId: ctx.input.id, MessageId: `td6-write-${ctx.input.id}` }));
      return 'written';
    };
    await ctx.step('write-emit', writeAndEmit, { transactional: true, retry: { attempts: 1 } });
    return 'done';
  }
}

/** The write commits, the next step fails: the compensation deletes the tenant's row. */
@Workflow('td6-undo')
export class UndoSaga extends WorkflowDefinition<{ id: number }, string> {
  public async run(ctx: WorkflowContext<{ id: number }>): Promise<string> {
    const write = async (): Promise<number> => {
      await insertInvoice(ctx.input.id);
      return ctx.input.id;
    };
    const undo = async (id: number): Promise<void> => {
      if (compensationFails) throw new Error('compensation failed');
      await PlacedInvoice.destroy(id);
    };
    await ctx.step('write', write, { transactional: true, retry: { attempts: 1 }, compensate: undo });
    await ctx.step('charge', () => Promise.reject(new Error('card declined')), { retry: { attempts: 1 } });
    return 'done';
  }
}

const QUEUE = {
  default: 'memory',
  connections: [{ service: 'MemoryQueueClient', name: 'memory', defaultQueueChannel: '/queue/td6', defaultTopicChannel: '/topic/td6' }],
  outbox: { enabled: true, relay: false, connections: ['td5'], mode: 'when-in-transaction' },
};

describe('workflows of a schema-mode tenant', function () {
  this.timeout(60_000);
  let placed: PlacedApp;
  let engine: WorkflowEngine;
  let service: WorkflowService;
  let queue: QueueService;

  const invoices = (): Promise<unknown> => rowsOn(placed.base, 'SELECT "Id" FROM "t_acme"."td5_invoices" ORDER BY "Id"');
  const succeededSteps = (instanceId: string): Promise<unknown> => rowsOn(placed.base, `SELECT "Key" FROM "__workflow_step" WHERE "InstanceId" = $1 AND "Status" = 'succeeded'`, [instanceId]);
  const outboxRows = (): Promise<unknown> => rowsOn(placed.base, `SELECT "MessageId" FROM ${OUTBOX_TABLE} ORDER BY "Id"`);
  const published = (): unknown[] => {
    const client = queue.get('memory');
    if (!(client instanceof MemoryQueueClient)) throw new Error('queue connection memory is not a MemoryQueueClient');
    return client.published;
  };
  const statusOf = async (id: string): Promise<{ status?: string; message?: string }> => {
    const view = await inTenant('acme', () => service.get(id));
    return { status: view?.status, message: view?.error?.message };
  };

  before(async () => {
    declarePlaced();
    placed = await bootPlacedApp(
      {},
      {
        system: { dirs: { workflows: [] } },
        workflow: { enabled: false, tick: 1000, concurrency: 10, leaseTtl: 60_000, shutdownGrace: 2000, retry: { attempts: 1 } },
        queue: QUEUE,
      },
      { workflow: 'td5', queue: 'td5' },
    );
    await seedTenant({ id: 'acme', placement: { kind: 'schema', schema: 't_acme' } });
    await provisionSchema(placed.orm, placed.base, 't_acme');
    await refreshPlacedColumns('t_acme');
    // resolved outside every tenant transaction, as the outbox proof does: PGlite has one session
    queue = await DI.resolve(QueueService);
    engine = await DI.resolve(WorkflowEngine, [{ replicaId: 'r1' }]);
    service = await DI.resolve(WorkflowService);
  });

  afterEach(() => {
    failAfterBody = false;
    compensationFails = false;
  });

  after(async () => {
    await placed?.dispose();
    DI.uncache(QueueService);
    DI.uncache(OutboxWriter);
    forgetPlaced();
  });

  it("commits a transactional step's model row and its journal row together on the tenant connection", async () => {
    const { id } = await inTenant('acme', () => service.start('td6-invoice', { id: 1 }));
    await engine.tick();

    expect(await statusOf(id)).to.deep.eq({ status: 'completed', message: undefined });
    expect(await invoices()).to.deep.eq([{ Id: 1 }]);
    expect(await succeededSteps(id)).to.have.length(1);
  });

  it('leaves neither row when the step fails after its body', async () => {
    failAfterBody = true;
    const { id } = await inTenant('acme', () => service.start('td6-invoice', { id: 2 }));
    await engine.tick();

    expect(await statusOf(id)).to.include({ status: 'failed' }).and.to.have.property('message').that.matches(/failed after the body/);
    expect(await invoices()).to.deep.eq([{ Id: 1 }]);
    expect(await succeededSteps(id)).to.deep.eq([]);
  });

  it('starts, signals and retries instances inside the tenant', async () => {
    const { id } = await inTenant('acme', () => service.start('td6-wait', null));
    await engine.tick();
    expect(await inTenant('acme', () => service.signal(id, 'go', null))).to.deep.eq({ accepted: true });
    await engine.tick();
    expect((await statusOf(id)).status).to.eq('completed');

    failAfterBody = true;
    const { id: failed } = await inTenant('acme', () => service.start('td6-invoice', { id: 3 }));
    await engine.tick();
    failAfterBody = false;
    await inTenant('acme', () => service.retry(failed));
    await engine.tick();
    expect((await statusOf(failed)).status).to.eq('completed');
    expect(await invoices()).to.deep.eq([{ Id: 1 }, { Id: 3 }]);
  });

  it("writes the outbox row of ctx.emit in the step's transaction", async () => {
    failAfterBody = true;
    const { id: failed } = await inTenant('acme', () => service.start('td6-emit', { id: 4 }));
    await engine.tick();
    expect(await statusOf(failed)).to.include({ status: 'failed' }).and.to.have.property('message').that.matches(/failed after the body/);
    expect(await outboxRows()).to.deep.eq([]);
    expect(await succeededSteps(failed)).to.deep.eq([]);

    failAfterBody = false;
    const { id } = await inTenant('acme', () => service.start('td6-emit', { id: 5 }));
    await engine.tick();
    expect((await statusOf(id)).status).to.eq('completed');
    expect(await outboxRows()).to.have.length(1);
    expect(published()).to.deep.eq([]);
  });

  it('leaves no model row, outbox row or journal row of a step that writes, emits and then fails', async () => {
    const before = await outboxRows();
    failAfterBody = true;
    const { id } = await inTenant('acme', () => service.start('td6-write-emit', { id: 6 }));
    await engine.tick();

    expect(await statusOf(id)).to.include({ status: 'failed' }).and.to.have.property('message').that.matches(/failed after the body/);
    expect(await invoices()).to.deep.eq([{ Id: 1 }, { Id: 3 }]);
    expect(await outboxRows()).to.deep.eq(before);
    expect(await succeededSteps(id)).to.deep.eq([]);
    expect(published()).to.deep.eq([]);
  });

  it('compensates in the tenant, and retry() resumes a failed compensation there', async () => {
    compensationFails = true;
    const { id } = await inTenant('acme', () => service.start('td6-undo', { id: 7 }));
    await engine.tick();
    const failed = await inTenant('acme', () => service.get(id));
    expect([failed?.status, failed?.reason]).to.deep.eq(['failed', 'compensation-failed']);
    expect(await invoices()).to.deep.eq([{ Id: 1 }, { Id: 3 }, { Id: 7 }]);

    compensationFails = false;
    await inTenant('acme', () => service.retry(id));
    await engine.tick();
    expect((await statusOf(id)).status).to.eq('compensated');
    expect(await invoices()).to.deep.eq([{ Id: 1 }, { Id: 3 }]);
    expect(await succeededSteps(id)).to.have.deep.members([{ Key: 'step:write#1' }, { Key: 'compensate:write#1' }]);
  });
});
