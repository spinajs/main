import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { DI } from '@spinajs/di';
import { Event, OUTBOX_TABLE, OutboxWriter, QueueEvent, QueueService } from '@spinajs/queue';
import { MemoryQueueClient } from '@spinajs/queue/testing';

import { refreshPlacedColumns } from '../src/index.js';
import { bootPlacedApp, rowsOn } from './support/pglite.js';
import type { PlacedApp } from './support/pglite.js';
import { PlacedInvoice, declarePlaced, forgetPlaced, provisionSchema } from './support/placed-models.js';
import { inTenant } from './support/scope.js';
import { seedTenant } from './support/tenants.js';

const expect = chai.expect;
chai.use(chaiAsPromised);

@Event()
class InvoicePaid extends QueueEvent {
  public InvoiceId: number;
}

const QUEUE = {
  default: 'memory',
  connections: [{ service: 'MemoryQueueClient', name: 'memory', defaultQueueChannel: '/queue/td5c', defaultTopicChannel: '/topic/td5c' }],
  // no relay: the test reads the outbox table, and a relay would publish what committed
  outbox: { enabled: true, relay: false, connections: ['td5'] },
};

describe('the outbox inside a schema-mode tenant', function () {
  this.timeout(60_000);
  let placed: PlacedApp;
  let queue: QueueService;

  const outboxIds = (): Promise<unknown> => rowsOn(placed.base, `SELECT "MessageId" AS id FROM ${OUTBOX_TABLE} ORDER BY "Id"`);
  const invoiceIds = (): Promise<unknown> => rowsOn(placed.base, 'SELECT "Id" AS id FROM "t_acme".td5_invoices ORDER BY 1');
  const published = (): unknown[] => {
    const client = queue.get('memory');
    if (!(client instanceof MemoryQueueClient)) throw new Error('queue connection memory is not a MemoryQueueClient');
    return client.published;
  };

  before(async () => {
    declarePlaced();
    placed = await bootPlacedApp({}, { queue: QUEUE });
    await seedTenant({ id: 'acme', placement: { kind: 'schema', schema: 't_acme' } });
    await provisionSchema(placed.orm, placed.base, 't_acme');
    await refreshPlacedColumns('t_acme');
    // resolved, and the database time read, outside every tenant transaction: PGlite has one session
    queue = await DI.resolve(QueueService);
  });

  after(async () => {
    await placed?.dispose();
    DI.uncache(QueueService);
    DI.uncache(OutboxWriter);
    forgetPlaced();
  });

  it('writes the event row in the tenant transaction, so it commits with the business row', async () => {
    await inTenant('acme', () =>
      PlacedInvoice.transaction(async () => {
        await new PlacedInvoice({ Id: 1, Total: 10, user_id: 1 }).insert();
        await queue.emit(new InvoicePaid({ InvoiceId: 1, MessageId: 'td5c-paid-1' }));
      }),
    );

    expect(await invoiceIds()).to.deep.equal([{ id: 1 }]);
    expect(await outboxIds()).to.deep.equal([{ id: 'td5c-paid-1' }]);
    expect(published()).to.deep.equal([]);
  });

  it('rolls the event row back with the business row', async () => {
    const failing = inTenant('acme', () =>
      PlacedInvoice.transaction(async () => {
        await new PlacedInvoice({ Id: 2, Total: 20, user_id: 1 }).insert();
        await queue.emit(new InvoicePaid({ InvoiceId: 2, MessageId: 'td5c-paid-2' }));
        throw new Error('payment refused');
      }),
    );

    await expect(failing).to.be.rejectedWith('payment refused');
    expect(await invoiceIds()).to.deep.equal([{ id: 1 }]);
    expect(await outboxIds()).to.deep.equal([{ id: 'td5c-paid-1' }]);
    expect(published()).to.deep.equal([]);
  });
});
