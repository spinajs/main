// Run as a child process WITHOUT --exit: one lifecycle path, then the process must end on its own.
// Prints one JSON line on exit: how long after dispose() resolved the process ended, and what was still open then.
import { createServer, Socket } from 'node:net';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import Stomp from '@stomp/stompjs';
import { WebSocketServer } from 'ws';

import { StompQueueClient } from '../../src/connection.js';

class QuietConf extends FrameworkConfiguration {
  protected onLoad(): unknown {
    return { logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'trace', target: 'Empty' }] } };
  }
}

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const openResources = (): unknown => {
  const read: unknown = Reflect.get(process, 'getActiveResourcesInfo');
  return typeof read === 'function' ? Reflect.apply(read, process, []) : 'unavailable';
};

async function stompServer(): Promise<{ port: number; close: () => Promise<void> }> {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  const address = server.address();
  if (address === null || typeof address === 'string' || address.address !== '127.0.0.1') throw new Error('the listener is not on 127.0.0.1');
  server.on('connection', (socket) => {
    socket.on('message', (data: Buffer) => {
      const frame = data.toString();
      if (frame.startsWith('CONNECT')) socket.send('CONNECTED\nversion:1.2\n\n\0');
    });
  });
  return {
    port: address.port,
    close: async () => {
      for (const socket of server.clients) socket.terminate();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

/** Accepts TCP and never answers the websocket upgrade. */
async function silentServer(): Promise<{ port: number; accepted: () => number; close: () => Promise<void> }> {
  const sockets: Socket[] = [];
  const server = createServer((socket) => sockets.push(socket));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string' || address.address !== '127.0.0.1') throw new Error('the listener is not on 127.0.0.1');
  return {
    port: address.port,
    accepted: () => sockets.length,
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

async function closedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  if (address === null || typeof address === 'string' || address.address !== '127.0.0.1') throw new Error('the listener is not on 127.0.0.1');
  return address.port;
}

const shape = process.argv[2];
DI.register(QuietConf).as(Configuration);
await DI.resolve(Configuration);

const stomp = shape === 'reconnect-loop' ? await stompServer() : undefined;
const silent = shape === 'connecting' ? await silentServer() : undefined;
const port = stomp?.port ?? silent?.port ?? (await closedPort());
const transport =
  shape === 'factory-throws'
    ? {
        webSocketFactory: (): Stomp.IStompSocket => {
          throw new Error('the socket pool is closed');
        },
      }
    : {};

const client = new StompQueueClient({
  name: 'watcher-child',
  service: 'StompQueueClient',
  host: `ws://127.0.0.1:${port}/stomp`,
  login: 'made-up-user',
  password: 'made-up-passcode',
  reconnectDelay: 50,
  connectionTimeout: 10000,
  heartbeatIncoming: 0,
  heartbeatOutgoing: 0,
  options: transport,
});
const quiet = (): void => undefined;
// @Logger injection does not run for a direct `new`.
Object.defineProperty(client, 'Log', { configurable: true, value: { trace: quiet, debug: quiet, info: quiet, success: quiet, warn: quiet, error: quiet, fatal: quiet, security: quiet } });

let outcome = 'pending';
const resolving = client.resolve().then(
  () => {
    outcome = 'resolved';
  },
  (err: unknown) => {
    outcome = `rejected ${err instanceof Error ? err.constructor.name : typeof err}`;
  },
);

if (shape === 'reconnect-loop') {
  await resolving;
  await stomp?.close();
  // stompjs now reconnects every 50 ms against a closed port
  await pause(200);
} else if (shape === 'connecting') {
  for (let waited = 0; waited < 5000 && silent !== undefined && silent.accepted() === 0; waited += 10) await pause(10);
} else {
  await resolving;
}

await client.dispose();
await silent?.close();
const disposedAt = Date.now();
const left = openResources();
process.on('exit', () => {
  process.stdout.write(`${JSON.stringify({ shape, outcome, afterDisposeMs: Date.now() - disposedAt, left })}\n`);
});
