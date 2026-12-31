import { createServer } from 'net';
import type { AddressInfo, Server } from 'net';
import { inspect } from 'util';
import { expect } from 'chai';
import { Redis } from 'ioredis';
import { DI } from '@spinajs/di';
import { UserSession } from '@spinajs/authn-session';
import { RedisSessionStore } from '../src/index.js';
import { bootStore, disposeStore } from './support.js';

const PASSWORD = 'pw-5f1c9d3e7a';

let port: number;

/** The store over real ioredis: only that builds the error under test. */
class IoredisStore extends RedisSessionStore {
  protected createClient(): Redis {
    return new Redis({ host: '127.0.0.1', port, password: PASSWORD, retryStrategy: () => null });
  }
}

const failureOf = (op: Promise<unknown>) =>
  op.then(
    () => undefined,
    (err: unknown) => err,
  );

describe('a refused Redis password', () => {
  let server: Server;
  let store: RedisSessionStore;

  before(async () => {
    server = createServer((socket) => {
      socket.on('error', () => undefined);
      socket.on('data', (data) => socket.write('-WRONGPASS invalid username-password pair or user is disabled.\r\n'.repeat(data.toString().match(/^\*\d+\r$/gm)?.length ?? 0)));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as AddressInfo).port;
    await bootStore();
  });

  beforeEach(async () => {
    store = await DI.resolve(IoredisStore);
  });

  afterEach(async () => {
    await store.dispose();
    DI.uncache(IoredisStore);
  });

  after(async () => {
    await disposeStore();
    await new Promise((resolve) => server.close(resolve));
  });

  const OPS: [string, () => Promise<unknown>][] = [
    ['restore', () => store.restore('s1')],
    ['save', () => store.save(new UserSession({ SessionId: 's1', Subject: { type: 'user', id: 'u-1' } }))],
  ];

  for (const [name, run] of OPS) {
    it(`is not on the error that ${name}() throws`, async () => {
      const failure = await failureOf(run());

      expect(failure).to.be.instanceOf(Error);
      expect((failure as Error).message).to.contain('WRONGPASS');
      expect(inspect(failure, { depth: null, showHidden: true })).to.not.contain(PASSWORD);
    });
  }
});
