import 'mocha';
import { expect } from 'chai';
import type { IContainer } from '@spinajs/di';
import type { Request } from '@spinajs/http';
import { bindConfiguration, bootConfiguration, testHost, violationPaths } from '@spinajs/authz-testing';

import { AUTHZ_HTTP_CONFIGURATION_SCHEMA, LinkPrincipalSource, ServicePrincipalSource } from '../src/index.js';

const request = (headers: Record<string, string>, query: Record<string, string> = {}) => ({ headers, query, storage: {} }) as unknown as Request;

describe('authz.http through @Config and its schema', () => {
  const children: IContainer[] = [];
  let installedHere = false;

  // ServicePrincipalSource checks a token with the root DataValidator, which reads the root Configuration.
  before(async () => {
    try {
      testHost.config();
    } catch {
      installedHere = true;
      await testHost.installHost();
    }
  });

  after(async () => {
    if (installedHere) await testHost.uninstallHost();
  });

  afterEach(async () => {
    for (const c of children.splice(0)) await c.dispose();
  });

  async function boot(http: unknown) {
    const booted = await bootConfiguration({ authz: { http } }, [AUTHZ_HTTP_CONFIGURATION_SCHEMA]);
    children.push(booted.child);
    return booted;
  }

  const refused = (http: unknown) => violationPaths(boot(http));

  it('fills every default of an unset authz.http', async () => {
    const { configuration } = await boot(undefined);

    expect(configuration.get('authz.http')).to.deep.equal({
      services: [],
      explainRoute: { enabled: false, permission: 'authz:explain' },
      decisionsRoute: { enabled: false, permission: 'authz:replay' },
      links: { query: 'link', header: 'X-Authz-Link', cookie: null },
      access: { domain: 'root' },
      admin: { domain: 'root', basePath: 'authz' },
      events: { maxStreamsPerPrincipal: 5 },
      unguardedRoutes: 'warn',
      webhooks: [],
      rateLimit: { checks: { limit: 120, windowSeconds: 60, by: 'principal' }, events: { limit: 10, windowSeconds: 60, by: 'principal' }, explain: { limit: 30, windowSeconds: 60, by: 'principal' }, decisions: { limit: 30, windowSeconds: 60, by: 'principal' } },
    });
  });

  it('keeps a configured value next to the defaults of its block', async () => {
    const { configuration } = await boot({ links: { cookie: 'share' }, access: { domain: 'fs' } });

    expect(configuration.get('authz.http.links')).to.deep.equal({ query: 'link', header: 'X-Authz-Link', cookie: 'share' });
    expect(configuration.get('authz.http.access.domain')).to.equal('fs');
  });

  describe('refuses a malformed value at boot, naming its full path', () => {
    const cases: [Record<string, unknown>, string][] = [
      [{ admin: { domain: '' } }, 'authz.http.admin.domain'],
      [{ links: { query: '' } }, 'authz.http.links.query'],
      [{ services: [{ header: 'X', token: 't' }] }, 'authz.http.services.0.name'],
      [{ services: [{ name: '', header: 'X', token: 't' }] }, 'authz.http.services.0.name'],
      [{ services: [{ name: 'a', token: 't' }] }, 'authz.http.services.0.header'],
      [{ services: [{ name: 'a', header: 'X', token: '' }] }, 'authz.http.services.0.token'],
      [{ services: [{ name: 'a', header: 'X', token: [] }] }, 'authz.http.services.0.token'],
      [{ services: [{ name: 'a', header: 'X', token: 't', attributes: 1 }] }, 'authz.http.services.0.attributes'],
      [{ services: 'x' }, 'authz.http.services'],
      [{ services: [{ name: 'a', header: 'X', token: 'docker-secret://api-token' }] }, 'authz.http.services.0.token'],
      [{ services: [{ name: 'a', header: 'X', token: ['t', 'docker-secret://api-token'] }] }, 'authz.http.services.0.token'],
      [{ webhooks: [{ url: 'https://example.com/hook', secret: { secret: 'docker-secret://webhook' } }] }, 'authz.http.webhooks.0.secret.secret'],
      [{ explainRoute: { enabled: 'yes' } }, 'authz.http.explainRoute.enabled'],
      [{ explainRoute: { permission: '' } }, 'authz.http.explainRoute.permission'],
      [{ decisionsRoute: { enabled: 'yes' } }, 'authz.http.decisionsRoute.enabled'],
      [{ decisionsRoute: { permission: '' } }, 'authz.http.decisionsRoute.permission'],
      [{ access: { domain: '' } }, 'authz.http.access.domain'],
      [{ events: { maxStreamsPerPrincipal: 0 } }, 'authz.http.events.maxStreamsPerPrincipal'],
      [{ events: { maxStreamsPerPrincipal: 1.5 } }, 'authz.http.events.maxStreamsPerPrincipal'],
      [{ unguardedRoutes: 'loud' }, 'authz.http.unguardedRoutes'],
    ];
    for (const [value, path] of cases) {
      it(`${JSON.stringify(value)} at ${path}`, async () => {
        expect(await refused(value)).to.include(path);
      });
    }
  });

  it('takes a token and a webhook secret that hold :// further on', async () => {
    const services = [{ name: 'a', header: 'X', token: '+t://t' }];
    const { configuration } = await boot({ services, webhooks: [{ url: 'https://example.com/hook', secret: { secret: '+s://s' } }] });

    expect(configuration.get('authz.http.services.0.token')).to.equal('+t://t');
    expect(configuration.get('authz.http.webhooks.0.secret.secret')).to.equal('+s://s');
  });

  it('ServicePrincipalSource reads the services of the Configuration its container resolves', async () => {
    const { child } = await boot({ services: [{ name: 'telemetry', header: 'X-Telemetry-Token', token: 's3cret' }] });
    const source = bindConfiguration(new ServicePrincipalSource(), child);

    expect(await source.authenticate(request({ 'x-telemetry-token': 's3cret' }))).to.deep.include({ type: 'service', id: 'telemetry' });
  });

  it('LinkPrincipalSource reads the link names of the Configuration its container resolves', async () => {
    const { child } = await boot({ links: { query: 'share' } });
    const source = bindConfiguration(new LinkPrincipalSource(), child) as unknown as { token(req: Request): string | undefined };

    expect(source.token(request({}, { share: 't1', link: 't2' }))).to.equal('t1');
  });
});
