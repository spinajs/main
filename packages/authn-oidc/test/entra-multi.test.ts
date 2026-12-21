import 'mocha';
import { expect } from 'chai';

import { OidcDiscovery } from '../src/discovery.js';
import { ENTRA_CONSUMER_TENANT, ENTRA_ORGANIZATIONS_ISSUER } from '../src/presets.js';
import { OidcIssuerTenants } from '../src/tenants.js';
import { keyIssuerAllows } from '../src/token/id-token.js';
import { flowCookieName } from '../src/flow/cookie.js';
import { A, B, DOC, LOCATION, OID, ORGS, issuerOf, orgIdp } from './support/entra-orgs.js';
import { readOidcOptions } from './support/oidc-config.js';
import { recordingLog } from './support/recording-log.js';
import { FAKE_CLIENT_ID, FAKE_CLIENT_SECRET, FakeIdp } from './support/fake-idp.js';
import { ENV, world } from './support/world.js';
import type { WorldOptions } from './support/world.js';

const loginOf = (tid: string, iss: string = issuerOf(tid)) => ({ claims: { sub: 'pairwise-1', oid: OID, tid, iss } });

async function orgWorld(o: WorldOptions = {}, keyIssuer?: string | null) {
  const w = await world({ idp: await orgIdp(keyIssuer), provider: ORGS, ...o });
  const alice = w.identities.add({ login: 'alice@example.test' });
  for (const tid of [A, B, ENTRA_CONSUMER_TENANT]) await w.links.link(alice, { provider: 'oidc:corp', subject: `${tid}:${OID}` });
  return w;
}

class AllowAll extends OidcIssuerTenants {
  async allows(): Promise<boolean> {
    return true;
  }
}

const options = (provider: Record<string, unknown>, lines: string[] = []) =>
  readOidcOptions({ providers: { corp: { ...provider, clientId: FAKE_CLIENT_ID, clientSecret: { secret: FAKE_CLIENT_SECRET } } } }, 'production', { log: recordingLog(lines) }).providers.get('corp')!;

describe('authn-oidc: Entra organizations', function () {
  this.timeout(20000);

  it('resolves the issuer template, the organizations discovery location and the tenant issuer rule', () => {
    const p = options(ORGS);
    expect(p.issuer).to.eq(ENTRA_ORGANIZATIONS_ISSUER);
    expect(p.issuer).to.eq(DOC.issuer);
    expect(p.discovery).to.eq(LOCATION);
    expect(p.tenantIssuer).to.deep.eq({ template: ENTRA_ORGANIZATIONS_ISSUER, refused: [ENTRA_CONSUMER_TENANT] });
    expect(options({ preset: 'entra', tenant: A })).to.deep.include({ discovery: null, tenantIssuer: null });
  });

  it('fetches discovery at the organizations location and accepts its template issuer', async () => {
    const idp = await orgIdp();
    const meta = await new OidcDiscovery(ENTRA_ORGANIZATIONS_ISSUER, idp, false, LOCATION).metadata();
    expect(meta.token_endpoint).to.eq('https://login.microsoftonline.com/organizations/oauth2/v2.0/token');
    expect(idp.requests[0].url).to.eq(`${LOCATION}/.well-known/openid-configuration`);
  });

  it('signs in a user of a listed tenant as tid:oid', async () => {
    const w = await orgWorld();
    const { begun, done } = await w.roundTrip(loginOf(A));
    expect(begun.location!.startsWith('https://login.microsoftonline.com/organizations/oauth2/v2.0/authorize')).to.eq(true);
    expect(done.status, JSON.stringify(done)).to.eq(303);
    expect(w.hook.calls[0][1].subject).to.eq(`${A}:${OID}`);
  });

  it('refuses a tenant OidcIssuerTenants does not admit', async () => {
    const w = await orgWorld();
    expect((await w.roundTrip(loginOf(B))).done.status).to.eq(401);
  });

  it('refuses a token whose iss names another tenant than its tid', async () => {
    const w = await orgWorld({ tenants: new AllowAll() });
    expect((await w.roundTrip(loginOf(A, issuerOf(B)))).done.status).to.eq(401);
    expect((await w.roundTrip(loginOf(A, ENTRA_ORGANIZATIONS_ISSUER))).done.status).to.eq(401);
  });

  it('refuses personal Microsoft accounts even when every tenant is admitted', async () => {
    const w = await orgWorld({ tenants: new AllowAll() });
    expect((await w.roundTrip(loginOf(ENTRA_CONSUMER_TENANT))).done.status).to.eq(401);
  });

  it('keyIssuerAllows: the template filled with the tid, or the exact issuer; never a key that names none', () => {
    expect(keyIssuerAllows(ENTRA_ORGANIZATIONS_ISSUER, issuerOf(A), A)).to.eq(true);
    expect(keyIssuerAllows(issuerOf(A), issuerOf(A), A)).to.eq(true);
    expect(keyIssuerAllows(issuerOf(B), issuerOf(A), A)).to.eq(false);
    expect(keyIssuerAllows('https://login.microsoftonline.us/{tenantid}/v2.0', issuerOf(A), A)).to.eq(false);
    expect(keyIssuerAllows(undefined, issuerOf(A), A)).to.eq(false);
  });

  it('refuses a token of tenant A signed by a key whose issuer names tenant B', async () => {
    const w = await orgWorld({ tenants: new AllowAll() }, issuerOf(B));
    // The key signs for the tenant it names, and for no other.
    expect((await w.roundTrip(loginOf(B))).done.status).to.eq(303);
    expect((await w.roundTrip(loginOf(A))).done.status).to.eq(401);
    expect(w.hook.calls.map(([, external]) => external.subject)).to.deep.eq([`${B}:${OID}`]);
  });

  it('refuses a token signed by a key that names no issuer', async () => {
    const w = await orgWorld({ tenants: new AllowAll() }, null);
    expect((await w.roundTrip(loginOf(A))).done.status).to.eq(401);
  });

  it('checks an RFC 9207 iss in the callback against the validated token', async () => {
    const w = await orgWorld();
    const run = async (iss: string) => {
      const begun = await w.login.begin('corp', w.request());
      const query = { ...w.idp.authorize(begun.location!, loginOf(A)), iss };
      return w.login.callback('corp', w.request(query, { [flowCookieName(ENV)]: w.flowOf(begun) }));
    };
    expect((await run(issuerOf(A))).status).to.eq(303);
    expect((await run(issuerOf(B))).status).to.eq(401);
    expect((await run(ENTRA_ORGANIZATIONS_ISSUER)).status).to.eq(401);
  });

  it('matches upper-case tenants entries', async () => {
    const w = await orgWorld({ provider: { ...ORGS, tenants: [A.toUpperCase()] } });
    expect((await w.roundTrip(loginOf(A))).done.status).to.eq(303);
  });

  it('warns at boot for organizations without tenants, and then admits nobody', async () => {
    const lines: string[] = [];
    options({ preset: 'entra', tenant: 'organizations' }, lines);
    expect(lines.join('\n')).to.contain('authn.oidc.providers.corp.tenant is organizations without tenants');
    const w = await orgWorld({ provider: { preset: 'entra', tenant: 'organizations' } });
    expect((await w.roundTrip(loginOf(A))).done.status).to.eq(401);
  });

  it('refuses the personal-accounts tenant as a single tenant at boot', () => {
    expect(() => options({ preset: 'entra', tenant: ENTRA_CONSUMER_TENANT })).to.throw('authn.oidc.providers.corp.tenant');
  });

  it('refuses the personal-accounts tenant written in upper case', () => {
    expect(() => options({ preset: 'entra', tenant: ENTRA_CONSUMER_TENANT.toUpperCase() })).to.throw('authn.oidc.providers.corp.tenant');
  });

  it('a single-tenant provider ignores a key issuer that names another tenant', async () => {
    const idp = new FakeIdp(issuerOf(A));
    idp.keys.push(...(await FakeIdp.withSharedKeys()).keys);
    idp.jwks = { keys: idp.keys.map((k) => ({ ...k.publicJwk, issuer: issuerOf(B) })) };
    const w = await world({ idp, provider: { preset: 'entra', tenant: A } });
    await w.links.link(w.identities.add({ login: 'alice@example.test' }), { provider: 'oidc:corp', subject: `${A}:${OID}` });
    expect((await w.roundTrip(loginOf(A))).done.status).to.eq(303);
  });
});
