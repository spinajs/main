import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { GLOBAL } from '@spinajs/authz';
import type { Principal, ResourceRef } from '@spinajs/authz';
import { PrincipalSource } from '@spinajs/authz-http';
import { userPrincipal } from '@spinajs/authz-testing';
import type { Request } from '@spinajs/http';

import '../src/index.js';
import { TEST_TOKEN } from './common.js';
import { startApp, stopApp } from './support/app.js';
import type { TestApp } from './support/app.js';

const ORG_7: ResourceRef = { type: 'org', id: 'org-7' };
const ENDPOINTS = ['/metrics', '/telemetry/stats', '/telemetry/timeline', '/telemetry/routes', '/telemetry/perf'];

/** `x-user: <id>` signs in as that user; `x-ceiling-org: <id>` limits it to that org, as a scoped token does. */
class UserSource extends PrincipalSource {
  public readonly name = 'telemetry-test-user';
  public readonly order = 0;

  public async authenticate(req: Request): Promise<Principal | null> {
    const user = req.headers['x-user'];
    if (typeof user !== 'string' || user === '') return null;
    const org = req.headers['x-ceiling-org'];
    return userPrincipal(user, typeof org === 'string' ? { ceiling: { resources: [{ type: 'org', id: org }] } } : {});
  }
}

const held = (user: string, scope: ResourceRef) => ({ id: `${user}-telemetry`, subject: { type: 'user', id: user }, role: 'telemetry', scope, source: 'test' });

describe('telemetry endpoints: grants held in one scope', function () {
  this.timeout(30000);

  let app: TestApp;

  before(async () => {
    DI.register(UserSource).as(PrincipalSource);
    app = await startApp({ rbac: true, assignments: [held('chief', GLOBAL), held('regional', ORG_7)] });
  });

  after(async () => {
    await stopApp();
    DI.unregister(UserSource);
    DI.uncache(UserSource);
    DI.uncache(PrincipalSource);
  });

  const statuses = async (headers: Record<string, string>) => {
    const out: number[] = [];
    for (const path of ENDPOINTS) {
      let r = app.request().get(path).set('Accept', 'application/json');
      for (const [name, value] of Object.entries(headers)) r = r.set(name, value);
      out.push((await r).status);
    }
    return new Set(out);
  };

  it('answers the telemetry role held at $global, and the scrape token', async () => {
    expect(await statuses({ 'x-user': 'chief' })).to.deep.eq(new Set([200]));
    expect(await statuses({ 'x-metrics-token': TEST_TOKEN })).to.deep.eq(new Set([200]));
  });

  it('refuses the role held in one org, and a token limited to one org', async () => {
    expect(await statuses({ 'x-user': 'regional' })).to.deep.eq(new Set([403]));
    expect(await statuses({ 'x-user': 'chief', 'x-ceiling-org': 'org-7' })).to.deep.eq(new Set([403]));
  });
});
