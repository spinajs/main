import 'mocha';
import { expect } from 'chai';
import { AuthzAdminFailure } from '@spinajs/authz';
import { InvalidArgument } from '@spinajs/exceptions';
import type { IRouteOutcome } from '@spinajs/http';

import { teamsErrorResponse } from '../src/http/errors.js';
import { RouteProbe } from './support/app.js';
import { as, ownedTeam, uniq } from './support/client.js';

/** proceed() settles once the response finished, which the client may see first. */
async function outcome(): Promise<IRouteOutcome> {
  for (let i = 0; i < 100 && !RouteProbe.outcome; i++) await new Promise((resolve) => setTimeout(resolve, 10));
  if (!RouteProbe.outcome) throw new Error('the route did not settle');
  return RouteProbe.outcome;
}

async function teamRoute(): Promise<{ readonly owner: string; readonly path: string }> {
  const { owner, team } = await ownedTeam();
  const { id } = team as { readonly id: string };
  return { owner, path: `/teams/${id}` };
}

describe('errors of the team routes', function () {
  this.timeout(30_000);

  afterEach(() => {
    RouteProbe.refuseWith = undefined;
  });

  it('answers a refusal of a service and records its error on the route', async () => {
    const { owner, path } = await teamRoute();
    const res = await as(owner).post(`${path}/members`, { subject: `user:${uniq('alice')}`, role: 'test.frozen' });
    const { reply, error } = await outcome();
    expect(res.status).to.eq(403);
    expect(res.body).to.have.nested.property('error.code', 'hook:frozen');
    expect(reply?.status).to.eq(403);
    expect(error).to.be.instanceOf(AuthzAdminFailure);
  });

  it('records no error for a request that succeeded', async () => {
    const { owner, path } = await teamRoute();
    expect((await as(owner).get(path)).status).to.eq(200);
    expect((await outcome()).error).to.eq(undefined);
  });

  it('leaves an error thrown before the action to http', async () => {
    const { owner, path } = await teamRoute();
    RouteProbe.refuseWith = new InvalidArgument('refused by a middleware', 'probe');
    const res = await as(owner).get(path);
    expect(res.status).to.be.within(400, 599);
    expect(res.body).to.not.have.nested.property('error.code');
  });

  it('leaves an unknown error to http', () => {
    expect(teamsErrorResponse(new Error('boom'))).to.eq(undefined);
  });
});
