import 'mocha';
import { expect } from 'chai';
import { CONFIGURATION_SCHEMA } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { configurationViolations, createTestApp, disposeTestApps } from '@spinajs/testing';

import { SESSION_REDIS_CONFIGURATION_SCHEMA } from '../src/index.js';

const schemas = [SESSION_REDIS_CONFIGURATION_SCHEMA];

/** The configuration of `config` alone, validated by the authn.session.redis schema. */
const configured = async (config: Record<string, unknown>) => (await createTestApp({ scope: 'child', bootstrap: false, schemas, config })).config;

describe('authn.session.redis schema', function () {
  this.timeout(30000);
  afterEach(disposeTestApps);

  it('is registered at import', () => {
    expect(DI.RootContainer.Cache.get(CONFIGURATION_SCHEMA.key, false)).to.include(SESSION_REDIS_CONFIGURATION_SCHEMA);
  });

  it('is an empty object when unset, so ioredis applies its own defaults', async () => {
    expect((await configured({})).get('authn.session.redis')).to.deep.eq({});
  });

  it('keeps options it does not type, and coerces a port given as text', async () => {
    const redis = (await configured({ authn: { session: { redis: { port: '6380', connectionName: 'sessions' } } } })).get('authn.session.redis');
    expect(redis).to.deep.eq({ port: 6380, connectionName: 'sessions' });
  });

  it('refuses a password whose protocol is not registered, and keeps one that holds :// further on', async () => {
    const withPassword = (password: string) => ({ authn: { session: { redis: { password } } } });
    expect(await configurationViolations({ schemas, config: withPassword('aws-secrets://prod/redis#password') })).to.deep.eq(['authn.session.redis.password']);
    expect((await configured(withPassword('a+b/c=://d'))).get('authn.session.redis.password')).to.eq('a+b/c=://d');
  });

  it('takes a Sentinel group, and coerces a port in it given as text', async () => {
    const redis = (await configured({ authn: { session: { redis: { sentinels: [{ host: 'a', port: '26379' }, { host: 'b' }], name: 'sessions' } } } })).get('authn.session.redis');
    expect(redis).to.deep.eq({ sentinels: [{ host: 'a', port: 26379 }, { host: 'b' }], name: 'sessions' });
  });

  it('refuses a port outside 1..65535, a negative db, an empty host, a url that is not redis:// or rediss://, and a Sentinel group with no node, port 0 or an empty name', async () => {
    const refused: [Record<string, unknown>, string][] = [
      [{ port: 0 }, 'port'],
      [{ port: 65536 }, 'port'],
      [{ db: -1 }, 'db'],
      [{ host: '' }, 'host'],
      [{ url: 'aws-secret://prod/redis' }, 'url'],
      [{ sentinels: [] }, 'sentinels'],
      [{ sentinels: [{ host: 'a', port: 0 }] }, 'sentinels.0.port'],
      [{ name: '' }, 'name'],
    ];
    for (const [redis, key] of refused) {
      expect(await configurationViolations({ schemas, config: { authn: { session: { redis } } } }), JSON.stringify(redis)).to.deep.eq([`authn.session.redis.${key}`]);
    }
  });
});
