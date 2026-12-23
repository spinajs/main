// Run as a child process WITHOUT --exit: resolve() a client twice, dispose() it, and end on its own.
// createConnection is replaced with a fake model, no broker and no socket; like a socket, each open fake holds the event
// loop with a ref'd interval until it is closed. Prints one JSON line on exit: the calls, the closes per connection and
// how long after dispose() the process ended.
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';

import { AmqpQueueClient } from '../../src/connection.js';
import { clientOptions } from '../support/client-options.js';

class QuietConf extends FrameworkConfiguration {
  protected onLoad(): unknown {
    return { logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'trace', target: 'Empty' }] } };
  }
}

DI.register(QuietConf).as(Configuration);
await DI.resolve(Configuration);

const closes: number[] = [];
function fakeModel(): Record<string, unknown> {
  const index = closes.push(0) - 1;
  const alive = setInterval(() => undefined, 1000);
  const channel = { on: () => channel, prefetch: () => Promise.resolve(), close: () => Promise.resolve() };
  const model = {
    on: () => model,
    createConfirmChannel: () => Promise.resolve(channel),
    createChannel: () => Promise.resolve(channel),
    close: () => {
      closes[index]++;
      clearInterval(alive);
      return Promise.resolve();
    },
  };
  return model;
}

const client = new AmqpQueueClient(clientOptions({ name: 'second-resolve-child', service: 'AmqpQueueClient', host: '127.0.0.1', port: 1, login: 'made-up-user', password: 'made-up-passcode', reconnectDelay: 50 }));
const quiet = (): void => undefined;
// @Logger injection does not run for a direct `new`.
Object.defineProperty(client, 'Log', { configurable: true, value: { trace: quiet, debug: quiet, info: quiet, success: quiet, warn: quiet, error: quiet, fatal: quiet, security: quiet } });
let calls = 0;
Object.defineProperty(client, 'createConnection', {
  value: () => {
    calls++;
    return Promise.resolve(fakeModel());
  },
});

await client.resolve();
await client.resolve();
await client.dispose();
const disposedAt = Date.now();
// the parent's end bound starts at this line
process.stdout.write('CHILD-MARK\n');
process.on('exit', () => {
  process.stdout.write(`${JSON.stringify({ calls, closes, afterDisposeMs: Date.now() - disposedAt })}\n`);
});
