import 'mocha';
import { expect } from 'chai';

import { OutboxStore, QueueHeaders, deleteOutboxMessages } from '../src/index.js';
import type { IQueueMessage } from '../src/index.js';
import { OrderPlaced, bootOutbox, disposeOutbox, outboxRows } from './support/outbox-env.js';

describe('queue outbox: dropping the messages of a deleted tenant', function () {
  this.timeout(120_000);
  afterEach(disposeOutbox);

  it('deletes the rows whose message the predicate accepts, on every outbox connection, and keeps the others', async () => {
    const env = await bootOutbox();
    const emit = (connection: typeof env.orders, id: string, tenant?: string) =>
      connection.transaction(() => env.queue.emit(new OrderPlaced({ OrderId: id, ...(tenant === undefined ? {} : { Headers: { [QueueHeaders.Tenant]: tenant } }) })));
    await emit(env.orders, '1', 'acme');
    await emit(env.billing, '2', 'acme');
    await emit(env.orders, '3', 'globex');
    await emit(env.orders, '4');

    expect(await deleteOutboxMessages((message) => message.Headers?.[QueueHeaders.Tenant] === 'acme')).to.eq(2);
    const left = [...(await outboxRows(env.orders)), ...(await outboxRows(env.billing))].map((row) => (JSON.parse(row.Message) as { OrderId: string }).OrderId).sort();
    expect(left).to.deep.eq(['3', '4']);
  });

  it('removes and counts on the next call a row written after the first: the final pass of a deletion', async () => {
    const env = await bootOutbox();
    const isAcme = (message: IQueueMessage): boolean => message.Headers?.[QueueHeaders.Tenant] === 'acme';
    const emit = (connection: typeof env.orders, id: string) => connection.transaction(() => env.queue.emit(new OrderPlaced({ OrderId: id, Headers: { [QueueHeaders.Tenant]: 'acme' } })));
    await emit(env.orders, '5');
    expect(await deleteOutboxMessages(isAcme)).to.eq(1);
    // a unit of work admitted before the suspension commits one more
    await emit(env.billing, '6');
    expect(await deleteOutboxMessages(isAcme)).to.eq(1);
    expect(await deleteOutboxMessages(isAcme)).to.eq(0);
  });

  it('pages through more than one page of rows, and never matches a row that holds no queue message', async () => {
    const env = await bootOutbox();
    const emit = (id: string, tenant: string) => env.orders.transaction(() => env.queue.emit(new OrderPlaced({ OrderId: id, Headers: { [QueueHeaders.Tenant]: tenant } })));
    for (let i = 0; i < 1203; i++) await emit(`a${i}`, i % 2 === 0 ? 'acme' : 'globex');
    await new OutboxStore(env.orders).insert({ MessageId: 'broken', Name: 'x', Type: 'event', Message: '{"nope":1}', Status: 'pending', Attempts: 0, AvailableAt: 0, CreatedAt: 0, TraceParent: null, ClaimEpoch: 0 });

    expect(await deleteOutboxMessages((message) => message.Headers?.[QueueHeaders.Tenant] !== 'globex')).to.eq(602);
    const left = (await outboxRows(env.orders)).map((row) => row.MessageId);
    expect(left).to.have.length(602);
    expect(left).to.include('broken');
  });
});
