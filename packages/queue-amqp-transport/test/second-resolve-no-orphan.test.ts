import 'mocha';
import { expect } from 'chai';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { IQueueConnectionOptions } from '@spinajs/queue';

import { AmqpQueueClient } from '../src/connection.js';
import { clientOptions } from './support/client-options.js';

const NAME = 'amqp-second-resolve';

type Call = [level: string, ...args: unknown[]];

class ProbeClient extends AmqpQueueClient {
  public readonly calls: Call[] = [];

  constructor(options: IQueueConnectionOptions) {
    super(clientOptions(options));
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

  public get live(): boolean {
    return this.Connected;
  }

  public state(): { connected: boolean; connecting: boolean; timer: boolean } {
    return { connected: this.Connected, connecting: this.Connecting, timer: this.ReconnectTimer !== undefined };
  }
}

class QuietConf extends FrameworkConfiguration {
  protected onLoad(): unknown {
    return { logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'trace', target: 'Empty' }] } };
  }
}

/** What a fake connection recorded: its closes, the consumers started on its channels, its event handlers. */
interface IFakeModel {
  closes: number;
  consumes: number;
  handlers: Map<string, () => void>;
}

/** A channel that answers every amqplib call the transport makes; it counts `consume` on its connection. */
function fakeChannel(model: IFakeModel): unknown {
  const channel: unknown = new Proxy(
    {},
    {
      get: (_target, property) => {
        if (property === 'then') return undefined;
        if (property === 'on') return () => channel;
        return (...args: unknown[]) => {
          if (property === 'assertQueue') return Promise.resolve({ queue: typeof args[0] === 'string' && args[0] !== '' ? args[0] : 'generated' });
          if (property === 'consume') {
            model.consumes++;
            return Promise.resolve({ consumerTag: `ct-${model.consumes}` });
          }
          return Promise.resolve({});
        };
      },
    },
  );
  return channel;
}

interface IFakeBroker {
  calls: () => number;
  models: IFakeModel[];
  release: () => void;
}

/**
 * Replaces createConnection on the instance, as broker-url-redacted.test.ts does: no broker, no socket. `behave(call)`
 * decides per call: 'open', 'hold' (pending until `release()`), 'refuse' (rejects), or 'channels fail' (the connection
 * opens, its first channel cannot be created).
 */
function fakeBroker(client: AmqpQueueClient, behave: (call: number) => 'open' | 'hold' | 'refuse' | 'channels fail' = () => 'open'): IFakeBroker {
  const models: IFakeModel[] = [];
  let calls = 0;
  let release: () => void = () => undefined;
  Object.defineProperty(client, 'createConnection', {
    value: () => {
      calls++;
      const how = behave(calls);
      if (how === 'refuse') return Promise.reject(new Error('connect ECONNREFUSED'));
      const model = {
        closes: 0,
        consumes: 0,
        handlers: new Map<string, () => void>(),
        on: (event: string, handler: () => void) => {
          model.handlers.set(event, handler);
          return model;
        },
        createConfirmChannel: () => (how === 'channels fail' ? Promise.reject(new Error('channel refused')) : Promise.resolve(fakeChannel(model))),
        createChannel: () => Promise.resolve(fakeChannel(model)),
        close: () => {
          model.closes++;
          return Promise.resolve();
        },
      };
      models.push(model);
      if (how !== 'hold') return Promise.resolve(model);
      return new Promise((resolve) => {
        release = () => resolve(model);
      });
    },
  });
  return { calls: () => calls, models, release: () => release() };
}

function options(extra: Partial<IQueueConnectionOptions> = {}): IQueueConnectionOptions {
  return { name: NAME, service: 'AmqpQueueClient', host: '127.0.0.1', port: 1, login: 'made-up-user', password: 'made-up-passcode', reconnectDelay: 50, ...extra };
}

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const noop = (): Promise<void> => Promise.resolve();

async function until(done: () => boolean, ms = 3000): Promise<void> {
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

interface IChildReport {
  calls: number;
  closes: number[];
  afterDisposeMs: number;
}

function isChildReport(value: unknown): value is IChildReport {
  return (
    typeof value === 'object' &&
    value !== null &&
    'calls' in value &&
    typeof value.calls === 'number' &&
    'closes' in value &&
    Array.isArray(value.closes) &&
    value.closes.every((n) => typeof n === 'number') &&
    'afterDisposeMs' in value &&
    typeof value.afterDisposeMs === 'number'
  );
}

// spawn -> the child's CHILD-MARK line (dispose() returned): ts-node start-up, slow under load, so generous
const CHILD_START_BOUND_MS = 120000;
// CHILD-MARK -> exit: the behaviour under test; an orphaned connection holds the loop as a socket would and is killed after it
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
  const line = stdout.split('\n').find((text) => text.startsWith('{"calls"'));
  const parsed: unknown = line === undefined ? undefined : JSON.parse(line);
  return { report: isChildReport(parsed) ? parsed : undefined, stdout, stderr, code, marked };
}

describe('amqp transport - a second resolve() returns the first outcome', function () {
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

  it('a second resolve() after the first connected opens no connection, and the subscription has one consumer', async () => {
    const client = new ProbeClient(options());
    const broker = fakeBroker(client);
    expect((await settledWithin(client.resolve(), 2000)).state).to.equal('resolved');
    await client.subscribe('jobs', noop);
    const second = await settledWithin(client.resolve(), 2000);
    await client.dispose();

    // one assertion, so a failure shows every part at once
    expect({ second: second.state, calls: broker.calls(), consumes: broker.models.map((model) => model.consumes), closes: broker.models.map((model) => model.closes) }).to.deep.equal({
      second: 'resolved',
      calls: 1,
      consumes: [1],
      closes: [1],
    });
    expect(unhandled).to.have.length(0);
  });

  it('two concurrent resolve() calls share one connection', async () => {
    const client = new ProbeClient(options());
    const broker = fakeBroker(client, (call) => (call === 1 ? 'hold' : 'open'));
    const first = settledWithin(client.resolve(), 2000);
    const second = settledWithin(client.resolve(), 2000);
    await pause(20);
    broker.release();
    const outcomes = [(await first).state, (await second).state];
    await client.dispose();

    expect({ outcomes, calls: broker.calls(), closes: broker.models.map((model) => model.closes) }).to.deep.equal({ outcomes: ['resolved', 'resolved'], calls: 1, closes: [1] });
  });

  it('two concurrent resolve() calls against a refused connect get the same rejection from one attempt', async () => {
    const client = new ProbeClient(options());
    const broker = fakeBroker(client, () => 'refuse');
    const [first, second] = await Promise.all([settledWithin(client.resolve(), 2000), settledWithin(client.resolve(), 2000)]);

    expect(first.state).to.equal('rejected');
    expect({ second: second.state, sameMessage: messageOf(second) === messageOf(first), calls: broker.calls() }).to.deep.equal({ second: 'rejected', sameMessage: true, calls: 1 });
  });

  it('a resolve() while a reconnect is scheduled returns the first outcome, and the reconnect opens the only new connection', async () => {
    const client = new ProbeClient(options({ reconnectDelay: 500 }));
    const broker = fakeBroker(client);
    expect((await settledWithin(client.resolve(), 2000)).state).to.equal('resolved');
    await client.subscribe('jobs', noop);

    // the broker drops the connection: a reconnect is scheduled in 500 ms
    broker.models[0].handlers.get('close')?.();
    await pause(20);
    const second = await settledWithin(client.resolve(), 100);
    expect({ second: second.state, calls: broker.calls() }).to.deep.equal({ second: 'resolved', calls: 1 });

    await until(() => broker.calls() === 2 && client.live);
    await pause(100);
    expect({ calls: broker.calls(), consumes: broker.models.map((model) => model.consumes), connected: client.live }).to.deep.equal({ calls: 2, consumes: [1, 1], connected: true });

    await client.dispose();
    expect(broker.models[1].closes).to.equal(1);
    expect(unhandled).to.have.length(0);
  });

  it('a resolve() while a reconnect is running returns the first outcome and opens nothing', async () => {
    const client = new ProbeClient(options());
    const broker = fakeBroker(client, (call) => (call === 2 ? 'hold' : 'open'));
    expect((await settledWithin(client.resolve(), 2000)).state).to.equal('resolved');
    broker.models[0].handlers.get('close')?.();
    await until(() => broker.calls() === 2);

    const second = settledWithin(client.resolve(), 2000);
    await pause(20);
    broker.release();
    expect((await second).state).to.equal('resolved');
    await until(() => client.live);
    await client.dispose();

    expect({ calls: broker.calls(), closes: broker.models.map((model) => model.closes) }).to.deep.equal({ calls: 2, closes: [0, 1] });
  });

  it('a resolve() in the turn between a failed reconnect and its rescheduling returns the first outcome and opens nothing', async () => {
    const client = new ProbeClient(options());
    let gap: Promise<Outcome> | undefined;
    // walks the microtask queue from inside the failing reconnect until no guard term but the first connect holds
    const probe = (turn: number): void => {
      const now = client.state();
      if (!now.connected && !now.connecting && !now.timer) {
        gap = settledWithin(client.resolve(), 2000);
        return;
      }
      if (turn < 200) queueMicrotask(() => probe(turn + 1));
    };
    const broker = fakeBroker(client, (call) => {
      if (call !== 2) return 'open';
      queueMicrotask(() => probe(0));
      return 'refuse';
    });
    expect((await settledWithin(client.resolve(), 2000)).state).to.equal('resolved');

    // the broker drops the connection; the first reconnect is refused and rescheduled, the next one connects
    broker.models[0].handlers.get('close')?.();
    await until(() => broker.calls() >= 3 && client.live);
    await pause(300);
    const outcome = gap === undefined ? 'the gap was never reached' : (await gap).state;
    await client.dispose();

    // the lost first connection aside, every connection opened is closed: none is orphaned
    expect({ outcome, calls: broker.calls(), closes: broker.models.slice(1).map((model) => model.closes) }).to.deep.equal({ outcome: 'resolved', calls: 3, closes: [1] });
    expect(unhandled).to.have.length(0);
  });

  const failures: Array<[what: string, first: 'refuse' | 'channels fail']> = [
    ['the first connect was refused', 'refuse'],
    ['the first connection could not open its channels', 'channels fail'],
  ];

  for (const [what, first] of failures) {
    it(`control: a retry after ${what} opens a new connection and connects`, async () => {
      const client = new ProbeClient(options());
      const broker = fakeBroker(client, (call) => (call === 1 ? first : 'open'));
      expect((await settledWithin(client.resolve(), 2000)).state).to.equal('rejected');
      const retry = await settledWithin(client.resolve(), 2000);
      const connected = client.live;
      await client.dispose();

      expect({ retry: retry.state, calls: broker.calls(), connected, closes: broker.models.map((model) => model.closes).slice(-1) }).to.deep.equal({ retry: 'resolved', calls: 2, connected: true, closes: [1] });
    });
  }

  it('control: a host that is not a URL is refused on every resolve(), with no connection', async () => {
    const client = new ProbeClient(options({ host: 'amqp://user:pa/ss@broker' }));
    const broker = fakeBroker(client);
    const first = await settledWithin(client.resolve(), 2000);
    const second = await settledWithin(client.resolve(), 2000);

    expect({ first: first.state, second: second.state, sameMessage: messageOf(first) === messageOf(second), calls: broker.calls() }).to.deep.equal({ first: 'rejected', second: 'rejected', sameMessage: true, calls: 0 });
  });

  it('control: resolve() after dispose() is still refused', async () => {
    const client = new ProbeClient(options());
    const broker = fakeBroker(client);
    expect((await settledWithin(client.resolve(), 2000)).state).to.equal('resolved');
    await client.dispose();
    const again = await settledWithin(client.resolve(), 2000);

    expect({ state: again.state, message: messageOf(again), calls: broker.calls() }).to.deep.equal({ state: 'rejected', message: `Queue connection ${NAME} is disposed`, calls: 1 });
  });

  it('a process without --exit ends by itself after resolve() twice and dispose()', async function () {
    // the start bound plus the end bound, with room for the test's own work; on the base the orphaned connection keeps
    // the child alive until the end bound kills it
    this.timeout(CHILD_START_BOUND_MS + CHILD_END_BOUND_MS + 15000);
    const run = await child();
    if (run.stderr.includes('TRIPWIRE')) expect(run.stderr).to.contain('TRIPWIRE real-lookups-or-outbound=0 []');

    expect(run.marked, `the child did not reach the end of dispose() within ${CHILD_START_BOUND_MS} ms of its start (exit code ${run.code})\n${run.stderr}`).to.equal(true);
    expect(run.code, run.stderr).to.equal(0);
    expect(run.report, run.stdout).to.deep.include({ calls: 1, closes: [1] });
    // counted from the line the child records right after dispose(), so ts-node start-up and load do not count
    expect(run.report?.afterDisposeMs, run.stdout).to.be.below(4000);
  });
});
