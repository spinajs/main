import 'mocha';
import { expect } from 'chai';
import type { Request } from '@spinajs/http';
import { disposeTestApps } from '@spinajs/testing';

import { OidcRequestArg } from '../src/args.js';
import type { OidcRequest } from '../src/login.js';
import { OidcProviders } from '../src/providers.js';
import { oidcApp } from './support/oidc-app.js';

const ORIGINS = { origin: 'https://public.example.test', ownOrigin: 'https://app.example.test' };

describe('authn-oidc route arguments', () => {
  afterEach(disposeTestApps);

  async function requestArg(): Promise<OidcRequestArg> {
    const app = await oidcApp('test', {}, [[OidcProviders, { env: 'test', originsOf: () => ORIGINS }]]);
    return app.resolve(OidcRequestArg);
  }

  async function flow(arg: OidcRequestArg, headers: Record<string, string> = {}): Promise<OidcRequest> {
    const req = { headers, get: (name: string) => headers[name], storage: { ClientIp: '192.0.2.1' } } as unknown as Request;
    return (await arg.extract({} as never, [], { Index: 1, Name: 'request', Type: '', RuntimeType: Object }, req)).Args as OidcRequest;
  }

  describe('@FlowRequest', () => {
    it('gives the request: origins, client, navigation, no session', async () => {
      const arg = await requestArg();
      const r = await flow(arg, { 'user-agent': 'UA', 'sec-fetch-mode': 'navigate', 'sec-fetch-site': 'same-origin' });
      expect(r).to.deep.include({ ...ORIGINS, navigation: true, fetchSite: 'same-origin', session: null });
      expect(r.ctx).to.deep.include({ ip: '192.0.2.1', userAgent: 'UA', purpose: 'login' });
    });

    it('reads the flow cookie of the environment and no other', async () => {
      const arg = await requestArg();
      expect((await flow(arg, { cookie: 'ssid=s; spinajs-oidc=f' })).cookies).to.deep.eq({ 'spinajs-oidc': 'f' });
      expect((await flow(arg)).cookies).to.deep.eq({ 'spinajs-oidc': undefined });
    });
  });
});
