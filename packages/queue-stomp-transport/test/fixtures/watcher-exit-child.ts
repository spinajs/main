// Run as a child process WITHOUT --exit: one lifecycle path, then the process must end on its own.
// Prints one JSON line on exit: how long after dispose() resolved the process ended, and what was still open then.
import { createServer as createHttpServer, IncomingMessage } from 'node:http';
import { createServer, Socket } from 'node:net';
import { Duplex } from 'node:stream';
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

/** Answers the first websocket upgrade as a STOMP broker; every later upgrade is accepted and left hanging. */
async function halfOpenServer(): Promise<{ port: number; upgrades: () => number; drop: () => void; close: () => Promise<void> }> {
  const http = createHttpServer();
  const wss = new WebSocketServer({ noServer: true });
  const hanging: Duplex[] = [];
  let upgrades = 0;
  http.on('upgrade', (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    upgrades++;
    if (upgrades > 1) {
      hanging.push(socket);
      return;
    }
    wss.handleUpgrade(request, socket, head, (ws) => {
      ws.on('message', (data: Buffer) => {
        if (data.toString().startsWith('CONNECT')) ws.send('CONNECTED\nversion:1.2\n\n\0');
      });
    });
  });
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
  const address = http.address();
  if (address === null || typeof address === 'string' || address.address !== '127.0.0.1') throw new Error('the listener is not on 127.0.0.1');
  return {
    port: address.port,
    upgrades: () => upgrades,
    drop: () => {
      for (const ws of wss.clients) ws.terminate();
    },
    close: async () => {
      for (const ws of wss.clients) ws.terminate();
      for (const socket of hanging) socket.destroy();
      http.closeAllConnections();
      await new Promise<void>((resolve) => http.close(() => resolve()));
    },
  };
}

/** An extender that stops the stompjs client itself, without dispose(). */
class StoppingClient extends StompQueueClient {
  public async stop(): Promise<void> {
    await this.Client.deactivate();
  }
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
const halfOpen = shape === 'deactivated' ? await halfOpenServer() : undefined;
const port = stomp?.port ?? silent?.port ?? halfOpen?.port ?? (await closedPort());
const transport =
  shape === 'factory-throws'
    ? {
        webSocketFactory: (): Stomp.IStompSocket => {
          throw new Error('the socket pool is closed');
        },
      }
    : {};

const client = new StoppingClient(
  connectionOptions({
    name: 'watcher-child',
    host: `ws://127.0.0.1:${port}/stomp`,
    login: 'made-up-user',
    password: 'made-up-passcode',
    reconnectDelay: 50,
    connectionTimeout: 10000,
    heartbeatIncoming: 0,
    heartbeatOutgoing: 0,
    options: transport,
  }),
);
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
} else if (shape === 'deactivated') {
  await resolving;
  halfOpen?.drop();
  for (let waited = 0; waited < 5000 && halfOpen !== undefined && halfOpen.upgrades() < 2; waited += 10) await pause(10);
} else {
  await resolving;
}

// 'deactivated': nothing settles or disposes, so only an unref'd watcher lets the process end
await (shape === 'deactivated' ? client.stop() : client.dispose());
await silent?.close();
await halfOpen?.close();
const disposedAt = Date.now();
// the parent's end bound counts from this line, so the child's start-up does not count against it
process.stdout.write('CHILD-MARK\n');
const left = openResources();
process.on('exit', () => {
  process.stdout.write(`${JSON.stringify({ shape, outcome, afterDisposeMs: Date.now() - disposedAt, left })}\n`);
});
