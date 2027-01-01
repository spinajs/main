// Run as a child process WITHOUT --exit: resolve() a client twice, dispose() it, close the broker, and end on its own.
// Prints one JSON line on exit: how many stompjs clients were built and how long after the broker closed the process ended.
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import Stomp from '@stomp/stompjs';
import { WebSocketServer } from 'ws';

import { StompQueueClient } from '../../src/connection.js';
import { connectionOptions } from '../support/connection.js';

class QuietConf extends FrameworkConfiguration {
  protected onLoad(): unknown {
    return { logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'trace', target: 'Empty' }] } };
  }
}

class Counting extends StompQueueClient {
  public built = 0;

  protected override createClient(config: Stomp.StompConfig): Stomp.Client {
    this.built++;
    return super.createClient(config);
  }
}

DI.register(QuietConf).as(Configuration);
await DI.resolve(Configuration);

const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
await new Promise<void>((resolve) => server.once('listening', () => resolve()));
const address = server.address();
if (address === null || typeof address === 'string' || address.address !== '127.0.0.1') throw new Error('the listener is not on 127.0.0.1');
server.on('connection', (socket) => {
  socket.on('message', (data: Buffer) => {
    const frame = data.toString();
    if (frame.startsWith('CONNECT')) socket.send('CONNECTED\nversion:1.2\n\n\0');
    const receipt = /^receipt:(.*)$/m.exec(frame)?.[1];
    if (frame.startsWith('DISCONNECT') && receipt !== undefined) socket.send(`RECEIPT\nreceipt-id:${receipt}\n\n\0`);
  });
});

const client = new Counting(
  connectionOptions({
    name: 'second-resolve-child',
    host: `ws://127.0.0.1:${address.port}/stomp`,
    login: 'made-up-user',
    password: 'made-up-passcode',
    reconnectDelay: 50,
    connectionTimeout: 10000,
    heartbeatIncoming: 0,
    heartbeatOutgoing: 0,
  }),
);
const quiet = (): void => undefined;
// @Logger injection does not run for a direct `new`.
Object.defineProperty(client, 'Log', { configurable: true, value: { trace: quiet, debug: quiet, info: quiet, success: quiet, warn: quiet, error: quiet, fatal: quiet, security: quiet } });

await client.resolve();
await client.resolve();
await client.dispose();

for (const socket of server.clients) socket.terminate();
await new Promise<void>((resolve) => server.close(() => resolve()));
const closedAt = Date.now();
// the parent's end bound counts from this line, so the child's start-up does not count against it
process.stdout.write('CHILD-MARK\n');
process.on('exit', () => {
  process.stdout.write(`${JSON.stringify({ built: client.built, afterCloseMs: Date.now() - closedAt })}\n`);
});
