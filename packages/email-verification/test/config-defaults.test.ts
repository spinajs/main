import { expect } from 'chai';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { DEFAULT_LIST_SOURCE } from '../src/schema.js';
import '../src/register-schema.js';

const PKG_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

// The configuration has no files, so the value can only come from the schema.
const VALUE_AFTER_IMPORT = `
import { DI } from '@spinajs/di';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { pathToFileURL } from 'node:url';
await import(pathToFileURL(process.argv[1]).href);
class NoFiles extends FrameworkConfiguration {
  loadSources() { this.Sources = []; }
}
DI.register(NoFiles).as(Configuration);
console.log(JSON.stringify((await DI.resolve(Configuration)).get('emailVerification.store') ?? null));
`;

const DEFAULTS = {
  emailVerification: {
    enabled: false,
    store: 'MemoryEmailVerificationStore',
    timeoutMs: 3000,
    onError: 'allow',
    refuseCode: 'email_domain_refused',
    lru: { maxEntries: 10000, ttlSeconds: 300 },
    lists: { refreshSeconds: 30, minKeepRatio: 0.5 },
    dns: { servers: [], timeoutMs: 1500, tries: 2, ttl: { positive: 86400, negative: 3600 } },
    rdap: {
      bootstrapUrl: 'https://data.iana.org/rdap/dns.json',
      requestTimeoutMs: 2000,
      minAgeDays: 7,
      maxLookups: 4,
      rateLimitedTtlSeconds: 3600,
      ttl: { positive: 2592000, negative: 3600 },
    },
    http: { providers: [] },
    orm: { connection: 'email-verification-connection', cleanupIntervalMs: 600000 },
    redis: { keyPrefix: 'ev:' },
    dynamodb: { table: 'email-verification', config: {}, createTable: true },
  },
};

class NoSourcesConfiguration extends FrameworkConfiguration {
  protected loadSources(): void {
    this.Sources = [];
  }

  protected onLoad(): unknown {
    return {};
  }
}

describe('emailVerification configuration defaults', () => {
  after(() => {
    DI.unregister(NoSourcesConfiguration);
    DI.uncache(Configuration);
  });

  it('come from the schema', async () => {
    DI.uncache(Configuration);
    DI.register(NoSourcesConfiguration).as(Configuration);
    const cfg = await DI.resolve(Configuration);
    const lists = { ...DEFAULTS.emailVerification.lists, sources: [{ ...DEFAULT_LIST_SOURCE }] };
    expect(cfg.get('emailVerification')).to.deep.eq({
      ...DEFAULTS.emailVerification,
      verifiers: [{ service: 'ListVerifier' }, { service: 'DnsVerifier' }],
      lists,
    });
  });

  for (const command of ['AllowDomains', 'BlockDomains', 'ListDomains', 'UnlistDomains']) {
    it(`of the store is there when only the ${command} command file is loaded`, function () {
      this.timeout(30000);
      const file = join(PKG_ROOT, 'lib', 'cli', `${command}.js`);
      const stdout = execFileSync(process.execPath, ['--input-type=module', '-e', VALUE_AFTER_IMPORT, file], { cwd: PKG_ROOT, encoding: 'utf8' });
      expect(JSON.parse(stdout.trim().split('\n').at(-1) ?? 'null')).to.equal('MemoryEmailVerificationStore');
    });
  }
});
