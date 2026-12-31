import 'mocha';
import { expect } from 'chai';
import { GLOBAL } from '@spinajs/authz';
import type { ResourceRef } from '@spinajs/authz';

import { as, createTeam, grantAt, platformUser, send, teamRef, uniq } from './support/client.js';

const ORG_7: ResourceRef = { type: 'org', id: 'org-7' };

describe('teams routes: grants held in one scope', function () {
  this.timeout(30_000);

  let a: { id: string };
  let b: { id: string };
  let c: { id: string };
  const ours = () => new Set([a.id, b.id, c.id]);
  const listed = async (user: string, ceiling?: string) => {
    const res = await send('GET', '/teams?size=200', { as: user, ceiling });
    expect(res.status).to.eq(200);
    const page = res.body as { items: { id: string }[] };
    return page.items.map((t) => t.id).filter((id) => ours().has(id));
  };

  before(async () => {
    const owner = await platformUser();
    a = await createTeam(owner);
    b = await createTeam(owner);
    c = await createTeam(owner, { parentId: a.id });
  });

  it('a role held at $global lists every team; held in org 7 it lists none and reaches none', async () => {
    const chief = uniq('chief');
    await grantAt(chief, 'test.reader', GLOBAL);
    expect(await listed(chief)).to.have.members([a.id, b.id, c.id]);

    const regional = uniq('regional');
    await grantAt(regional, 'test.reader', ORG_7);
    expect(await listed(regional)).to.deep.eq([]);
    expect((await as(regional).get(`/teams/${b.id}`)).status).to.eq(403);
    expect((await as(regional).patch(`/teams/${b.id}`, { name: 'x' })).status).to.eq(403);
    expect((await as(regional).post(`/teams/${b.id}/archive`)).status).to.eq(403);
  });

  it('a token limited to org 7 lists none; limited to team A it lists A and its sub-team only', async () => {
    const chief = uniq('chief');
    await grantAt(chief, 'test.reader', GLOBAL);
    expect(await listed(chief, 'org:org-7')).to.deep.eq([]);
    expect(await listed(chief, `team:${a.id}`)).to.have.members([a.id, c.id]);
    expect((await send('GET', `/teams/${b.id}`, { as: chief, ceiling: `team:${a.id}` })).status).to.eq(403);
  });

  it('a $global role barred in org 7 still lists the teams outside org 7', async () => {
    const limited = uniq('limited');
    await grantAt(limited, 'test.reader', GLOBAL);
    await grantAt(limited, 'test.barred', ORG_7);
    expect(await listed(limited)).to.have.members([a.id, b.id, c.id]);
  });

  it('a member of team A lists A and its sub-team', async () => {
    const member = uniq('member');
    await grantAt(member, 'team.member', teamRef(a.id));
    expect(await listed(member)).to.have.members([a.id, c.id]);
  });
});
