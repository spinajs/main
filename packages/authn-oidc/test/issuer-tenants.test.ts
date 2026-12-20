import 'mocha';
import { expect } from 'chai';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Configuration } from '@spinajs/configuration';
import { HTTP_CONFIGURATION_SCHEMA } from '@spinajs/http';
import { createTestApp, disposeTestApps } from '@spinajs/testing';
import { AUTHN_FAILURE_BODY } from '@spinajs/authn/contracts';
import type { Credentials } from '@spinajs/authn/contracts';
import { AuthenticationFailed } from '@spinajs/exceptions';

import { AUTHN_OIDC_CONFIGURATION_SCHEMA, ConfigOidcIssuerTenants, OidcIssuerTenants, admitsTenantOf, configuredTenantsOf } from '../src/index.js';
import { encodeFlow, sessionBindingOf } from '../src/flow/cookie.js';
import { FAKE_CLIENT_ID, FAKE_CLIENT_SECRET, FakeIdp } from './support/fake-idp.js';
import { world } from './support/world.js';

const DIR = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'discovery');
const TENANT = '72f988bf-86f1-41af-91ab-2d7cd011db47';
const OID = '00000000-0000-0000-66f3-3332eca7ea81';
const ENTRA = { preset: 'entra', tenant: TENANT };
const SECRET = { secret: FAKE_CLIENT_SECRET };
const CALLBACK = 'https://app.example.test/auth/oidc/corp/callback';

async function entraIdp(): Promise<FakeIdp> {
  const doc = JSON.parse(readFileSync(join(DIR, 'entra.json'), 'utf8')) as Record<string, unknown>;
  const idp = new FakeIdp(doc.issuer as string);
  idp.keys.push(...(await FakeIdp.withSharedKeys()).keys);
  idp.discovery = doc;
  return idp;
}

class Recorded extends OidcIssuerTenants {
  public readonly asked: [string, string][] = [];
  constructor(private readonly answer: boolean) {
    super();
  }
  async allows(provider: string, tid: string): Promise<boolean> {
    this.asked.push([provider, tid]);
    return this.answer;
  }
}

describe('authn-oidc: OidcIssuerTenants (K1)', function () {
  this.timeout(20000);
  afterEach(disposeTestApps);

  it('configuredTenantsOf: the one tenant of an entra provider, lower-cased; null for other providers', () => {
    expect(configuredTenantsOf({ preset: 'entra', tenant: '72F988BF-86F1-41AF-91AB-2D7CD011DB47' })).to.deep.eq([TENANT]);
    expect(configuredTenantsOf({ preset: 'google' })).to.eq(null);
    expect(configuredTenantsOf({ issuer: 'https://idp.example.test' })).to.eq(null);
  });

  it('admitsTenantOf asks only a provider with directory tenants, and refuses one without an OidcIssuerTenants', async () => {
    const entra = (await world({ idp: await entraIdp(), provider: ENTRA })).options;
    const generic = (await world()).options;
    const external = (tid: string) => ({ provider: 'oidc:corp' as const, subject: `${tid}:${OID}`, claims: { raw: { tid } } });
    expect(entra.directoryTenants).to.eq(true);
    expect(generic.directoryTenants).to.eq(false);
    expect(await admitsTenantOf(new Recorded(true), entra, external(TENANT))).to.eq(true);
    expect(await admitsTenantOf(new Recorded(false), entra, external(TENANT))).to.eq(false);
    expect(await admitsTenantOf(null, entra, external(TENANT))).to.eq(false);
    expect(await admitsTenantOf(new Recorded(true), entra, external('not-a-guid'))).to.eq(false);
    const never = new Recorded(false);
    expect(await admitsTenantOf(never, generic, external(TENANT))).to.eq(true);
    expect(never.asked).to.deep.eq([]);
  });

  it('ConfigOidcIssuerTenants is the default and reads authn.oidc.providers', async () => {
    const config = { authn: { oidc: { providers: { corp: { ...ENTRA, clientId: FAKE_CLIENT_ID, clientSecret: SECRET }, g: { preset: 'google', clientId: FAKE_CLIENT_ID, clientSecret: SECRET } } } } };
    const { container } = await createTestApp({ scope: 'child', bootstrap: false, schemas: [AUTHN_OIDC_CONFIGURATION_SCHEMA, HTTP_CONFIGURATION_SCHEMA], config });
    await container.resolve(Configuration);
    const tenants = await container.resolve(OidcIssuerTenants);
    expect(tenants).to.be.instanceOf(ConfigOidcIssuerTenants);
    expect(await tenants.allows('corp', TENANT)).to.eq(true);
    expect(await tenants.allows('corp', '00000000-0000-4000-8000-000000000000')).to.eq(false);
    expect(await tenants.allows('g', TENANT)).to.eq(false);
    expect(await tenants.allows('nope', TENANT)).to.eq(false);
  });

  it('an app replaces the default by registering its own class as OidcIssuerTenants', async () => {
    class AllowAll extends OidcIssuerTenants {
      async allows(): Promise<boolean> {
        return true;
      }
    }
    const { container } = await createTestApp({ scope: 'child', bootstrap: false, schemas: [AUTHN_OIDC_CONFIGURATION_SCHEMA, HTTP_CONFIGURATION_SCHEMA], config: {} });
    container.register(AllowAll).as(OidcIssuerTenants);
    expect(await container.resolve(OidcIssuerTenants)).to.be.instanceOf(AllowAll);
  });

  it('a login of a refused tenant fails before the core sees the subject', async () => {
    const tenants = new Recorded(false);
    const w = await world({ idp: await entraIdp(), provider: ENTRA, tenants });
    const alice = w.identities.add({ login: 'alice@example.test' });
    await w.links.link(alice, { provider: 'oidc:corp', subject: `${TENANT}:${OID}` });
    const { done } = await w.roundTrip({ claims: { sub: 'p-1', oid: OID, tid: TENANT } });
    expect(done.status).to.eq(401);
    expect(tenants.asked).to.deep.eq([['corp', TENANT]]);
    expect(w.hook.calls).to.have.length(0);
  });

  it('the default world tenants admit the configured tenant', async () => {
    const w = await world({ idp: await entraIdp(), provider: ENTRA });
    const alice = w.identities.add({ login: 'alice@example.test' });
    await w.links.link(alice, { provider: 'oidc:corp', subject: `${TENANT}:${OID}` });
    expect((await w.roundTrip({ claims: { sub: 'p-1', oid: OID, tid: TENANT } })).done.status).to.eq(303);
  });

  // Decision 10 (open, waits for the owner): today's behaviour, pinned so a change is a decision and not an accident.
  it('a guest of the configured tenant is admitted like a member', async () => {
    const HOME = '00000000-0000-4000-8000-000000000000';
    const w = await world({ idp: await entraIdp(), provider: ENTRA });
    const bob = w.identities.add({ login: 'bob@partner.example.test' });
    await w.links.link(bob, { provider: 'oidc:corp', subject: `${TENANT}:${OID}` });
    const { done } = await w.roundTrip({ claims: { sub: 'p-guest', oid: OID, tid: TENANT, idp: `https://sts.windows.net/${HOME}/` } });
    expect(done.status, JSON.stringify(done)).to.eq(303);
    expect(w.hook.calls[0][1].subject).to.eq(`${TENANT}:${OID}`);
  });

  it('an entra provider without an OidcIssuerTenants refuses every login', async () => {
    const w = await world({ idp: await entraIdp(), provider: ENTRA, tenants: null });
    const alice = w.identities.add({ login: 'alice@example.test' });
    await w.links.link(alice, { provider: 'oidc:corp', subject: `${TENANT}:${OID}` });
    expect((await w.roundTrip({ claims: { sub: 'p-1', oid: OID, tid: TENANT } })).done.status).to.eq(401);
  });

  it('a provider without directory tenants is never asked', async () => {
    const tenants = new Recorded(false);
    const w = await world({ tenants });
    const alice = w.identities.add({ login: 'alice@example.test' });
    await w.links.link(alice, { provider: 'oidc:corp', subject: 'kc-1' });
    expect((await w.roundTrip({ claims: { sub: 'kc-1' } })).done.status).to.eq(303);
    expect(tenants.asked).to.deep.eq([]);
  });

  it('a link callback of a refused tenant throws', async () => {
    const tenants = new Recorded(false);
    const w = await world({ idp: await entraIdp(), provider: ENTRA, tenants });
    const hash = sessionBindingOf('raw-session-id');
    const { flow, location } = await w.provider.begin({ redirectUri: CALLBACK, mode: 'link', sessionHash: hash, now: new Date() });
    const query = w.idp.authorize(location, { claims: { sub: 'p-1', oid: OID, tid: TENANT } });
    const credentials: Credentials = { kind: 'external', provider: 'oidc:corp', payload: { flow: encodeFlow(flow), query } };
    let error: unknown = null;
    try {
      await w.strategy.verifyLink(credentials, hash, { ...w.ctx(), purpose: 'link' });
    } catch (e) {
      error = e;
    }
    expect(error).to.be.instanceOf(AuthenticationFailed);
    expect(tenants.asked).to.deep.eq([['corp', TENANT]]);
  });

  it('a re-authentication of a refused tenant is the uniform failure', async () => {
    const reauth = async (tenants?: OidcIssuerTenants) => {
      const w = await world({ idp: await entraIdp(), provider: ENTRA, tenants });
      const alice = w.identities.add({ login: 'alice@example.test' });
      await w.links.link(alice, { provider: 'oidc:corp', subject: `${TENANT}:${OID}` });
      const session = await w.sessions.issue(alice, { method: 'password', strategy: 'local', assurance: 'aal1', mfa: [], authenticatedAt: new Date() });
      const { flow, location } = await w.provider.begin({ redirectUri: CALLBACK, mode: 'reauth', sessionHash: sessionBindingOf(session.id), now: new Date() });
      const query = w.idp.authorize(location, { claims: { sub: 'p-1', oid: OID, tid: TENANT } });
      const credentials: Credentials = { kind: 'external', provider: 'oidc:corp', payload: { flow: encodeFlow(flow), query } };
      return w.strategy.verify(credentials, { ...w.ctx(), purpose: 'reauth', session });
    };
    expect((await reauth()).ok).to.eq(true);
    const refused = new Recorded(false);
    expect(await reauth(refused)).to.deep.eq({ ok: false, reason: 'invalid_credentials' });
    expect(refused.asked).to.deep.eq([['corp', TENANT]]);
  });

  it('an OidcIssuerTenants that throws is the uniform login failure', async () => {
    class Unavailable extends OidcIssuerTenants {
      async allows(): Promise<boolean> {
        throw new Error('directory service unavailable');
      }
    }
    const w = await world({ idp: await entraIdp(), provider: ENTRA, tenants: new Unavailable() });
    const alice = w.identities.add({ login: 'alice@example.test' });
    await w.links.link(alice, { provider: 'oidc:corp', subject: `${TENANT}:${OID}` });
    const { done } = await w.roundTrip({ claims: { sub: 'p-1', oid: OID, tid: TENANT } });
    expect(done).to.deep.include({ status: 401, body: AUTHN_FAILURE_BODY });
    expect(w.hook.calls).to.have.length(0);
  });
});
