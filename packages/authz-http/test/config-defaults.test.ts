import 'mocha';
import { expect } from 'chai';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { IContainer } from '@spinajs/di';
import { bootConfiguration } from '@spinajs/authz-testing';

import { AUTHZ_HTTP_CONFIGURATION_SCHEMA } from '../src/index.js';

const PKG_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

// The configuration has no files, so the value can only come from the schema.
const DOMAIN_AFTER_IMPORT = `
import { DI } from '@spinajs/di';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { pathToFileURL } from 'node:url';
await import(pathToFileURL(process.argv[1]).href);
class NoFiles extends FrameworkConfiguration {
  loadSources() { this.Sources = []; }
}
DI.register(NoFiles).as(Configuration);
console.log(JSON.stringify((await DI.resolve(Configuration)).get('authz.http.access.domain') ?? null));
`;

describe('authz-http configuration defaults', () => {
  const children: IContainer[] = [];

  afterEach(async () => {
    for (const c of children.splice(0)) await c.dispose();
  });

  async function validated(http: unknown): Promise<unknown> {
    const { child, configuration } = await bootConfiguration({ authz: { http } }, [AUTHZ_HTTP_CONFIGURATION_SCHEMA]);
    children.push(child);
    return configuration.get('authz.http');
  }

  it('come from the schema', async () => {
    const { rateLimit: _rateLimit, ...http } = (await validated(undefined)) as Record<string, unknown>;
    expect(http).to.deep.equal({
      services: [],
      explainRoute: { enabled: false, permission: 'authz:explain' },
      decisionsRoute: { enabled: false, permission: 'authz:replay' },
      links: { query: 'link', header: 'X-Authz-Link', cookie: null },
      access: { domain: 'root' },
      admin: { domain: 'root', basePath: 'authz' },
      events: { maxStreamsPerPrincipal: 5 },
      unguardedRoutes: 'warn',
      webhooks: [],
    });
  });

  it('gives authz.http.access.domain its default when only the route argument file is loaded', function () {
    this.timeout(30000);
    const file = join(PKG_ROOT, 'lib', 'access', 'domain-arg.js');
    const stdout = execFileSync(process.execPath, ['--input-type=module', '-e', DOMAIN_AFTER_IMPORT, file], { cwd: PKG_ROOT, encoding: 'utf8' });
    expect(JSON.parse(stdout.trim().split('\n').at(-1) ?? 'null')).to.equal('root');
  });
});
