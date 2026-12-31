import 'mocha';
import { expect } from 'chai';
import { ChildProcess, spawn } from 'node:child_process';
import { createServer, Socket } from 'node:net';
import { fileURLToPath } from 'node:url';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { WebSocketServer } from 'ws';

import { StompQueueClient } from '../src/connection.js';
import { connectionOptions } from './support/connection.js';

const NAME = 'shutdown-during-boot';
const DISPOSED = `rejected UnexpectedServerError: Queue connection ${NAME} was disposed before it connected`;

// spawn -> the child's CHILD-MARK line (its shutdown has run): ts-node start-up, slow under load, so generous
const CHILD_START_BOUND_MS = 120000;
// CHILD-MARK -> exit: the behaviour under test; a client the shutdown missed keeps the child alive and it is killed
const CHILD_END_BOUND_MS = 15000;
// the slow broker answers CONNECT after this, which is after the shutdown the first CONNECT triggers
const SLOW_CONNECTED_MS = 2000;

type BrokerKind = 'silent' | 'slow' | 'answers';

interface IBroker {
  port: number;
  /** TCP connections ( silent ) or websocket connections, and how many CONNECTED frames were sent. */
  seen: () => { connections: number; connected: number };
  close: () => Promise<void>;
}

/** The entry of these tests, for a broker on `port`. */
const entryFor = (port: number, name = NAME) => connectionOptions({ name, host: `ws://127.0.0.1:${port}/stomp`, login: 'made-up-user', password: 'made-up-passcode', heartbeatIncoming: 0, heartbeatOutgoing: 0 });

function boundPort(address: unknown): number {
  if (address === null || typeof address !== 'object' || !('address' in address) || !('port' in address)) throw new Error('the listener has no port');
  if (address.address !== '127.0.0.1') throw new Error(`the listener is bound to ${String(address.address)}, not 127.0.0.1`);
  return Number(address.port);
}

/**
 * A broker on 127.0.0.1 that calls `sensed` once it saw the client:
 * silent accepts TCP and never answers; slow answers CONNECT late; answers answers at once and senses after that.
 */
async function broker(kind: BrokerKind, sensed: () => void): Promise<IBroker> {
  let connections = 0;
  let connected = 0;
  if (kind === 'silent') {
    const sockets = new Set<Socket>();
    const server = createServer((socket) => {
      connections++;
      sockets.add(socket);
      socket.on('error', () => undefined);
      sensed();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    return {
      port: boundPort(server.address()),
      seen: () => ({ connections, connected }),
      close: async () => {
        for (const socket of sockets) socket.destroy();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      },
    };
  }
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const later = (ms: number, run: () => void): void => {
    const timer = setTimeout(() => {
      timers.delete(timer);
      run();
    }, ms);
    timers.add(timer);
  };
  server.on('connection', (socket) => {
    connections++;
    socket.on('message', (data: Buffer) => {
      const frame = data.toString();
      const receipt = /^receipt:(.*)$/m.exec(frame)?.[1];
      if (frame.startsWith('DISCONNECT') && receipt !== undefined) socket.send(`RECEIPT\nreceipt-id:${receipt}\n\n\0`);
      if (!frame.startsWith('CONNECT')) return;
      const answer = (): void => {
        if (socket.readyState !== socket.OPEN) return;
        connected++;
        socket.send('CONNECTED\nversion:1.2\n\n\0');
      };
      if (kind === 'slow') {
        sensed();
        later(SLOW_CONNECTED_MS, answer);
      } else {
        answer();
        later(500, sensed);
      }
    });
  });
  return {
    port: boundPort(server.address()),
    seen: () => ({ connections, connected }),
    close: async () => {
      for (const timer of timers) clearTimeout(timer);
      for (const socket of server.clients) socket.terminate();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

interface IRun {
  boot: string | undefined;
  code: number | null;
  marked: boolean;
  /** true when the child did not end by itself within the bounds. */
  killed: boolean;
  broker: { connections: number; connected: number };
  stderr: string;
}

/** Boots in a child process without --exit, with this process's loader and preloads; shuts it down when the broker saw it. */
async function child(bootBy: 'service' | 'holder' | 'direct', kind: BrokerKind, stop: 'dispose' | 'signal'): Promise<IRun> {
  const fixture = fileURLToPath(new URL('./fixtures/shutdown-during-boot-child.ts', import.meta.url));
  // the broker exists before the child it waits for
  const target: { proc?: ChildProcess; told: boolean } = { told: false };
  const stomp = await broker(kind, () => {
    if (target.told || target.proc === undefined) return;
    target.told = true;
    target.proc.stdin?.write('shutdown\n');
  });
  const running = spawn(process.execPath, [...process.execArgv, fixture, bootBy, String(stomp.port), stop], { cwd: process.cwd(), env: process.env, stdio: ['pipe', 'pipe', 'pipe'] });
  target.proc = running;
  running.stdin.on('error', () => undefined);
  let stdout = '';
  let stderr = '';
  let marked = false;
  let killed = false;
  const kill = (): void => {
    killed = true;
    running.kill();
  };
  let killer = setTimeout(kill, CHILD_START_BOUND_MS);
  running.stdout.on('data', (chunk: Buffer) => {
    stdout += chunk.toString();
    if (marked || !stdout.includes('CHILD-MARK')) return;
    marked = true;
    clearTimeout(killer);
    killer = setTimeout(kill, CHILD_END_BOUND_MS);
  });
  running.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
  const code = await new Promise<number | null>((resolve) => running.on('close', (exit) => resolve(exit)));
  clearTimeout(killer);
  const seen = stomp.seen();
  await stomp.close();
  const line = stdout.split('\n').find((text) => text.startsWith('{"boot"'));
  const parsed: unknown = line === undefined ? undefined : JSON.parse(line);
  const boot = typeof parsed === 'object' && parsed !== null && 'boot' in parsed && typeof parsed.boot === 'string' ? parsed.boot : undefined;
  return { boot, code, marked, killed, broker: seen, stderr };
}

class QuietConf extends FrameworkConfiguration {
  protected onLoad(): unknown {
    return { logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'trace', target: 'Empty' }] } };
  }
}

describe('stomp transport - a shutdown during boot rejects the boot', function () {
  this.timeout(CHILD_START_BOUND_MS + CHILD_END_BOUND_MS + 15000);

  const shutdownDuringBoot: Array<[what: string, bootBy: 'service' | 'holder' | 'direct', kind: BrokerKind]> = [
    ['DefaultQueueService, a broker that answers CONNECT late', 'service', 'slow'],
    ['an application service with @AutoinjectService, a broker that never answers', 'holder', 'silent'],
    ['DI.resolve(StompQueueClient), a broker that answers CONNECT late', 'direct', 'slow'],
    ['DI.resolve(StompQueueClient), a broker that never answers', 'direct', 'silent'],
  ];

  for (const [what, bootBy, kind] of shutdownDuringBoot) {
    it(`DI.dispose() while ${what}: the boot rejects as disposed, nothing connects, the process ends by itself`, async () => {
      const run = await child(bootBy, kind, 'dispose');

      expect(run.marked, `the child did not reach its shutdown within ${CHILD_START_BOUND_MS} ms (exit code ${run.code})\n${run.stderr}`).to.equal(true);
      // one assertion, so a failure shows every part at once
      expect({ boot: run.boot, killed: run.killed, code: run.code, broker: run.broker }).to.deep.equal({ boot: DISPOSED, killed: false, code: 0, broker: { connections: 1, connected: 0 } });
    });
  }

  it('control: the onShutdown signal listener still ends the process with code 0', async () => {
    const run = await child('direct', 'slow', 'signal');

    expect(run.marked, `the child did not reach its shutdown within ${CHILD_START_BOUND_MS} ms (exit code ${run.code})\n${run.stderr}`).to.equal(true);
    expect({ killed: run.killed, code: run.code, connections: run.broker.connections }).to.deep.equal({ killed: false, code: 0, connections: 1 });
  });

  it('control: DI.dispose() after the boot connected: DefaultQueueService disposes the connection and the process ends by itself', async () => {
    const run = await child('service', 'answers', 'dispose');

    expect(run.marked, `the child did not reach its shutdown within ${CHILD_START_BOUND_MS} ms (exit code ${run.code})\n${run.stderr}`).to.equal(true);
    expect({ boot: run.boot, killed: run.killed, code: run.code, broker: run.broker }).to.deep.equal({ boot: 'resolved', killed: false, code: 0, broker: { connections: 1, connected: 1 } });
  });

  describe('in process', () => {
    beforeEach(async () => {
      DI.clearCache();
      DI.register(QuietConf).as(Configuration);
      await DI.resolve(Configuration);
    });

    it('control: a boot with no shutdown connects and leaves no shutdown listener on the container', async () => {
      const listeners = DI.listenerCount('di.dispose');
      const stomp = await broker('answers', () => undefined);
      try {
        const client = await DI.resolve(StompQueueClient, [entryFor(stomp.port)]);
        try {
          expect({ client: client instanceof StompQueueClient, broker: stomp.seen(), listeners: DI.listenerCount('di.dispose') }).to.deep.equal({ client: true, broker: { connections: 1, connected: 1 }, listeners });
        } finally {
          await client.dispose();
        }
      } finally {
        await stomp.close();
      }
    });

    it('control: a boot that fails leaves no shutdown listener on the container', async () => {
      const listeners = DI.listenerCount('di.dispose');
      const closed = createServer();
      await new Promise<void>((resolve) => closed.listen(0, '127.0.0.1', resolve));
      const address = closed.address();
      await new Promise<void>((resolve) => closed.close(() => resolve()));
      if (address === null || typeof address === 'string') throw new Error('the listener has no port');
      expect(address.address).to.equal('127.0.0.1');

      const outcome = await DI.resolve(StompQueueClient, [entryFor(address.port)]).then(
        () => 'resolved',
        () => 'rejected',
      );

      expect({ outcome, listeners: DI.listenerCount('di.dispose') }).to.deep.equal({ outcome: 'rejected', listeners });
    });

    it('a container closes the client that connected when another one of the boot failed', async () => {
      const container = DI.child({ isolateSingletons: true });
      container.register(QuietConf).as(Configuration);
      await container.resolve(Configuration);
      const stomp = await broker('answers', () => undefined);
      try {
        const client = await container.resolve(StompQueueClient, [entryFor(stomp.port)]);
        // nothing listens on port 1
        const failed = await container.resolve(StompQueueClient, [entryFor(1, 'refused')]).then(
          () => 'resolved',
          () => 'rejected',
        );
        expect({ failed, connected: client.Connected }).to.deep.equal({ failed: 'rejected', connected: true });

        await container.dispose();

        expect(client.Connected).to.equal(false);
      } finally {
        await stomp.close();
      }
    });

    it('a second dispose() returns the promise of the first', async () => {
      const stomp = await broker('answers', () => undefined);
      try {
        const client = await DI.resolve(StompQueueClient, [entryFor(stomp.port)]);
        const first = client.dispose();

        expect(client.dispose()).to.equal(first);
        await first;
      } finally {
        await stomp.close();
      }
    });
  });
});
