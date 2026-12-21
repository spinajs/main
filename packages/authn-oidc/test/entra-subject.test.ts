import 'mocha';
import { expect } from 'chai';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { mapClaims, tidOf } from '../src/claims.js';
import { DEFAULT_CLAIMS } from '../src/presets.js';
import type { OidcStrategyName } from '../src/contracts.js';
import { readOidcOptions } from './support/oidc-config.js';
import { FAKE_CLIENT_ID, FAKE_CLIENT_SECRET, FakeIdp } from './support/fake-idp.js';
import { world } from './support/world.js';

const DIR = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'discovery');
const TENANT = '72f988bf-86f1-41af-91ab-2d7cd011db47';
const OID = '00000000-0000-0000-66f3-3332eca7ea81';
const STRATEGY: OidcStrategyName = 'oidc:corp';

async function entraIdp(): Promise<FakeIdp> {
  const doc = JSON.parse(readFileSync(join(DIR, 'entra.json'), 'utf8')) as Record<string, unknown>;
  const idp = new FakeIdp(doc.issuer as string);
  idp.keys.push(...(await FakeIdp.withSharedKeys()).keys);
  idp.discovery = doc;
  return idp;
}

describe('authn-oidc: Entra subject tid:oid', () => {
  it('tidOf answers a lower-case GUID tid only', () => {
    expect(tidOf({ tid: TENANT })).to.eq(TENANT);
    expect(tidOf({ tid: TENANT.toUpperCase() })).to.eq(null);
    expect(tidOf({})).to.eq(null);
  });

  it('mapClaims with subjectScope tid joins the tid and the mapped subject', () => {
    const external = mapClaims(STRATEGY, { ...DEFAULT_CLAIMS, subject: 'oid' }, { sub: 'pairwise', oid: OID, tid: TENANT }, undefined, 'tid');
    expect(external.subject).to.eq(`${TENANT}:${OID}`);
  });

  it('mapClaims with subjectScope tid refuses a login without a usable tid or with a subject too long to store', () => {
    expect(() => mapClaims(STRATEGY, { ...DEFAULT_CLAIMS, subject: 'oid' }, { oid: OID }, undefined, 'tid')).to.throw('tenant');
    expect(() => mapClaims(STRATEGY, { ...DEFAULT_CLAIMS, subject: 'oid' }, { oid: 'x'.repeat(250), tid: TENANT }, undefined, 'tid')).to.throw('tenant');
  });

  it('the entra preset maps oid, scoped by tid; other presets keep sub', () => {
    const p = (config: Record<string, unknown>) => readOidcOptions({ providers: { p: { ...config, clientId: FAKE_CLIENT_ID, clientSecret: { secret: FAKE_CLIENT_SECRET } } } }, 'production').providers.get('p')!;
    const entra = p({ preset: 'entra', tenant: TENANT });
    expect(entra.subjectScope).to.eq('tid');
    expect(entra.claims.subject).to.eq('oid');
    expect(p({ preset: 'google' }).subjectScope).to.eq(null);
  });

  it('boot refuses an entra provider whose scopes lack profile, which oid needs', () => {
    expect(() => readOidcOptions({ providers: { p: { preset: 'entra', tenant: TENANT, scopes: ['openid', 'email'], clientId: FAKE_CLIENT_ID, clientSecret: { secret: FAKE_CLIENT_SECRET } } } }, 'production')).to.throw('authn.oidc.providers.p.scopes');
  });

  it('signs in the identity linked to tid:oid, not to the pairwise sub', async () => {
    const w = await world({ idp: await entraIdp(), provider: { preset: 'entra', tenant: TENANT } });
    const alice = w.identities.add({ login: 'alice@example.test' });
    await w.links.link(alice, { provider: 'oidc:corp', subject: `${TENANT}:${OID}` });
    const { done } = await w.roundTrip({ claims: { sub: 'pairwise-1', oid: OID, tid: TENANT } });
    expect(done.status, JSON.stringify(done)).to.eq(303);
    expect(w.hook.calls[0][1].subject).to.eq(`${TENANT}:${OID}`);
  });

  it('the options name the tenant of a single-tenant entra issuer, lower-cased; other sources have none', () => {
    const p = (config: Record<string, unknown>) => readOidcOptions({ providers: { p: { ...config, clientId: FAKE_CLIENT_ID, clientSecret: { secret: FAKE_CLIENT_SECRET } } } }, 'production').providers.get('p')!;
    expect(p({ preset: 'entra', tenant: TENANT.toUpperCase() }).issuerTenant).to.eq(TENANT);
    expect(p({ preset: 'google' }).issuerTenant).to.eq(null);
  });

  it('a single-tenant provider refuses a token whose tid is not the tenant its issuer names', async () => {
    const OTHER = '00000000-0000-4000-8000-000000000000';
    const w = await world({ idp: await entraIdp(), provider: { preset: 'entra', tenant: TENANT } });
    const mallory = w.identities.add({ login: 'mallory@example.test' });
    await w.links.link(mallory, { provider: 'oidc:corp', subject: `${OTHER}:${OID}` });
    // iss is the configured tenant's issuer (the fake IdP signs with it); only the tid claim names another directory.
    const { done } = await w.roundTrip({ claims: { sub: 'pairwise-2', oid: OID, tid: OTHER } });
    expect(done.status, JSON.stringify(done)).to.eq(401);
    expect(w.hook.calls).to.have.length(0);
  });

  it('a single-tenant provider refuses a token without a tid', async () => {
    const w = await world({ idp: await entraIdp(), provider: { preset: 'entra', tenant: TENANT } });
    const { done } = await w.roundTrip({ claims: { sub: 'pairwise-3', oid: OID } });
    expect(done.status, JSON.stringify(done)).to.eq(401);
  });
});
