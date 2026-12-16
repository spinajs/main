/**
 * The outbox relay of another process: boots the outbox on the database files of the test that started it, with a
 * hook that refuses to relay tenant acme's messages (what TenantQueueHook answers for a deleted tenant), runs one pass
 * and prints the order ids it published.
 * Usage: node --loader ts-node/esm relay-child.ts DB_DIR
 */
import { DI } from '@spinajs/di';

import { OutboxRelay, QueueHeaders, QueueMessageHook } from '../../src/index.js';
import type { IQueueMessage } from '../../src/index.js';
import { bootOutbox, broker, disposeOutbox, orderIdOf } from './outbox-env.js';

class RefuseAcme extends QueueMessageHook {
  public beforeEmit(): Promise<void> {
    return Promise.resolve();
  }

  public aroundHandle<T>(_message: IQueueMessage, next: () => Promise<T>): Promise<T> {
    return next();
  }

  public override beforeRelay(message: IQueueMessage): Promise<boolean> {
    return Promise.resolve(message.Headers?.[QueueHeaders.Tenant] !== 'acme');
  }
}

const [dbDir] = process.argv.slice(2);
await bootOutbox({ dbDir, register: () => DI.register(RefuseAcme).as(QueueMessageHook) });
const relay = await DI.resolve(OutboxRelay, [{ replicaId: 'relay-child', autoStart: false }]);
await relay.tick();
process.stdout.write(JSON.stringify(broker.sent.map((sent) => orderIdOf(sent.message))));
await disposeOutbox();
