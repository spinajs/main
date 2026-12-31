import 'mocha';
import { expect } from 'chai';
import { SocketException } from '@spinajs/http-socket-common';
import type { SocketClient, SocketClientOptions } from '../src/client.js';
import { closeAll } from './support/cleanup.js';
import { makeClient, statefulClient } from './support/client.js';
import { StubServer } from './support/stub-server.js';
import { recordStates, sleep, until, waitForState } from './support/wait.js';

describe('SocketClient.handle', () => {
  let server: StubServer;

  beforeEach(async () => {
    server = new StubServer();
    await server.start();
  });

  afterEach(async () => {
    closeAll();
    await server.stop();
  });

  const online = async (overrides: Partial<SocketClientOptions> = {}): Promise<SocketClient> => {
    const client = makeClient(server, overrides);
    await waitForState(statefulClient(client), 'online');
    return client;
  };

  it('answers a request of the server with what the handler returns, null for nothing', async () => {
    const client = await online();
    client.handle<{ poolId: string }>('pool.status', async ({ poolId }) => ({ poolId, free: 3 }));
    client.handle('pool.drain', () => undefined);

    expect(await server.ask('pool.status', { poolId: 'p1' })).to.deep.equal({ id: 'ask-1', ok: true, result: { poolId: 'p1', free: 3 } });
    expect(await server.ask('pool.drain', {})).to.deep.equal({ id: 'ask-1', ok: true, result: null });
  });

  it('answers unimplemented for a name without a handler, also after its handler was removed', async () => {
    const client = await online();
    const unimplemented = { id: 'ask-1', ok: false, error: { code: 'unimplemented', message: 'no handler for pool.status', retryable: false } };
    expect(await server.ask('pool.status', {})).to.deep.equal(unimplemented);

    const remove = client.handle('pool.status', () => 1);
    expect(() => client.handle('pool.status', () => 2)).to.throw('the request pool.status already has a handler');
    remove();

    expect(await server.ask('pool.status', {})).to.deep.equal(unimplemented);
    client.handle('pool.status', () => 3);
    remove();
    expect(await server.ask('pool.status', {})).to.include({ result: 3 });
  });

  it('sends a SocketException as it is, and hides any other error behind internal', async () => {
    const errors: unknown[] = [];
    const client = await online({
      onListenerError: (error) => {
        errors.push(error);
        throw new Error('faulty error handler');
      },
    });
    client.handle('pool.busy', () => {
      throw new SocketException('conflict', 'the pool is busy', { details: { jobs: 2 } });
    });
    client.handle('pool.broken', async () => {
      throw new Error('password=hunter2');
    });

    expect(await server.ask('pool.busy', {})).to.deep.equal({ id: 'ask-1', ok: false, error: { code: 'conflict', message: 'the pool is busy', retryable: false, details: { jobs: 2 } } });
    expect(await server.ask('pool.broken', {})).to.deep.equal({ id: 'ask-1', ok: false, error: { code: 'internal', message: 'the request handler failed', retryable: false } });
    expect(errors.map((error) => (error as Error).message)).to.deep.equal(['password=hunter2']);
  });

  it('reports a result that cannot be sent', async () => {
    const errors: unknown[] = [];
    const client = await online({ onListenerError: (error) => errors.push(error) });
    client.handle('pool.status', () => 1n);

    const outcome = await server.ask('pool.status', {}).catch((error: Error) => error.message);

    expect(outcome).to.equal('operation has timed out');
    expect(errors).to.have.length(1);
    expect(errors[0]).to.be.instanceOf(TypeError);
  });

  it('keeps an answer that comes during a reconnect to itself, and answers again once online', async () => {
    const client = await online({ reconnect: { minMs: 1, maxMs: 1, jitter: 0 } });
    let finish!: () => void;
    const held = new Promise<void>((resolve) => (finish = resolve));
    let started = false;
    client.handle('pool.slow', async () => {
      started = true;
      await held;
    });
    client.handle('pool.status', () => 'ready');
    const slow = server.ask('pool.slow', {}).catch(() => undefined);
    await until(() => started);

    const states = recordStates(statefulClient(client));
    server.killConnections();
    await waitForState(statefulClient(client), 'connecting');
    finish();
    await slow;
    await waitForState(statefulClient(client), 'online');

    expect(states.map(({ state }) => state)).to.deep.equal(['offline', 'connecting', 'online']);
    expect(await server.ask('pool.status', {})).to.include({ result: 'ready' });
  });

  it('drops an answer to a question from before a reconnect, whose ack id a restarted server uses again', async () => {
    const client = await online({ reconnect: { minMs: 1, maxMs: 1, jitter: 0 } });
    const release: Record<string, () => void> = {};
    const held = (name: string) => () => new Promise<string>((resolve) => (release[name] = () => resolve(name)));
    client.handle('pool.before', held('before'));
    client.handle('pool.after', held('after'));

    const before = server.ask('pool.before', {}).catch(() => undefined);
    await until(() => 'before' in release);
    await server.restart();
    await until(() => server.connectionCount === 1 && client.state === 'online');

    const after = server.ask('pool.after', {});
    await until(() => 'after' in release);
    release.before();
    await sleep(20);
    release.after();

    expect(await after).to.include({ result: 'after' });
    await before;
  });

  it('ignores a frame that is no request', async () => {
    const client = await online();
    client.handle('pool.status', () => 1);

    expect(await server.ask('has space', {}).catch((error: Error) => error.message)).to.equal('operation has timed out');
    await sleep(10);
    expect(client.state).to.equal('online');
  });
});
