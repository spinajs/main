import 'mocha';
import { expect } from 'chai';
import { createHook } from 'node:async_hooks';
import { spawn } from 'node:child_process';
import { createServer, Socket } from 'node:net';
import { fileURLToPath } from 'node:url';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { UnexpectedServerError } from '@spinajs/exceptions';
import { IQueueConnectionOptions } from '@spinajs/queue';
import Stomp from '@stomp/stompjs';
import { WebSocketServer } from 'ws';

import { StompQueueClient } from '../src/connection.js';
import { connectionOptions } from './support/connection.js';

const NAME = 'stomp-resolve-after-dispose';
const DISPOSED = `Queue connection ${NAME} is disposed`;
const DISPOSED_BEFORE_CONNECT = `Queue connection ${NAME} was disposed before it connected`;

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

function options(port: number): IQueueConnectionOptions {
  return connectionOptions({
    name: NAME,
    host: `ws://127.0.0.1:${port}/stomp`,
    login: 'made-up-user',
    password: 'made-up-passcode',
    reconnectDelay: 50,
    connectionTimeout: 1000,
    heartbeatIncoming: 0,
    heartbeatOutgoing: 0,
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

/** Timers created while it is enabled and neither fired nor cleared yet. */
function trackTimers(): { open: () => Promise<number>; stop: () => void } {
  const ids = new Set<number>();
  const hook = createHook({
    init: (id, type) => {
      if (type === 'Timeout') ids.add(id);
    },
    destroy: (id) => {
      ids.delete(id);
    },
  }).enable();
  return {
    open: async () => {
      // destroy hooks run on a later turn of the event loop
      for (let turn = 0; turn < 3; turn++) await new Promise<void>((resolve) => setImmediate(resolve));
      return ids.size;
    },
    stop: () => {
      hook.disable();
    },
  };
}

async function stompListener(): Promise<{ port: number; connections: () => number; connectFrames: () => number; close: () => Promise<void> }> {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('the listener has no port');
  if (address.address !== '127.0.0.1') throw new Error(`the listener is bound to ${address.address}, not 127.0.0.1`);
  let connections = 0;
  let connectFrames = 0;
  server.on('connection', (socket) => {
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
  return {
    port: address.port,
    connections: () => connections,
    connectFrames: () => connectFrames,
    close: async () => {
      for (const socket of server.clients) socket.terminate();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

interface IChildReport {
  outcome: string;
  connections: number;
  afterCloseMs: number;
}

function isChildReport(value: unknown): value is IChildReport {
  return typeof value === 'object' && value !== null && 'outcome' in value && typeof value.outcome === 'string' && 'connections' in value && typeof value.connections === 'number' && 'afterCloseMs' in value && typeof value.afterCloseMs === 'number';
}

// spawn -> the child's CHILD-MARK line (the broker closed after resolve()): ts-node start-up, slow under load, so generous
const CHILD_START_BOUND_MS = 120000;
// CHILD-MARK -> exit: the behaviour under test; a revived client that keeps reconnecting is killed after it
const CHILD_END_BOUND_MS = 15000;

/** Runs the fixture in a child process without --exit, with this process's loader and preloads. */
async function child(): Promise<{ report: IChildReport | undefined; stdout: string; stderr: string; code: number | null; marked: boolean }> {
  const fixture = fileURLToPath(new URL('./fixtures/resolve-after-dispose-child.ts', import.meta.url));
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
  const line = stdout.split('\n').find((text) => text.startsWith('{"outcome"'));
  const parsed: unknown = line === undefined ? undefined : JSON.parse(line);
  return { report: isChildReport(parsed) ? parsed : undefined, stdout, stderr, code, marked };
}

describe('stomp transport - resolve() after dispose() refuses', function () {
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

  it('rejects resolve() after dispose(), opening no socket and arming no timer', async () => {
    const listener = await stompListener();
    const client = new ProbeClient(options(listener.port));
    try {
      expect((await settledWithin(client.dispose(), 1000)).state).to.equal('resolved');

      const timers = trackTimers();
      const outcome = await settledWithin(client.resolve(), 2000);
      const armed = await timers.open();
      timers.stop();
      await pause(300);

      // one assertion, so a failure shows every part at once
      expect({ state: outcome.state, message: messageOf(outcome), connections: listener.connections(), connectFrames: listener.connectFrames(), clients: client.built.length, armed }).to.deep.equal({
        state: 'rejected',
        message: DISPOSED,
        connections: 0,
        connectFrames: 0,
        clients: 0,
        armed: 0,
      });
      expect(outcome.state === 'rejected' ? outcome.error : undefined).to.be.instanceOf(UnexpectedServerError);
      expect(client.Connected).to.equal(false);
      expect(unhandled).to.have.length(0);
    } finally {
      for (const built of client.built) await built.deactivate();
      await listener.close();
    }
  });

  it('rejects a second resolve() after dispose() landed while the first was pending', async () => {
    const listener = await stompListener();
    const client = new ProbeClient(options(listener.port));
    try {
      const first = settledWithin(client.resolve(), 2000);
      expect((await settledWithin(client.dispose(), 1000)).state).to.equal('resolved');
      const second = await settledWithin(client.resolve(), 2000);
      await pause(300);

      expect(messageOf(await first)).to.equal(DISPOSED_BEFORE_CONNECT);
      expect({ state: second.state, message: messageOf(second), connections: listener.connections(), clients: client.built.length }).to.deep.equal({ state: 'rejected', message: DISPOSED, connections: 0, clients: 1 });
      expect(client.Connected).to.equal(false);
      expect(unhandled).to.have.length(0);
    } finally {
      for (const built of client.built) await built.deactivate();
      await listener.close();
    }
  });

  it('rejects a resolve() called while dispose() is still closing a connecting socket', async () => {
    const sockets: Socket[] = [];
    const silent = createServer((socket) => sockets.push(socket));
    await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve));
    const address = silent.address();
    if (address === null || typeof address === 'string') throw new Error('the listener has no port');
    expect(address.address).to.equal('127.0.0.1');
    const client = new ProbeClient(options(address.port));
    try {
      const first = settledWithin(client.resolve(), 2000);
      for (let waited = 0; waited < 900 && sockets.length === 0; waited += 10) await pause(10);
      // deactivate() waits for the connecting socket to close, so dispose() is still pending here
      const disposing = settledWithin(client.dispose(), 2000);
      const second = await settledWithin(client.resolve(), 2000);
      await disposing;
      await pause(300);

      expect(messageOf(await first)).to.equal(DISPOSED_BEFORE_CONNECT);
      expect({ state: second.state, message: messageOf(second), accepted: sockets.length, clients: client.built.length }).to.deep.equal({ state: 'rejected', message: DISPOSED, accepted: 1, clients: 1 });
    } finally {
      for (const built of client.built) await built.deactivate();
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => silent.close(() => resolve()));
    }
  });

  it('control: resolve() connects as before when the client was never disposed', async () => {
    const listener = await stompListener();
    const client = new ProbeClient(options(listener.port));
    try {
      expect((await settledWithin(client.resolve(), 5000)).state).to.equal('resolved');
      expect(client.Connected).to.equal(true);
      expect(listener.connectFrames()).to.equal(1);
    } finally {
      await settledWithin(client.dispose(), 1000);
      await listener.close();
    }
  });

  it('control: a second resolve() without dispose() is not refused and returns the first client\'s outcome', async () => {
    const listener = await stompListener();
    const client = new ProbeClient(options(listener.port));
    try {
      expect((await settledWithin(client.resolve(), 5000)).state).to.equal('resolved');
      expect((await settledWithin(client.resolve(), 5000)).state).to.equal('resolved');
      expect({ connectFrames: listener.connectFrames(), clients: client.built.length }).to.deep.equal({ connectFrames: 1, clients: 1 });
    } finally {
      await settledWithin(client.dispose(), 1000);
      for (const built of client.built) await built.deactivate();
      await listener.close();
    }
  });

  it('a process without --exit ends by itself after resolve() on a disposed client', async function () {
    // the start bound plus the end bound, with room for the test's own work; on the base the revived client keeps
    // the child alive until the end bound kills it
    this.timeout(CHILD_START_BOUND_MS + CHILD_END_BOUND_MS + 15000);
    const run = await child();
    if (run.stderr.includes('TRIPWIRE')) expect(run.stderr).to.contain('TRIPWIRE real-lookups-or-outbound=0 []');

    expect(run.marked, `the child did not reach the closed broker within ${CHILD_START_BOUND_MS} ms of its start (exit code ${run.code})\n${run.stderr}`).to.equal(true);
    expect(run.code, run.stderr).to.equal(0);
    expect(run.report, run.stdout).to.deep.include({ outcome: `rejected UnexpectedServerError: Queue connection resolve-after-dispose-child is disposed`, connections: 0 });
    expect(run.report?.afterCloseMs, run.stdout).to.be.below(4000);
  });
});
