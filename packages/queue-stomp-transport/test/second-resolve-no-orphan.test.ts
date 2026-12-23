import 'mocha';
import { expect } from 'chai';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { IQueueConnectionOptions } from '@spinajs/queue';
import Stomp from '@stomp/stompjs';
import WebSocket, { WebSocketServer } from 'ws';

import { StompQueueClient } from '../src/connection.js';
import { connectionOptions } from './support/connection.js';

const NAME = 'stomp-second-resolve';

type Call = [level: string, ...args: unknown[]];

class ProbeClient extends StompQueueClient {
  public readonly calls: Call[] = [];

  public readonly built: Stomp.Client[] = [];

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

  protected override createClient(config: Stomp.StompConfig): Stomp.Client {
    const client = super.createClient(config);
    this.built.push(client);
    return client;
  }
}

class QuietConf extends FrameworkConfiguration {
  protected onLoad(): unknown {
    return { logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'trace', target: 'Empty' }] } };
  }
}

function options(port: number, transport: Record<string, unknown> = {}): IQueueConnectionOptions {
  return connectionOptions({
    name: NAME,
    host: `ws://127.0.0.1:${port}/stomp`,
    login: 'made-up-user',
    password: 'made-up-passcode',
    reconnectDelay: 50,
    connectionTimeout: 1000,
    heartbeatIncoming: 0,
    heartbeatOutgoing: 0,
    options: transport,
  });
}

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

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

/** A 127.0.0.1 port that refuses connections until `open()` starts a STOMP broker on it. */
async function broker(): Promise<{ port: number; open: () => Promise<void>; connections: () => number; connectFrames: () => number; close: () => Promise<void> }> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const address = probe.address();
  if (address === null || typeof address === 'string') throw new Error('the listener has no port');
  if (address.address !== '127.0.0.1') throw new Error(`the listener is bound to ${address.address}, not 127.0.0.1`);
  const port = address.port;
  await new Promise<void>((resolve) => probe.close(() => resolve()));

  let server: WebSocketServer | undefined;
  let connections = 0;
  let connectFrames = 0;
  return {
    port,
    open: async () => {
      const opened = new WebSocketServer({ host: '127.0.0.1', port });
      await new Promise<void>((resolve) => opened.once('listening', () => resolve()));
      const bound = opened.address();
      if (bound === null || typeof bound === 'string' || bound.address !== '127.0.0.1') throw new Error('the broker is not on 127.0.0.1');
      opened.on('connection', (socket) => {
        connections++;
        socket.on('message', (data: Buffer) => {
          const frame = data.toString();
          if (frame.startsWith('CONNECT')) {
            connectFrames++;
            socket.send('CONNECTED\nversion:1.2\n\n\0');
          }
          const receipt = /^receipt:(.*)$/m.exec(frame)?.[1];
          if (frame.startsWith('DISCONNECT') && receipt !== undefined) socket.send(`RECEIPT\nreceipt-id:${receipt}\n\n\0`);
        });
      });
      server = opened;
    },
    connections: () => connections,
    connectFrames: () => connectFrames,
    close: async () => {
      const closing = server;
      server = undefined;
      if (closing === undefined) return;
      for (const socket of closing.clients) socket.terminate();
      await new Promise<void>((resolve) => closing.close(() => resolve()));
    },
  };
}

async function stopAll(client: ProbeClient): Promise<void> {
  await settledWithin(client.dispose(), 1000);
  // a client a second resolve() built on the base is not reached by dispose()
  for (const built of client.built) await built.deactivate();
}

interface IChildReport {
  built: number;
  afterCloseMs: number;
}

function isChildReport(value: unknown): value is IChildReport {
  return typeof value === 'object' && value !== null && 'built' in value && typeof value.built === 'number' && 'afterCloseMs' in value && typeof value.afterCloseMs === 'number';
}

// spawn -> the child's CHILD-MARK line (the broker closed after dispose()): ts-node start-up, slow under load, so generous
const CHILD_START_BOUND_MS = 120000;
// CHILD-MARK -> exit: the behaviour under test; an orphaned client that keeps reconnecting is killed after it
const CHILD_END_BOUND_MS = 15000;

/** Runs the fixture in a child process without --exit, with this process's loader and preloads. */
async function child(): Promise<{ report: IChildReport | undefined; stdout: string; stderr: string; code: number | null; marked: boolean }> {
  const fixture = fileURLToPath(new URL('./fixtures/second-resolve-child.ts', import.meta.url));
  const proc = spawn(process.execPath, [...process.execArgv, fixture], { cwd: process.cwd(), env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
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
  const line = stdout.split('\n').find((text) => text.startsWith('{"built"'));
  const parsed: unknown = line === undefined ? undefined : JSON.parse(line);
  return { report: isChildReport(parsed) ? parsed : undefined, stdout, stderr, code, marked };
}

describe('stomp transport - a second resolve() returns the first outcome', function () {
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

  it('a second resolve() after the first connected builds no client and resolves', async () => {
    const stomp = await broker();
    await stomp.open();
    const client = new ProbeClient(options(stomp.port));
    try {
      expect((await settledWithin(client.resolve(), 5000)).state).to.equal('resolved');
      const second = await settledWithin(client.resolve(), 5000);
      await pause(200);

      // one assertion, so a failure shows every part at once
      expect({ state: second.state, clients: client.built.length, connections: stomp.connections(), connectFrames: stomp.connectFrames() }).to.deep.equal({ state: 'resolved', clients: 1, connections: 1, connectFrames: 1 });
      expect(client.Connected).to.equal(true);
    } finally {
      await stopAll(client);
      await stomp.close();
    }
  });

  it('two concurrent resolve() calls share one client and one CONNECT', async () => {
    const stomp = await broker();
    await stomp.open();
    const client = new ProbeClient(options(stomp.port));
    try {
      const [first, second] = await Promise.all([settledWithin(client.resolve(), 5000), settledWithin(client.resolve(), 5000)]);
      await pause(200);

      expect({ first: first.state, second: second.state, clients: client.built.length, connectFrames: stomp.connectFrames() }).to.deep.equal({ first: 'resolved', second: 'resolved', clients: 1, connectFrames: 1 });
    } finally {
      await stopAll(client);
      await stomp.close();
    }
  });

  it('two concurrent resolve() calls against a refused port share one client and get the same rejection', async () => {
    const stomp = await broker();
    const client = new ProbeClient(options(stomp.port));
    try {
      const [first, second] = await Promise.all([settledWithin(client.resolve(), 5000), settledWithin(client.resolve(), 5000)]);

      expect(first.state).to.equal('rejected');
      expect({ second: second.state, sameMessage: messageOf(second) === messageOf(first), clients: client.built.length }).to.deep.equal({ second: 'rejected', sameMessage: true, clients: 1 });
      expect(messageOf(first)).to.contain(`Cannot connect to queue server at ws://127.0.0.1:${stomp.port}/stomp, websocket error`);
    } finally {
      await stopAll(client);
    }
  });

  it('a resolve() while the client reconnects after a lost connection builds no client and resolves', async () => {
    const stomp = await broker();
    await stomp.open();
    const client = new ProbeClient(options(stomp.port));
    try {
      expect((await settledWithin(client.resolve(), 5000)).state).to.equal('resolved');
      // the broker is gone: the transport reconnects with backoff against a refused port, deactivating stompjs between attempts
      await stomp.close();
      await pause(200);
      const second = await settledWithin(client.resolve(), 2000);

      expect({ state: second.state, clients: client.built.length }).to.deep.equal({ state: 'resolved', clients: 1 });
      expect(unhandled).to.have.length(0);
    } finally {
      await stopAll(client);
    }
  });

  const failures: Array<[what: string, transport: (port: number) => Record<string, unknown>, openFirst: boolean]> = [
    ['the first connect was refused', () => ({}), false],
    [
      'options.beforeConnect threw',
      () => {
        let calls = 0;
        return {
          beforeConnect: () => {
            calls++;
            if (calls === 1) throw new Error('the token service is down');
          },
        };
      },
      true,
    ],
    [
      'the websocket factory threw',
      (port) => {
        let calls = 0;
        return {
          webSocketFactory: () => {
            calls++;
            if (calls === 1) throw new Error('the socket pool is closed');
            return new WebSocket(`ws://127.0.0.1:${port}/stomp`, Stomp.Versions.default.protocolVersions());
          },
        };
      },
      true,
    ],
  ];

  for (const [what, transport, openFirst] of failures) {
    it(`control: a retry after ${what} builds a new client and connects; the failed client stays inactive`, async () => {
      const stomp = await broker();
      if (openFirst) await stomp.open();
      const client = new ProbeClient(options(stomp.port, transport(stomp.port)));
      try {
        expect((await settledWithin(client.resolve(), 5000)).state).to.equal('rejected');
        if (!openFirst) await stomp.open();
        const retry = await settledWithin(client.resolve(), 5000);

        expect({ state: retry.state, clients: client.built.length, active: client.built.map((built) => built.active), connectFrames: stomp.connectFrames() }).to.deep.equal({
          state: 'resolved',
          clients: 2,
          active: [false, true],
          connectFrames: 1,
        });
        expect(client.calls.filter(([level, , template]) => level === 'warn' && typeof template === 'string' && template.startsWith('Reconnect attempt'))).to.have.length(0);
      } finally {
        await stopAll(client);
        await stomp.close();
      }
    });
  }

  it('control: a retry made as the broker refuses the first CONNECT builds a new client while the old one is still closing', async () => {
    const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await new Promise<void>((resolve) => server.once('listening', () => resolve()));
    const address = server.address();
    if (address === null || typeof address === 'string') throw new Error('the listener has no port');
    expect(address.address).to.equal('127.0.0.1');
    let connections = 0;
    let connectFrames = 0;
    server.on('connection', (socket) => {
      const refuse = ++connections === 1;
      socket.on('message', (data: Buffer) => {
        const frame = data.toString();
        // dispose() of the connected retry client waits for this receipt
        const receipt = /^receipt:(.*)$/m.exec(frame)?.[1];
        if (frame.startsWith('DISCONNECT') && receipt !== undefined) socket.send(`RECEIPT\nreceipt-id:${receipt}\n\n\0`);
        if (!frame.startsWith('CONNECT')) return;
        connectFrames++;
        // a refused login: the broker answers with an ERROR frame and leaves closing the socket to the client
        socket.send(refuse ? 'ERROR\nmessage:login refused\n\n\0' : 'CONNECTED\nversion:1.2\n\n\0');
      });
    });
    const client = new ProbeClient(options(address.port));
    try {
      let stateAtRetry = '';
      let retry: Promise<string> = Promise.resolve('not called');
      const first = await client.resolve().then(
        () => 'resolved',
        () => {
          stateAtRetry = Stomp.ActivationState[client.built[0].state];
          retry = client.resolve().then(
            () => 'resolved',
            () => 'rejected',
          );
          return 'rejected';
        },
      );

      expect({ first, stateAtRetry, second: await retry, connectFrames, clients: client.built.length }).to.deep.equal({ first: 'rejected', stateAtRetry: 'DEACTIVATING', second: 'resolved', connectFrames: 2, clients: 2 });
      expect(client.calls.filter(([level, , template]) => level === 'warn' && typeof template === 'string' && template.startsWith('Reconnect attempt'))).to.have.length(0);
    } finally {
      await client.dispose();
      for (const built of client.built) await built.deactivate();
      for (const socket of server.clients) socket.terminate();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('control: resolve() after dispose() is still refused', async () => {
    const stomp = await broker();
    await stomp.open();
    const client = new ProbeClient(options(stomp.port));
    try {
      expect((await settledWithin(client.resolve(), 5000)).state).to.equal('resolved');
      expect((await settledWithin(client.dispose(), 1000)).state).to.equal('resolved');
      const again = await settledWithin(client.resolve(), 2000);

      expect({ state: again.state, message: messageOf(again), clients: client.built.length }).to.deep.equal({ state: 'rejected', message: `Queue connection ${NAME} is disposed`, clients: 1 });
    } finally {
      await stopAll(client);
      await stomp.close();
    }
  });

  it('a process without --exit ends by itself after resolve() twice and dispose()', async function () {
    // the start bound plus the end bound, with room for the test's own work; on the base the orphaned client keeps
    // the child alive until the end bound kills it
    this.timeout(CHILD_START_BOUND_MS + CHILD_END_BOUND_MS + 15000);
    const run = await child();
    if (run.stderr.includes('TRIPWIRE')) expect(run.stderr).to.contain('TRIPWIRE real-lookups-or-outbound=0 []');

    expect(run.marked, `the child did not reach the closed broker within ${CHILD_START_BOUND_MS} ms of its start (exit code ${run.code})\n${run.stderr}`).to.equal(true);
    expect(run.code, run.stderr).to.equal(0);
    expect(run.report?.built, run.stdout).to.equal(1);
    expect(run.report?.afterCloseMs, run.stdout).to.be.below(4000);
  });
});
