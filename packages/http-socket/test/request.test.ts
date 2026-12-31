import 'mocha';
import { expect } from 'chai';
import sinon from 'sinon';
import { Socket as ClientSocket } from 'socket.io-client';
import { ClusterAdapterWithHeartbeat, ClusterMessage, ClusterResponse } from 'socket.io-adapter';
import { DI } from '@spinajs/di';
import { InvalidArgument, InvalidOperation } from '@spinajs/exceptions';
import { SocketClient } from '@spinajs/http-socket-client';
import { CommandReply, CommandRequest, SocketException, WIRE_EVENTS } from '@spinajs/http-socket-common';
import { BaseSocketController } from '../src/controller.js';
import { Command, Payload, SocketController } from '../src/decorators.js';
import { SocketHub } from '../src/hub.js';
import { SocketPrincipalGuard } from '../src/principal-guard.js';
import { ITestServer, command, delay, errorOf, open, startServer, waitFor } from './harness.js';

/** socket.io's own cluster adapter, the base of its Postgres, Mongo and Redis Streams adapters; only the transport is in memory. */
class RequestClusterAdapter extends ClusterAdapterWithHeartbeat {
  protected static readonly members = new Set<RequestClusterAdapter>();

  constructor(nsp: unknown) {
    super(nsp, {});
    RequestClusterAdapter.members.add(this);
  }

  public static async serversSeenByTheFirst(): Promise<number> {
    const [first] = RequestClusterAdapter.members;
    return first.serverCount();
  }

  /** The newest server crashes: it says no goodbye, so the others count it until its heartbeat times out. */
  public static crashNewest(): void {
    RequestClusterAdapter.members.delete([...RequestClusterAdapter.members].pop()!);
  }

  public close(): void {
    super.close();
    RequestClusterAdapter.members.delete(this);
  }

  protected doPublish(message: ClusterMessage): Promise<string> {
    const wire = JSON.stringify(message);
    for (const member of RequestClusterAdapter.members) {
      setImmediate(() => member.onMessage(JSON.parse(wire) as ClusterMessage));
    }
    return Promise.resolve('');
  }

  protected doPublishResponse(requester: string, response: ClusterResponse): Promise<void> {
    const wire = JSON.stringify(response);
    for (const member of RequestClusterAdapter.members) {
      if (member.uid === requester) {
        setImmediate(() => member.onResponse(JSON.parse(wire) as ClusterResponse));
      }
    }
    return Promise.resolve();
  }
}

@SocketController('requests')
export class RequestSocket extends BaseSocketController {
  /** Lets the rejection of a request reach the client that caused it, as a careless handler would. */
  @Command('forward')
  public async forward(@Payload() p: { to: string }) {
    return DI.resolve(SocketHub).request(p.to, 'pool.status', {}, { timeoutMs: 2_000 });
  }
}

type Answer = (request: CommandRequest) => unknown;

function answerWith(socket: ClientSocket, answer: Answer): CommandRequest[] {
  const seen: CommandRequest[] = [];
  socket.on(WIRE_EVENTS.ask, (request: CommandRequest, ack: (reply: unknown) => void) => {
    seen.push(request);
    ack(answer(request));
  });
  return seen;
}

const failure = (code: string, message: string): Answer => (request) => ({ id: request.id, ok: false, error: { code, message, retryable: true, details: { secret: 1 } } });

async function refused(work: Promise<unknown>): Promise<SocketException> {
  const error = await work.then(
    (value) => new Error(`expected a rejection, got ${JSON.stringify(value)}`),
    (err: Error) => err,
  );
  expect(error).to.be.instanceOf(SocketException);
  return error as SocketException;
}

async function timed(work: Promise<unknown>): Promise<number> {
  const started = Date.now();
  await work;
  return Date.now() - started;
}

describe('SocketHub.request', function () {
  this.timeout(15000);

  const TIMEOUT = { timeoutMs: 2_000 };

  describe('on one instance', () => {
    let t: ITestServer;
    let hub: SocketHub;
    let a: ClientSocket;

    beforeEach(async () => {
      t = await startServer({ http: { socket: { maxPayloadBytes: 1_000 } } });
      hub = DI.resolve(SocketHub);
      a = await open(t, { auth: { clientId: 'ask-a', token: 'good' } });
    });

    afterEach(async () => {
      sinon.restore();
      a.close();
      await t.close();
    });

    it('sends the client a command request and resolves with its result', async () => {
      const seen = answerWith(a, (request) => ({ id: request.id, ok: true, result: { free: 3 } }));

      expect(await hub.request(a.id!, 'pool.status', { poolId: 'p1' }, TIMEOUT)).to.deep.equal({ free: 3 });
      expect(seen).to.have.length(1);
      expect(seen[0]).to.include({ name: 'pool.status' });
      expect(seen[0].payload).to.deep.equal({ poolId: 'p1' });
    });

    it('rejects with the code of the client, and keeps its text in the cause only', async () => {
      answerWith(a, failure('conflict', 'text of the client'));

      const error = await refused(hub.request(a.id!, 'pool.status', {}, TIMEOUT));

      expect(error.toWire()).to.deep.equal({ code: 'conflict', message: 'the client answered pool.status with conflict', retryable: false });
      expect(error.cause).to.include({ code: 'conflict', message: 'text of the client' });
      expect((error.cause as SocketException).details).to.deep.equal({ secret: 1 });
    });

    it('does not turn an internal error of the client into one of the server', async () => {
      answerWith(a, failure('internal', 'text of the client'));
      const b = await open(t, { auth: { clientId: 'ask-b' } });

      const error = errorOf(await command(b, 'requests.forward', { to: a.id }));
      b.close();

      expect(error).to.deep.equal({ code: 'failed_precondition', message: 'the client answered pool.status with internal', retryable: false });
    });

    it('refuses an answer of the wrong shape, or to another request', async () => {
      const answers: unknown[] = [
        null,
        undefined,
        'text',
        { ok: true, result: 1 },
        { id: 'another-request', ok: true, result: 1 },
        (request: CommandRequest): CommandReply => ({ id: request.id, ok: true, stream: true }),
        (request: CommandRequest) => ({ id: request.id, ok: false, error: { code: 'teapot', message: 'x', retryable: false } }),
      ];
      answerWith(a, (request) => {
        const answer = answers[0];
        return typeof answer === 'function' ? (answer as Answer)(request) : answer;
      });

      for (; answers.length > 0; answers.shift()) {
        const error = await refused(hub.request(a.id!, 'pool.status', {}, TIMEOUT));
        expect(error.toWire(), String(answers.length)).to.deep.equal({ code: 'failed_precondition', message: "the client's answer to pool.status is malformed", retryable: false });
      }
    });

    it('refuses an answer above maxPayloadBytes, and closes the connection of one above twice the limit', async () => {
      let size = 1_200;
      answerWith(a, (request) => ({ id: request.id, ok: true, result: 'x'.repeat(size) }));

      const error = await refused(hub.request(a.id!, 'pool.status', {}, TIMEOUT));
      expect(error).to.include({ code: 'resource_exhausted', retryable: false });

      size = 5_000;
      expect(await refused(hub.request(a.id!, 'pool.status', {}, TIMEOUT))).to.include({ code: 'unavailable' });
    });

    it('reports an answer too deep to serialize as malformed, not as a wrong argument of the caller', async () => {
      let nested: unknown[] = [];
      for (let depth = 0; depth < 100_000; depth++) nested = [nested];
      sinon.stub(hub.connection(a.id!)!, 'ask').callsFake(async (request) => ({ id: request.id, ok: true, result: nested }));

      expect(await refused(hub.request(a.id!, 'pool.status', {}, TIMEOUT))).to.include({ code: 'failed_precondition', message: "the client's answer to pool.status is malformed" });
    });

    it('rejects with the TypeError of a payload that cannot be serialized', async () => {
      await expect(hub.request(a.id!, 'pool.status', { big: 1n }, TIMEOUT)).to.be.rejectedWith(TypeError);
    });

    it('answers deadline_exceeded when the client does not answer, as one without this event never does', async () => {
      const ms = await timed(refused(hub.request(a.id!, 'pool.status', {}, { timeoutMs: 100 })).then((error) => expect(error).to.include({ code: 'deadline_exceeded', retryable: true })));

      expect(ms).to.be.within(80, 1_000);
    });

    it('answers not_found at once for an id it does not hold', async () => {
      const ms = await timed(refused(hub.request('nobody', 'pool.status', {}, TIMEOUT)).then((error) => expect(error.code).to.equal('not_found')));

      expect(ms).to.be.below(500);
    });

    it('ends with unavailable as soon as the connection closes', async () => {
      const asked = new Promise<void>((resolve) => a.once(WIRE_EVENTS.ask, () => resolve()));
      const pending = refused(hub.request(a.id!, 'pool.status', {}, { timeoutMs: 10_000 }));
      await asked;

      const ms = await timed(Promise.all([pending, a.close()]));

      expect(await pending).to.include({ code: 'unavailable', retryable: true });
      expect(ms).to.be.below(1_000);
    });

    it('ends with unavailable when the server shuts down', async () => {
      const pending = refused(hub.request(a.id!, 'pool.status', {}, { timeoutMs: 1_000 }));

      await t.server.shutdown();

      expect((await pending).code).to.equal('unavailable');
      await expect(hub.request('nobody', 'pool.status', {}, TIMEOUT)).to.be.rejectedWith(InvalidOperation, /not attached/);
    });

    it('does not ask a connection the principal guard is closing', async () => {
      const seen = answerWith(a, (request) => ({ id: request.id, ok: true, result: 1 }));
      const connection = hub.connection(a.id!)!;
      sinon.stub(connection, 'disconnect');
      connection.auth.principal = { ...connection.auth.principal, ceiling: { expiresAt: new Date(Date.now() - 1000) } };
      await DI.resolve(SocketPrincipalGuard).sweep();

      expect((await refused(hub.request(a.id!, 'pool.status', {}, TIMEOUT))).code).to.equal('not_found');
      await delay(50);
      expect(seen).to.deep.equal([]);
    });

    it('refuses a name the protocol would reject and a timeout a timer cannot hold', async () => {
      for (const name of ['', 'has space', 'sys.status']) {
        await expect(hub.request(a.id!, name, {}, TIMEOUT), name).to.be.rejectedWith(InvalidArgument, /Request name/);
      }
      for (const timeoutMs of [0, -1, Number.NaN, 2 ** 31]) {
        await expect(hub.request(a.id!, 'pool.status', {}, { timeoutMs }), String(timeoutMs)).to.be.rejectedWith(InvalidArgument, /timeoutMs/);
      }
    });
  });

  describe('through a cluster adapter', () => {
    const CLUSTER = { http: { socket: { adapter: RequestClusterAdapter } } };

    let asking: ITestServer;
    let holding: ITestServer;
    let hub: SocketHub;
    let client: SocketClient;
    let clientId: string;

    beforeEach(async () => {
      asking = await startServer(CLUSTER);
      hub = DI.resolve(SocketHub);
      holding = await startServer(CLUSTER);
      const holder = DI.resolve(SocketHub);
      expect(holder).to.not.equal(hub);

      client = new SocketClient({ url: holding.url, clientId: 'ask-far', io: { transports: ['websocket'] } });
      await waitFor(() => holder.Connections.size === 1);
      clientId = [...holder.Connections.keys()][0];
      expect(hub.connection(clientId)).to.equal(undefined);
    });

    afterEach(async () => {
      await client.close();
      await holding.close();
      await asking.close();
    });

    it('reaches a client that is connected to another instance', async () => {
      client.handle<{ poolId: string }>('pool.status', ({ poolId }) => ({ poolId, free: 3 }));

      expect(await hub.request(clientId, 'pool.status', { poolId: 'p1' }, TIMEOUT)).to.deep.equal({ poolId: 'p1', free: 3 });
      expect((await refused(hub.request(clientId, 'pool.other', {}, TIMEOUT))).code).to.equal('unimplemented');
    });

    it('answers not_found at once when no instance holds the id', async () => {
      const ms = await timed(refused(hub.request('nobody', 'pool.status', {}, TIMEOUT)).then((error) => expect(error.code).to.equal('not_found')));

      expect(ms).to.be.below(500);
    });

    it('answers deadline_exceeded when the client does not answer in time', async () => {
      client.handle('pool.status', () => delay(400));

      expect((await refused(hub.request(clientId, 'pool.status', {}, { timeoutMs: 100 }))).code).to.equal('deadline_exceeded');
    });

    it('gives the answer of a healthy instance while another one is dead, at the end of the timeout', async () => {
      const crashed = await startServer(CLUSTER);
      while ((await RequestClusterAdapter.serversSeenByTheFirst()) < 3) await delay(5);
      RequestClusterAdapter.crashNewest();
      client.handle('pool.status', () => 'ready');

      const answer = hub.request(clientId, 'pool.status', {}, { timeoutMs: 300 });
      const ms = await timed(answer.catch(() => undefined));
      await crashed.close();

      expect(await answer).to.equal('ready');
      expect(ms).to.be.within(280, 1_500);
    });

    it('rejects with the TypeError of a payload that cannot be serialized', async () => {
      await expect(hub.request(clientId, 'pool.status', { big: 1n }, TIMEOUT)).to.be.rejectedWith(TypeError);
    });

    it('rejects with the TypeError of a payload that cannot be serialized, also for its own connection', async () => {
      const holder = DI.resolve(SocketHub);
      expect(holder.connection(clientId)).to.not.equal(undefined);
      const unhandled: unknown[] = [];
      const note = (error: unknown) => void unhandled.push(error);
      process.on('unhandledRejection', note);
      try {
        await expect(holder.request(clientId, 'pool.status', { big: 1n }, { timeoutMs: 200 })).to.be.rejectedWith(TypeError);
      } finally {
        await delay(20);
        process.off('unhandledRejection', note);
      }
      expect(unhandled).to.deep.equal([]);
    });

    it('ends with unavailable when the asking server shuts down', async () => {
      client.handle('pool.status', () => delay(400));
      const pending = refused(hub.request(clientId, 'pool.status', {}, { timeoutMs: 5_000 }));

      const ms = await timed(Promise.all([pending, asking.server.shutdown()]));

      expect((await pending).code).to.equal('unavailable');
      expect(ms).to.be.below(3_000);
    });
  });
});
