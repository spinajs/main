import 'mocha';
import { expect } from 'chai';

import { as, grantAt, inTenantAs, uniq } from '../support/client.js';

const field = (body: unknown, key: string): unknown => (typeof body === 'object' && body !== null ? Reflect.get(body, key) : undefined);

describe('accepting an invitation of a tenant over HTTP', function () {
  this.timeout(60_000);

  it('lets a signed-in user who is in no tenant accept it with the token alone', async () => {
    const admin = uniq('acme-admin');
    await grantAt(admin, 'tenant.admin', { type: 'tenant', id: 'acme' });
    const team = await inTenantAs('acme', admin).post('/teams', { slug: uniq('team'), name: 'Welcome' });
    expect(team.status, JSON.stringify(team.body)).to.eq(200);
    const teamId = String(field(team.body, 'id'));
    const invited = await inTenantAs('acme', admin).post(`/teams/${teamId}/invitations`, { role: 'team.member' });
    expect(invited.status, JSON.stringify(invited.body)).to.eq(200);
    const guest = uniq('guest');
    expect((await inTenantAs('acme', guest).get(`/teams/${teamId}`)).status).to.eq(404);

    const accepted = await as(guest).post('/invitations/accept', { token: field(invited.body, 'token') });
    expect(accepted.status, JSON.stringify(accepted.body)).to.eq(200);
    expect((await inTenantAs('acme', guest).get(`/teams/${teamId}`)).status).to.eq(200);
  });

  it('answers invitation_unknown for a token no tenant has', async () => {
    const res = await as(uniq('stray')).post('/invitations/accept', { token: 'x'.repeat(43) });
    expect(res.status).to.eq(404);
    expect(field(field(res.body, 'error'), 'code')).to.eq('invitation_unknown');
  });
});
