import 'mocha';
import { expect } from 'chai';
import { cliProcess } from './support/cli-process.js';

/** What `spinajs authn:key-add` imports, and the options its services read. */
const READ_OPTIONS = `
  await import('./lib/cli/AddKey.js');
  const { DefaultKeyRegistry } = await import('./lib/registry/registry.js');
  const { JwsAssertionStrategy } = await import('./lib/strategies/index.js');
  const { KeyChallengeService } = await import('./lib/challenge/service.js');
  try {
    result = { assertion: new JwsAssertionStrategy().Options, cache: new DefaultKeyRegistry().CacheOptions, challenge: new KeyChallengeService().Options };
  } catch (e) {
    result = { error: e.constructor.name, message: e.message, paths: (e.violations ?? []).map((v) => v.path) };
  }
`;

interface ReadOptions {
  assertion?: unknown;
  cache?: unknown;
  error?: string;
  message?: string;
  paths?: string[];
}

describe('authn.keys in a CLI process that imports the command after the Configuration resolved', function () {
  this.timeout(120000);

  it('reads the authn.keys defaults of the authn and authn-keys schemas through @Config', () => {
    const r = cliProcess<ReadOptions>({}, READ_OPTIONS);
    expect(r.error, r.message).to.eq(undefined);
    // typ has its default in the authn schema, the rest in the schema of this package
    expect(r.assertion).to.deep.eq({ typ: 'spinajs-client+jwt', audience: null, maxLifetimeSeconds: 300, skewSeconds: 30 });
    expect(r.cache).to.deep.eq({ ttlSeconds: 10, maxEntries: 10000 });
  });

  it('refuses a value the schema refuses: the import succeeds, the read throws InvalidConfiguration naming the path', () => {
    const r = cliProcess<ReadOptions>({ authn: { keys: { challenge: { ttlSeconds: 7200 } } } }, READ_OPTIONS);
    expect(r.error).to.eq('InvalidConfiguration');
    expect(r.paths).to.deep.eq(['authn.keys.challenge.ttlSeconds']);
    expect(r.message).to.contain('spinajs/authn-keys.configuration.schema.json');
  });
});
