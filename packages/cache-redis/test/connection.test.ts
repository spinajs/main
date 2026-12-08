import { expect } from 'chai';
import 'mocha';
import sinon from 'sinon';
import type { TestApp } from '@spinajs/testing';
import { RedisCacheConnection } from '../src/index.js';
import { MockRedisCacheConnection, mockApp } from './support.js';

describe('RedisCacheConnection', () => {
  let app: TestApp;

  afterEach(async () => {
    sinon.restore();
    await app.dispose();
  });

  it('reads cache.redis, keeps keyPrefix for itself and hands ioredis the rest with its defaults', async () => {
    app = await mockApp({ redis: { url: 'redis://cache.example:6380/2', keyPrefix: 'app1:', db: 2 } });
    const connection = await app.resolve(RedisCacheConnection);
    expect(connection).to.be.instanceOf(MockRedisCacheConnection);
    expect(connection.keyPrefix).to.eq('app1:');
    expect(MockRedisCacheConnection.created).to.deep.eq([['redis://cache.example:6380/2', { db: 2, commandTimeout: 500, maxRetriesPerRequest: 1 }]]);
  });

  it('defaults to the prefix cache: and answers commands on its client', async () => {
    app = await mockApp();
    const connection = await app.resolve(RedisCacheConnection);
    expect(connection.keyPrefix).to.eq('cache:');
    await connection.client.set('k', 'v');
    expect(await connection.client.get('k')).to.eq('v');
  });

  it('closes its client when the app is disposed', async () => {
    app = await mockApp();
    const connection = await app.resolve(RedisCacheConnection);
    const ended = new Promise<void>((resolve) => connection.client.once('end', () => resolve()));
    await app.dispose();
    await ended;
  });
});
