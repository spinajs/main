import 'mocha';
import { expect } from 'chai';
import { CONFIGURATION_SCHEMA, Configuration, FrameworkConfiguration, InvalidConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';

import { SESSION_REDIS_CONFIGURATION_SCHEMA } from '../src/index.js';

/** The configuration of `values` alone, validated by the authn.session.redis schema. */
async function configured(values: Record<string, unknown>): Promise<Configuration> {
  const json = JSON.stringify(values);
  class OnlyValues extends FrameworkConfiguration {
    protected loadSources(): void {
      this.Sources = [];
    }

    protected onLoad(): unknown {
      return JSON.parse(json) as unknown;
    }
  }
  const child = DI.RootContainer.child();
  child.register(SESSION_REDIS_CONFIGURATION_SCHEMA).asValue('__configurationSchema__');
  child.register(OnlyValues).as(Configuration);
  try {
    return await child.resolve(Configuration);
  } finally {
    await child.dispose();
  }
}

describe('authn.session.redis schema', function () {
  this.timeout(30000);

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
    const withPassword = (password: string) => configured({ authn: { session: { redis: { password } } } });
    const err = await withPassword('aws-secrets://prod/redis#password').then(
      () => undefined,
      (e: unknown) => e,
    );

    expect(err).to.be.instanceOf(InvalidConfiguration);
    expect((err as InvalidConfiguration).violations.map((v) => v.path)).to.deep.eq(['authn.session.redis.password']);
    expect((await withPassword('a+b/c=://d')).get('authn.session.redis.password')).to.eq('a+b/c=://d');
  });

  it('takes a Sentinel group, and coerces a port in it given as text', async () => {
    const redis = (await configured({ authn: { session: { redis: { sentinels: [{ host: 'a', port: '26379' }, { host: 'b' }], name: 'sessions' } } } })).get('authn.session.redis');
    expect(redis).to.deep.eq({ sentinels: [{ host: 'a', port: 26379 }, { host: 'b' }], name: 'sessions' });
  });

  it('refuses a port outside 1..65535, a negative db, an empty host, a url that is not redis:// or rediss://, and a Sentinel group with no node, port 0 or an empty name', async () => {
    for (const redis of [{ port: 0 }, { port: 65536 }, { db: -1 }, { host: '' }, { url: 'aws-secret://prod/redis' }, { sentinels: [] }, { sentinels: [{ host: 'a', port: 0 }] }, { name: '' }]) {
      const err = await configured({ authn: { session: { redis } } }).then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(err, JSON.stringify(redis)).to.be.instanceOf(InvalidConfiguration);
    }
  });
});
