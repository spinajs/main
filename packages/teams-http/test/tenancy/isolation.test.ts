import 'mocha';
import { expect } from 'chai';

import type { ResourceRef } from '@spinajs/authz';

import { grantAt, inTenantAs, uniq } from '../support/client.js';
import type { Res } from '../support/client.js';

const ACME: ResourceRef = { type: 'tenant', id: 'acme' };
const GLOBEX: ResourceRef = { type: 'tenant', id: 'globex' };

const field = (body: unknown, key: string): unknown => (typeof body === 'object' && body !== null ? Reflect.get(body, key) : undefined);

// Headers whose value or presence changes from one request to the next.
const PER_REQUEST = new Set(['date', 'x-request-id', 'traceparent', 'server-timing', 'x-response-time', 'etag', 'content-length']);
const headerNames = (res: Res): string[] => Object.keys(res.headers).filter((name) => !PER_REQUEST.has(name)).sort();

/** Two answers that differ in nothing but the team id each one names. */
function expectSameAnswer(a: Res, aId: string, b: Res, bId: string, label: string): void {
  expect(a.status, label).to.eq(b.status);
  expect(JSON.stringify(a.body).split(aId).join('<id>'), label).to.eq(JSON.stringify(b.body).split(bId).join('<id>'));
  expect(headerNames(a), label).to.deep.eq(headerNames(b));
}

describe('teams-http inside tenants', function () {
  this.timeout(60_000);
  let admin: string;
  let teamId: string;

  before(async () => {
    admin = uniq('acme-admin');
    await grantAt(admin, 'tenant.admin', ACME);
    const res = await inTenantAs('acme', admin).post('/teams', { slug: uniq('team'), name: 'Acme team' });
    expect(res.status, JSON.stringify(res.body)).to.eq(200);
    teamId = String(field(res.body, 'id'));
  });

  /** A member of the acme team who may enter both tenants. */
  async function memberOfBoth(): Promise<string> {
    const both = uniq('both');
    await grantAt(both, 'tenant.member', ACME);
    await grantAt(both, 'tenant.member', GLOBEX);
    await grantAt(both, 'team.member', { type: 'team', id: teamId });
    return both;
  }

  it('lets a tenant admin with no global grant create a root team inside the tenant', () => {
    expect(teamId).to.be.a('string').that.is.not.empty;
  });

  it('does not let the admin of acme in with the tenant header of globex', async () => {
    expect((await inTenantAs('globex', admin).post('/teams', { slug: uniq('team'), name: 'Elsewhere' })).status).to.eq(404);
  });

  it('answers a team of acme inside globex as a team that does not exist, to a member of both tenants', async () => {
    const both = await memberOfBoth();
    const nobody = uniq('nobody');
    await grantAt(both, 'team.member', { type: 'team', id: nobody });
    expect((await inTenantAs('acme', both).get(`/teams/${teamId}`)).status).to.eq(200);

    for (const path of ['', '/members']) {
      const elsewhere = await inTenantAs('globex', both).get(`/teams/${teamId}${path}`);
      const missing = await inTenantAs('globex', both).get(`/teams/${nobody}${path}`);
      expect(elsewhere.status, path).to.not.eq(200);
      expectSameAnswer(elsewhere, teamId, missing, nobody, path);
    }
  });

  it('lists no team of acme inside globex', async () => {
    const both = await memberOfBoth();
    const res = await inTenantAs('globex', both).get('/teams');
    expect(res.status).to.eq(200);
    expect(JSON.stringify(res.body)).to.not.contain(teamId);
  });

  it('gives a stranger the same answer for a team of acme as for an id nobody has', async () => {
    const stranger = uniq('stranger');
    await grantAt(stranger, 'tenant.member', GLOBEX);
    const nobody = uniq('nobody');
    const known = await inTenantAs('globex', stranger).get(`/teams/${teamId}`);
    const unknown = await inTenantAs('globex', stranger).get(`/teams/${nobody}`);
    expectSameAnswer(known, teamId, unknown, nobody, 'stranger');
  });
});
