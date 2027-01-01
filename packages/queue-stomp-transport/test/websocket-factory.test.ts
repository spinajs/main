import 'mocha';
import { expect } from 'chai';
import { DI, IContainer, PerInstanceCheck } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { IQueueConnectionOptions } from '@spinajs/queue';
import Stomp from '@stomp/stompjs';
import WebSocket from 'ws';

import { StompQueueClient } from '../src/connection.js';
import { createStompWebSocket, guardSocket, STOMP_WEBSOCKET, StompWebSocketFactory, unopenableHost } from '../src/websocket.js';
import { connectionOptions } from './support/connection.js';

const HOST = 'ws://broker:61614/stomp';

function stubSocket(): Stomp.IStompSocket {
  return { binaryType: 'arraybuffer', readyState: Stomp.StompSocketState.CONNECTING, onclose: null, onerror: null, onmessage: null, onopen: null, close: () => undefined, send: () => undefined };
}

let hosts: string[] = [];

const recording: StompWebSocketFactory = (_container, host) => {
  hosts.push(host);
  return stubSocket();
};

const throwing: StompWebSocketFactory = () => {
  throw new Error('proxy refused ws://user:s3cr3tpass@broker:61614/stomp');
};

class Probe extends StompQueueClient {
  public open(): Stomp.IStompSocket {
    return this.createWebSocket();
  }
}

/** Built by a container, without a connection. */
@PerInstanceCheck()
class Offline extends Probe {
  public async resolve(): Promise<void> {}
}

function options(host: string): IQueueConnectionOptions {
  return connectionOptions({ name: 'sockets', host, password: 's3cr3tpass' });
}

const nextTurn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

describe('stomp transport - websocket factory', () => {
  let snapshot: ReturnType<typeof DI.snapshot>;

  beforeEach(() => {
    snapshot = DI.snapshot();
    DI.clearCache();
    hosts = [];
  });

  afterEach(async () => {
    await DI.restore(snapshot);
  });

  describe('unopenableHost()', () => {
    for (const [host, reason] of [
      ['broker:61614', 'its host is not a ws://, wss://, http://, https:// or ws+unix: URL'],
      ['not a url', 'its host is not a URL'],
      ['ftp://broker/stomp', 'its host is not a ws://, wss://, http://, https:// or ws+unix: URL'],
      ['ws+unix:', 'its ws+unix: host has no socket path'],
      ['ws://broker:61614/stomp#frag', 'its host has a fragment'],
    ] as const) {
      it(`refuses ${host}`, () => {
        expect(unopenableHost(host)).to.equal(reason);
      });
    }

    it('accepts a ws:// URL', () => {
      expect(unopenableHost(HOST)).to.equal(undefined);
    });
  });

  describe('guardSocket()', () => {
    it('returns the socket the opener returns', () => {
      const socket = stubSocket();
      const failures: unknown[] = [];
      expect(guardSocket(() => socket, (err) => failures.push(err))).to.equal(socket);
      expect(failures).to.have.length(0);
    });

    it('reports a throw and hands back a socket that closes with 1006 on the next turn', async () => {
      const failures: unknown[] = [];
      const socket = guardSocket(
        () => {
          throw new Error('the socket pool is closed');
        },
        (err) => failures.push(err),
      );
      const closes: unknown[] = [];
      socket.onclose = (evt) => closes.push(evt);

      expect(socket.readyState).to.equal(Stomp.StompSocketState.CLOSED);
      expect((failures[0] as Error).message).to.equal('the socket pool is closed');
      await nextTurn();
      expect(closes).to.deep.equal([{ code: 1006, reason: 'the websocket could not be created' }]);
    });

    it('reports a promise and closes the socket it resolves to late', async () => {
      const late = stubSocket();
      let closed = false;
      late.close = () => {
        closed = true;
      };
      const failures: unknown[] = [];
      guardSocket(
        () => Promise.resolve(late),
        (err) => failures.push(err),
      );
      await nextTurn();

      expect((failures[0] as Error).message).to.equal('the websocket factory returned a promise; it must return the socket itself');
      expect(closed).to.equal(true);
    });

    it('reports a value that is not a socket', () => {
      const failures: unknown[] = [];
      guardSocket(
        () => ({ close: () => undefined }),
        (err) => failures.push(err),
      );
      expect((failures[0] as Error).message).to.equal('the websocket factory returned an object that is not a websocket');
    });
  });

  describe('registered in DI', () => {
    it('registers createStompWebSocket under STOMP_WEBSOCKET', () => {
      expect(DI.getRegisteredTypes(STOMP_WEBSOCKET.key)).to.include(createStompWebSocket);
    });

    it('opens every socket of a connection through the last registered factory', () => {
      DI.register(recording).asToken(STOMP_WEBSOCKET);

      const probe = new Probe(options(HOST));
      probe.open();
      probe.open();

      expect(hosts).to.deep.equal([HOST, HOST]);
    });

    it('wraps what the factory throws in InvalidArgument with the broker and the password masked', () => {
      DI.register(throwing).asToken(STOMP_WEBSOCKET);

      const probe = new Probe(options('ws://user:s3cr3tpass@broker:61614/stomp'));

      expect(() => probe.open())
        .to.throw(InvalidArgument)
        .with.property('message')
        .that.satisfies((message: string) => message.startsWith('Queue connection sockets cannot open a websocket to ws://broker:61614/stomp: ') && !message.includes('s3cr3tpass'));
    });

    it('does not replace a registered factory that returns nothing: the guard reports it', () => {
      const nothing: StompWebSocketFactory = () => undefined as unknown as Stomp.IStompSocket;
      DI.register(nothing).asToken(STOMP_WEBSOCKET);
      const probe = new Probe(options(HOST));
      const failures: unknown[] = [];

      guardSocket(() => probe.open(), (err) => failures.push(err));

      expect((failures[0] as Error).message).to.equal('the websocket factory returned no socket');
    });

    it('opens with the factory of the container that built the client', async () => {
      const opened: IContainer[] = [];
      const ofChild: StompWebSocketFactory = (container) => {
        opened.push(container);
        return stubSocket();
      };
      const child = DI.child({ isolateSingletons: true });
      DI.register(recording).asToken(STOMP_WEBSOCKET);
      child.register(ofChild).asToken(STOMP_WEBSOCKET);

      const probe = await child.resolve(Offline, [options(HOST)]);
      probe.open();

      expect(opened).to.deep.equal([child]);
      expect(hosts).to.deep.equal([]);
      await child.dispose();
    });

    it('opens a `ws` socket with the default factory', () => {
      const socket = new Probe(options('ws://127.0.0.1:1/stomp')).open();
      // `ws` reports closing a socket that is still connecting as an error event: unheard, it is an uncaught exception
      socket.onerror = () => undefined;
      socket.close();

      expect(socket).to.be.instanceOf(WebSocket);
    });
  });
});
