import { expect } from 'chai';
import 'mocha';
import { ProviderAccessToken, ProviderTokens, ProviderTokensRefused } from '@spinajs/authn-oidc';
import type { IdentityRef } from '@spinajs/authn/contracts';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import type { Class, IContainer } from '@spinajs/di';

import { GraphTransport, MsGraph } from '../src/index.js';
import { FakeGraphTransport } from '../src/testing/index.js';

const USER = { type: 'user', id: 'alice', authenticated: true, source: 'session', attributes: {} } as const;
const IMPERSONATED = { ...USER, authn: { method: 'password', strategy: 'local', assurance: 'aal1', mfa: [], authenticatedAt: new Date(), impersonator: { type: 'user', id: 'admin' } } } as const;

class MsGraphTestConfiguration extends FrameworkConfiguration {
  constructor() {
    super();
    this.Env = 'test';
  }

  protected loadSources(): void {
    this.Sources = [];
  }

  protected onLoad(): unknown {
    return { msgraph: { provider: 'corp', baseUrl: 'https://graph.example.test/v1.0', retry: { maxAttempts: 1, maxWaitMs: 0 }, timeoutMs: 5000, files: { maxBytes: 64 } } };
  }
}

function bind(c: IContainer, base: Class<unknown>, name: string, value: unknown): void {
  const factory = () => value;
  Object.defineProperty(factory, 'name', { value: name });
  c.register(factory).as(base);
}

describe('msgraph: MsGraph from the container', function () {
  this.timeout(30000);
  const opened: IContainer[] = [];

  after(async () => {
    for (const c of opened) await c.dispose();
  });

  async function child(transport: FakeGraphTransport): Promise<IContainer> {
    const c = DI.RootContainer.child();
    opened.push(c);
    c.register(MsGraphTestConfiguration).as(Configuration);
    await c.resolve(Configuration);
    bind(c, GraphTransport, 'KitGraph', transport);
    return c;
  }

  it('forPrincipal acts as the signed-in user with the configured client, and refuses impersonation and anonymous', async () => {
    const asked: unknown[] = [];
    const t = new FakeGraphTransport().on('GET', 'https://graph.example.test/v1.0/me', () => ({ json: { ok: true } }));
    const c = await child(t);
    bind(c, ProviderTokens, 'KitTokens', {
      accessToken: async (identity: IdentityRef, provider: string, scopes: readonly string[], opts: unknown) => {
        asked.push([identity, provider, scopes, opts]);
        return new ProviderAccessToken('user-token', provider, scopes, null, 1);
      },
    });
    const graph = await c.resolve(MsGraph);
    expect(await graph.forPrincipal(USER, { action: 'files.list' }).json({ method: 'GET', path: '/me', scopes: ['User.Read'] })).to.deep.eq({ ok: true });
    expect(asked).to.deep.eq([[{ type: 'user', id: 'alice' }, 'corp', ['User.Read'], { action: 'files.list' }]]);
    expect(t.requests[0]).to.deep.include({ maxBytes: 64, timeoutMs: 5000 });
    expect(t.requests[0].headers.authorization).to.eq('Bearer user-token');
    for (const p of [IMPERSONATED, { ...USER, type: 'anonymous', authenticated: false }, undefined]) {
      expect(() => graph.forPrincipal(p)).to.throw(ProviderTokensRefused);
    }
  });

  it('resolves and serves appOnly in an app without an authn.oidc block', async () => {
    const t = new FakeGraphTransport()
      .on('POST', 'https://login.microsoftonline.com/tid-1/oauth2/v2.0/token', () => ({ json: { access_token: 'app-1', expires_in: 3600 } }))
      .on('GET', 'https://graph.example.test/v1.0/users/1', () => ({ json: { id: '1' } }));
    const graph = await (await child(t)).resolve(MsGraph);
    expect(await graph.appOnly({ tenantId: 'tid-1', clientId: 'cid', clientSecret: 'sec' }).json({ method: 'GET', path: '/users/1', scopes: [] })).to.deep.eq({ id: '1' });
  });
});
