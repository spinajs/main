import 'mocha';
import { expect } from 'chai';
import { spawn } from 'node:child_process';
import { createServer as createHttpServer, IncomingMessage } from 'node:http';
import { createServer, Socket } from 'node:net';
import { Duplex } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { UnexpectedServerError } from '@spinajs/exceptions';
import { IQueueConnectionOptions } from '@spinajs/queue';
import Stomp from '@stomp/stompjs';
import { WebSocketServer } from 'ws';

import { StompQueueClient } from '../src/connection.js';
import { connectionOptions } from './support/connection.js';

const RECONNECT_DELAY = 50;
const WATCH = 300;
const NAME = 'stomp-watcher';

type Call = [level: string, ...args: unknown[]];

class ProbeClient extends StompQueueClient {
  declare protected ConnectWatcher: ReturnType<typeof setTimeout> | undefined;

  public readonly calls: Call[] = [];

  public configuredTimeout: number | undefined;

  public forcedDisconnects = 0;

  constructor(options: IQueueConnectionOptions) {
    super(options);
    const at =
      (level: string) =>
      (...args: unknown[]): void => {
        this.calls.push([level, ...args]);
      };
    // @Logger injection does not run for a direct `new`.
    Object.defineProperty(this, 'Log', {
      configurable: true,
      value: { trace: at('trace'), debug: at('debug'), info: at('info'), success: at('success'), warn: at('warn'), error: at('error'), fatal: at('fatal'), security: at('security') },
    });
  }

  public get stomp(): Stomp.Client | undefined {
    return this.Client;
  }

  public get watcher(): ReturnType<typeof setTimeout> | undefined {
    return this.ConnectWatcher;
  }

  public logged(level: string, start: string): Call[] {
    return this.calls.filter(([at, first, template]) => at === level && ((typeof template === 'string' && template.startsWith(start)) || (typeof first === 'string' && first.startsWith(start))));
  }

  protected override createClient(config: Stomp.StompConfig): Stomp.Client {
    this.configuredTimeout = config.connectionTimeout;
    const client = super.createClient(config);
    const force = client.forceDisconnect.bind(client);
    client.forceDisconnect = () => {
      this.forcedDisconnects++;
      force();
    };
    return client;
  }
}

class QuietConf extends FrameworkConfiguration {
  protected onLoad(): unknown {
    return { logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'trace', target: 'Empty' }] } };
  }
}

function options(port: number, connectionTimeout = WATCH): IQueueConnectionOptions {
  return connectionOptions({
    name: NAME,
    host: `ws://127.0.0.1:${port}/stomp`,
    login: 'made-up-user',
    password: 'made-up-passcode',
    reconnectDelay: RECONNECT_DELAY,
    connectionTimeout,
    heartbeatIncoming: 0,
    heartbeatOutgoing: 0,
  });
}

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function until(done: () => boolean, ms = 5000): Promise<void> {
  for (let waited = 0; waited < ms && !done(); waited += 10) await pause(10);
}

type Outcome = { state: 'resolved' } | { state: 'rejected'; error: unknown } | { state: 'pending' };

async function settledWithin(promise: Promise<void>, ms: number): Promise<Outcome> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const pending = new Promise<Outcome>((resolve) => {
    timer = setTimeout(() => resolve({ state: 'pending' }), ms);
  });
  try {
    return await Promise.race([promise.then((): Outcome => ({ state: 'resolved' }), (error: unknown): Outcome => ({ state: 'rejected', error })), pending]);
  } finally {
    clearTimeout(timer);
  }
}

const messageOf = (outcome: Outcome): string => (outcome.state === 'rejected' && outcome.error instanceof Error ? outcome.error.message : `not rejected: ${outcome.state}`);

function bound(address: ReturnType<ReturnType<typeof createServer>['address']>): number {
  if (address === null || typeof address === 'string') throw new Error('the listener has no port');
  if (address.address !== '127.0.0.1') throw new Error(`the listener is bound to ${address.address}, not 127.0.0.1`);
  return address.port;
}

/** Accepts TCP and never answers the websocket upgrade. */
async function silentServer(): Promise<{ port: number; accepted: () => number; close: () => Promise<void> }> {
  const sockets: Socket[] = [];
  const server = createServer((socket) => sockets.push(socket));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    port: bound(server.address()),
    accepted: () => sockets.length,
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

/**
 * Answers the first `answered` websocket upgrades as a STOMP broker; every later upgrade is accepted over TCP and left
 * hanging, as a half-open broker does. `drop()` ends the live sessions.
 */
async function halfOpenAfter(answered: number): Promise<{ port: number; upgrades: () => number; connected: () => number; drop: () => void; close: () => Promise<void> }> {
  const http = createHttpServer();
  const wss = new WebSocketServer({ noServer: true });
  const hanging: Duplex[] = [];
  let upgrades = 0;
  let connected = 0;
  http.on('upgrade', (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    upgrades++;
    if (upgrades > answered) {
      hanging.push(socket);
      return;
    }
    wss.handleUpgrade(request, socket, head, (ws) => {
      ws.on('message', (data: Buffer) => {
        if (data.toString().startsWith('CONNECT')) {
          connected++;
          ws.send('CONNECTED\nversion:1.2\n\n\0');
        }
      });
    });
  });
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
  return {
    port: bound(http.address()),
    upgrades: () => upgrades,
    connected: () => connected,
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

async function closedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = bound(server.address());
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

interface IChildReport {
  outcome: string;
  afterDisposeMs: number;
}

function isChildReport(value: unknown): value is IChildReport {
  return typeof value === 'object' && value !== null && 'outcome' in value && typeof value.outcome === 'string' && 'afterDisposeMs' in value && typeof value.afterDisposeMs === 'number';
}

// spawn -> the child's CHILD-MARK line (its dispose() returned): ts-node start-up, slow under load, so generous
const CHILD_START_BOUND_MS = 120000;
// CHILD-MARK -> exit: the behaviour under test; a child that has not ended by itself by then is killed
const CHILD_END_BOUND_MS = 15000;

/** Runs one lifecycle path in a child process without --exit, with this process's loader and preloads. */
async function child(shape: string): Promise<{ report: IChildReport | undefined; stdout: string; stderr: string; code: number | null; marked: boolean }> {
  const fixture = fileURLToPath(new URL('./fixtures/watcher-exit-child.ts', import.meta.url));
  const proc = spawn(process.execPath, [...process.execArgv, fixture, shape], { cwd: process.cwd(), env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  let marked = false;
  let killer = setTimeout(() => proc.kill(), CHILD_START_BOUND_MS);
  proc.stdout.on('data', (chunk: Buffer) => {
    stdout += chunk.toString();
    if (marked || !stdout.includes('CHILD-MARK')) return;
    marked = true;
    clearTimeout(killer);
    killer = setTimeout(() => proc.kill(), CHILD_END_BOUND_MS);
  });
  proc.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
  const code = await new Promise<number | null>((resolve) => proc.on('close', (exit) => resolve(exit)));
  clearTimeout(killer);
  const line = stdout.split('\n').find((text) => text.startsWith('{"shape"'));
  const parsed: unknown = line === undefined ? undefined : JSON.parse(line);
  return { report: isChildReport(parsed) ? parsed : undefined, stdout, stderr, code, marked };
}

describe('stomp transport - the transport watches the connect itself', function () {
  this.timeout(15000);

  let unhandled: unknown[] = [];
  let savedListeners: NodeJS.UnhandledRejectionListener[] = [];
  const record = (reason: unknown): void => {
    unhandled.push(reason);
  };

  beforeEach(async () => {
    DI.clearCache();
    DI.register(QuietConf).as(Configuration);
    await DI.resolve(Configuration);

    unhandled = [];
    savedListeners = process.listeners('unhandledRejection');
    process.removeAllListeners('unhandledRejection');
    process.on('unhandledRejection', record);
  });

  afterEach(() => {
    process.removeListener('unhandledRejection', record);
    for (const listener of savedListeners) process.on('unhandledRejection', listener);
  });

  it('times out a first connect whose handshake never completes after connectionTimeout, with the same rejection and log as before', async () => {
    const silent = await silentServer();
    const client = new ProbeClient(options(silent.port));
    try {
      const started = Date.now();
      const outcome = await settledWithin(client.resolve(), 5000);
      const took = Date.now() - started;

      expect(outcome.state).to.equal('rejected');
      expect(outcome.state === 'rejected' ? outcome.error : undefined).to.be.instanceOf(UnexpectedServerError);
      expect(messageOf(outcome)).to.equal(`Cannot connect to queue server at ws://127.0.0.1:${silent.port}/stomp, websocket error: WebSocket was closed before the connection was established ( connection timeout - the websocket handshake never completed, check url / network path to the broker )`);
      expect(took).to.be.within(WATCH - 50, WATCH + 1500);
      expect(client.logged('trace', `Connection not established in ${WATCH}ms, closing socket`)).to.have.length(1);
      expect(client.logged('error', 'Websocket error')).to.have.length(1);
      expect(client.watcher).to.equal(undefined);
      expect(unhandled).to.have.length(0);
    } finally {
      await settledWithin(client.dispose(), 1000);
      await silent.close();
    }
  });

  it('times out after the connectionTimeout of the client a createClient() override returns', async () => {
    class OwnTimeout extends ProbeClient {
      protected override createClient(config: Stomp.StompConfig): Stomp.Client {
        const client = super.createClient(config);
        client.connectionTimeout = 2 * WATCH;
        return client;
      }
    }
    const silent = await silentServer();
    const client = new OwnTimeout(options(silent.port));
    try {
      const started = Date.now();
      const outcome = await settledWithin(client.resolve(), 5000);
      const took = Date.now() - started;

      expect(outcome.state).to.equal('rejected');
      expect(took).to.be.within(2 * WATCH - 50, 2 * WATCH + 1500);
      expect(client.logged('trace', `Connection not established in ${2 * WATCH}ms, closing socket`)).to.have.length(1);
    } finally {
      await settledWithin(client.dispose(), 1000);
      await silent.close();
    }
  });

  it('arms its own unref-ed watcher while the socket is connecting, hands createClient() the configured value and zeroes stompjs', async () => {
    const silent = await silentServer();
    const client = new ProbeClient(options(silent.port, 10000));
    try {
      const resolving = settledWithin(client.resolve(), 5000);
      await until(() => silent.accepted() === 1);

      expect(client.configuredTimeout).to.equal(10000);
      expect(client.stomp?.connectionTimeout).to.equal(0);
      expect(client.watcher?.hasRef()).to.equal(false);

      expect((await settledWithin(client.dispose(), 1000)).state).to.equal('resolved');
      expect(client.watcher).to.equal(undefined);
      expect((await resolving).state).to.equal('rejected');
    } finally {
      await silent.close();
    }
  });

  it('clears the watcher when a first connect fails', async () => {
    const client = new ProbeClient(options(await closedPort()));
    try {
      expect((await settledWithin(client.resolve(), 5000)).state).to.equal('rejected');
      expect(client.watcher).to.equal(undefined);
    } finally {
      await settledWithin(client.dispose(), 1000);
    }
  });

  it('clears the watcher on every connect, and no late disconnect or log follows a reconnect', async () => {
    const broker = await halfOpenAfter(2);
    const client = new ProbeClient(options(broker.port));
    try {
      expect((await settledWithin(client.resolve(), 5000)).state).to.equal('resolved');
      expect(client.watcher).to.equal(undefined);

      broker.drop();
      await until(() => broker.connected() === 2 && client.Connected);
      expect(client.watcher).to.equal(undefined);
      const errorsBefore = client.calls.filter(([level]) => level === 'error').length;
      await pause(WATCH + 200);

      expect(client.Connected).to.equal(true);
      expect(broker.upgrades()).to.equal(2);
      expect(client.forcedDisconnects).to.equal(0);
      expect(client.calls.filter(([level]) => level === 'error')).to.have.length(errorsBefore);
      expect(unhandled).to.have.length(0);
    } finally {
      await settledWithin(client.dispose(), 1000);
      await broker.close();
    }
  });

  it('force-disconnects a reconnect whose handshake never completes, and reconnects again', async () => {
    const broker = await halfOpenAfter(1);
    const client = new ProbeClient(options(broker.port));
    try {
      expect((await settledWithin(client.resolve(), 5000)).state).to.equal('resolved');

      broker.drop();
      // upgrade 1 was answered; every later one hangs until the watcher closes it and stompjs dials again
      await until(() => broker.upgrades() >= 4, 3000);

      expect(broker.upgrades()).to.be.at.least(4);
      expect(client.forcedDisconnects).to.be.at.least(2);
      expect(unhandled).to.have.length(0);
    } finally {
      await settledWithin(client.dispose(), 1000);
      await broker.close();
    }
  });

  it('clears the watcher in dispose() during a reconnect loop', async () => {
    const broker = await halfOpenAfter(1);
    const client = new ProbeClient(options(broker.port, 10000));
    try {
      expect((await settledWithin(client.resolve(), 5000)).state).to.equal('resolved');
      broker.drop();
      await until(() => broker.upgrades() === 2);
      expect(client.watcher).to.not.equal(undefined);

      expect((await settledWithin(client.dispose(), 1000)).state).to.equal('resolved');
      expect(client.watcher).to.equal(undefined);
    } finally {
      await broker.close();
    }
  });

  it('does nothing when the watcher expires after the client was deactivated outside dispose()', async () => {
    const broker = await halfOpenAfter(1);
    const client = new ProbeClient(options(broker.port));
    try {
      expect((await settledWithin(client.resolve(), 5000)).state).to.equal('resolved');
      broker.drop();
      await until(() => broker.upgrades() === 2);
      // an extender that stops the client itself: nothing settles or disposes, so the watcher stays armed
      await client.stomp?.deactivate();
      const tracesBefore = client.logged('trace', 'Connection not established').length;
      await pause(WATCH + 200);

      expect(client.forcedDisconnects).to.equal(0);
      expect(client.logged('trace', 'Connection not established')).to.have.length(tracesBefore);
    } finally {
      await settledWithin(client.dispose(), 1000);
      await broker.close();
    }
  });

  describe('a process without --exit ends at once after dispose()', function () {
    // the start bound plus the end bound, with room for the test's own work
    this.timeout(CHILD_START_BOUND_MS + CHILD_END_BOUND_MS + 15000);

    // connectionTimeout is 10000 in the child; 4 s leaves room for a loaded machine
    const BOUND = 4000;

    for (const [shape, outcome] of [
      ['factory-throws', 'rejected InvalidArgument'],
      ['refused', 'rejected UnexpectedServerError'],
      ['reconnect-loop', 'resolved'],
      ['connecting', 'rejected UnexpectedServerError'],
      // stopped by deactivate() and not disposed: the watcher stays armed, and only unref() lets the process end
      ['deactivated', 'resolved'],
    ] as const) {
      it(`${shape}: ends within ${BOUND} ms of dispose() or deactivate()`, async () => {
        const run = await child(shape);
        if (run.stderr.includes('TRIPWIRE')) expect(run.stderr).to.contain('TRIPWIRE real-lookups-or-outbound=0 []');

        expect(run.marked, `the child did not reach dispose() within ${CHILD_START_BOUND_MS} ms of its start (exit code ${run.code})\n${run.stderr}`).to.equal(true);
        expect(run.code, run.stderr).to.equal(0);
        expect(run.report?.outcome, run.stdout).to.equal(outcome);
        expect(run.report?.afterDisposeMs, run.stdout).to.be.below(BOUND);
      });
    }
  });
});
