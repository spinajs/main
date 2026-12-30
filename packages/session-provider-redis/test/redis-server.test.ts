import { randomUUID } from 'crypto';
import { setTimeout as sleep } from 'timers/promises';
import { expect } from 'chai';
import { DateTime } from 'luxon';
import type { ISession } from '@spinajs/authn-session';
import { runSessionProviderConformance } from '@spinajs/authn-session/testing';
import type { IConformanceExpiration } from '@spinajs/authn-session/testing';
import { RedisSessionConnection, RedisSessionStore } from '../src/index.js';
import { bootApp, disposeStore } from './support.js';

const URL = process.env.SESSION_REDIS_URL ?? '';
const keyPrefix = `session-test:${randomUUID()}:`;
const SLIDING: IConformanceExpiration = { service: 'SlidingExpiration', ttl: 60 };

const newSession = (over: Partial<ISession>): ISession => ({ SessionId: randomUUID(), Subject: { type: 'user', id: 'u-1' }, State: 'active', Creation: DateTime.now(), Data: new Map(), ...over });

describe('RedisSessionStore against a Redis server (SESSION_REDIS_URL)', function () {
  this.timeout(30_000);
  let store: RedisSessionStore | undefined;
  let connection: RedisSessionConnection;

  const boot = async (expiration: IConformanceExpiration): Promise<RedisSessionStore> => {
    await disposeStore();
    const app = await bootApp(RedisSessionConnection, { expiration, redis: { url: URL, keyPrefix } });
    connection = await app.resolve(RedisSessionConnection);
    store = await app.resolve(RedisSessionStore);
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
    await disposeStore();
  });

  runSessionProviderConformance(boot);

  it('a touch that read the row before a logout deleted it does not bring the session back', async () => {
    const sessions = await boot(SLIDING);
    const session = newSession({ Expiration: DateTime.now().plus({ minutes: 10 }) });
    await sessions.save(session);

    const { client } = connection;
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
    const session = newSession({ Expiration: DateTime.now().plus({ minutes: 10 }) });
    const key = `session:${session.SessionId}`;
    await sessions.save(session);
    expect(await connection.client.pttl(key)).to.be.within(9 * 60_000, 10 * 60_000);
    expect(await sessions.touch(session)).to.equal(true);
    expect(await connection.client.pttl(key)).to.be.within(59 * 60_000, 60 * 60_000);

    await sessions.save(newSession({ ...session, Expiration: DateTime.now().plus({ seconds: 1 }) }));
    expect(await connection.client.exists(key)).to.equal(1);
    await sleep(1_300);
    expect(await connection.client.exists(key)).to.equal(0);
  });
});
