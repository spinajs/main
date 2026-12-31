// Run as a child process WITHOUT --exit: boot one STOMP connection, then shut the application down when the parent
// writes a line on stdin ( its broker saw the client ). argv: <boot> <port> <stop>
//   boot: service ( DefaultQueueService ) | holder ( an app service with @AutoinjectService ) | direct ( DI.resolve )
//   stop: dispose ( await DI.dispose() ) | signal ( the onShutdown listener of @spinajs/util, emitted in-process )
// Prints CHILD-MARK when the shutdown has run, and one JSON line on exit: how the boot settled.
import { AutoinjectService, Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { QueueClient, QueueService } from '@spinajs/queue';
import { onShutdown } from '@spinajs/util';

import { StompQueueClient } from '../../src/connection.js';
import { connectionOptions } from '../support/connection.js';

const [bootBy, port, stop] = process.argv.slice(2);

const connection = {
  name: 'shutdown-during-boot',
  service: 'StompQueueClient',
  host: `ws://127.0.0.1:${port}/stomp`,
  login: 'made-up-user',
  password: 'made-up-passcode',
  reconnectDelay: 200,
  // longer than the parent's bound, so a client the shutdown misses keeps the process alive
  connectionTimeout: 60000,
  heartbeatIncoming: 0,
  heartbeatOutgoing: 0,
};

class QuietConf extends FrameworkConfiguration {
  protected onLoad(): unknown {
    return {
      logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'trace', target: 'Empty' }] },
      queue: { connections: [connection], outbox: { enabled: false } },
    };
  }
}
DI.register(QuietConf).as(Configuration);
await DI.resolve(Configuration);

class ConnectionHolder {
  @AutoinjectService('queue.connections', QueueClient)
  public Connections: Map<string, QueueClient>;
}

let boot = 'pending';
process.on('exit', () => {
  process.stdout.write(`${JSON.stringify({ boot })}\n`);
});

const booting: Promise<unknown> = Promise.resolve(
  bootBy === 'service' ? DI.resolve(QueueService) : bootBy === 'holder' ? DI.resolve(ConnectionHolder) : DI.resolve(StompQueueClient, [connectionOptions(connection)]),
);
booting.then(
  () => {
    boot = 'resolved';
  },
  (err: unknown) => {
    boot = `rejected ${err instanceof Error ? `${err.constructor.name}: ${err.message}` : typeof err}`;
  },
);

await new Promise<void>((resolve) => process.stdin.once('data', () => resolve()));
process.stdin.destroy();

if (stop === 'signal') {
  onShutdown(() => DI.dispose(), { name: 'di' });
  process.stdout.write('CHILD-MARK\n');
  process.emit('SIGTERM');
} else {
  await DI.dispose();
  // the parent's end bound counts from this line, so the child's start-up does not count against it
  process.stdout.write('CHILD-MARK\n');
}
