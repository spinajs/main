import 'mocha';
import { expect } from 'chai';
import { appEnvOf } from '@spinajs/authn-session';
import { disposeTestApps } from '@spinajs/testing';

import { flowCookie } from '../src/flow/cookie.js';
import { FetchOidcHttpClient } from '../src/http/client.js';
import { OidcProviders } from '../src/providers.js';
import { FAKE_CLIENT_ID, FAKE_CLIENT_SECRET } from './support/fake-idp.js';
import { oidcApp } from './support/oidc-app.js';
import { rejects } from './support/rejects.js';

// test/config.test.ts and test/hardening.test.ts show that the same http URLs pass where an env is named.
describe('authn-oidc without any app env (SR-16)', () => {
  const saved: Record<string, string | undefined> = {};
  beforeEach(() => {
    for (const k of ['APP_ENV', 'NODE_ENV']) {
      saved[k] = process.env[k];
      delete process.env[k];
    }
  });
  afterEach(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
  afterEach(disposeTestApps);

  /** An app that no source names an env for, so its Configuration falls back to development. */
  const fellBack = async (authn: Record<string, unknown> = {}) => {
    const app = await oidcApp(undefined, authn, []);
    expect(app.config.get('process.env.APP_ENV')).to.eq('development');
    return app;
  };

  it('accepts only https OIDC endpoints', async () => {
    const corp = { issuer: 'http://localhost:8080/realms/corp', clientId: FAKE_CLIENT_ID, clientSecret: { secret: FAKE_CLIENT_SECRET } };
    const app = await fellBack({ oidc: { providers: { corp } } });
    await rejects(app.resolve(OidcProviders), 'authn.oidc.providers.corp.issuer');
  });

  it('sends no http request to a provider', async () => {
    const client = (await fellBack()).container.resolve(FetchOidcHttpClient);
    await rejects(client.getJson('http://127.0.0.1/json'), 'refused to fetch a http: URL');
  });

  it('gives the flow cookie the __Host- prefix and Secure', async () => {
    const env = appEnvOf((await fellBack()).config);
    expect(env).to.eq(undefined);
    const cookie = flowCookie({ v: 1, p: 'a', s: 'x'.repeat(43), t: Math.floor(Date.now() / 1000), r: '/', u: 'https://app.example.test/auth/oidc/a/callback', m: 'login' }, env);
    expect(cookie.Name).to.eq('__Host-spinajs-oidc');
    expect(cookie.Options).to.deep.include({ secure: true, path: '/' });
  });
});
