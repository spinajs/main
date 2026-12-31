import { randomUUID } from 'crypto';
import { setTimeout as sleep } from 'timers/promises';
import { expect } from 'chai';
import { Redis } from 'ioredis';
import { DateTime } from 'luxon';
import { DI } from '@spinajs/di';
import { makeSession, runSessionProviderConformance } from '../../authn-session/test/conformance/session-provider-conformance.js';
import type { IConformanceExpiration, SessionProviderFactory } from '../../authn-session/test/conformance/session-provider-conformance.js';
import { RedisSessionStore } from '../src/index.js';
import { bootStore, disposeStore } from './support.js';

const URL = process.env.SESSION_REDIS_URL ?? '';
const keyPrefix = `session-test:${randomUUID()}:`;
const SLIDING: IConformanceExpiration = { service: 'SlidingExpiration', ttl: 60 };

/** Its own createClient(): support.ts puts ioredis-mock behind the one of RedisSessionStore. */
class ServerSessionStore extends RedisSessionStore {
  public get client(): Redis {
    return this.Client;
  }

  protected override createClient(): Redis {
    return new Redis(URL, { keyPrefix });
  }
}

describe('RedisSessionStore against a Redis server (SESSION_REDIS_URL)', function () {
  this.timeout(30_000);
  let store: ServerSessionStore | undefined;

  const close = async () => {
    await store?.dispose();
    store = undefined;
    DI.uncache(ServerSessionStore);
    await disposeStore();
  };

  const boot = async (expiration: IConformanceExpiration): Promise<ServerSessionStore> => {
    await close();
    await bootStore({ expiration });
    store = await DI.resolve(ServerSessionStore);
    return store;
  };

  before(function () {
    if (URL === '') {
      process.stdout.write('  @spinajs/session-provider-redis server suite skipped: SESSION_REDIS_URL is not set (packages/session-provider-redis/CLAUDE.md)\n');
      this.skip();
    }
  });

  after(async () => {
    await store?.truncate();
    await close();
  });

  // The suite types the provider against authn-session's sources, the store against its build.
  runSessionProviderConformance(boot as unknown as SessionProviderFactory);

  it('a touch that read the row before a logout deleted it does not bring the session back', async () => {
    const sessions = await boot(SLIDING);
    const session = makeSession({ Expiration: DateTime.now().plus({ minutes: 10 }) });
    await sessions.save(session);

    const { client } = sessions;
    const run = client.eval.bind(client) as (...args: unknown[]) => Promise<unknown>;
    client.eval = async (...args: unknown[]) => {
      await client.del(`session:${session.SessionId}`);
      return run(...args);
    };

    expect(await sessions.touch(session)).to.equal(false);
    expect(await sessions.restore(session.SessionId)).to.equal(null);
  });

  it('a touch moves the time at which the server drops the row, and the server drops it then', async () => {
    const sessions = await boot(SLIDING);
    const session = makeSession({ Expiration: DateTime.now().plus({ minutes: 10 }) });
    const key = `session:${session.SessionId}`;
    await sessions.save(session);
    expect(await sessions.client.pttl(key)).to.be.within(9 * 60_000, 10 * 60_000);
    expect(await sessions.touch(session)).to.equal(true);
    expect(await sessions.client.pttl(key)).to.be.within(59 * 60_000, 60 * 60_000);

    await sessions.save(makeSession({ ...session, Expiration: DateTime.now().plus({ seconds: 1 }) }));
    expect(await sessions.client.exists(key)).to.equal(1);
    await sleep(1_300);
    expect(await sessions.client.exists(key)).to.equal(0);
  });
});
