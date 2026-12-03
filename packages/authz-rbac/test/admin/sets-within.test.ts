import * as chai from 'chai';
import 'mocha';
import { userPrincipal } from '@spinajs/authz-testing';

import { SYSTEM, ScopeResolver } from '@spinajs/authz';
import type { AuthzCommand, ResourceRef } from '@spinajs/authz';

import type { AssignmentSubject } from '../../src/index.js';
import { G, GR, O1, P1, config, failure, installHost, instance, ok, rbacDomain, resetHost, uninstallHost } from './support.js';
import type { RbacDomain } from './support.js';

const expect = chai.expect;

const alice = userPrincipal('alice');
const O2: ResourceRef = { type: 'org', id: 'o2' };
const ORG_MEMBERS: AssignmentSubject = { set: { role: 'org.member', scope: O1 } };
const GROUP_MEMBERS: AssignmentSubject = { set: { role: 'group.member', scope: GR } };

/** project:p1 lies in org:o1; every other project and every org directly under $global; org:gone is unknown. */
class ProjectsInOrgs extends ScopeResolver {
  public readonly types = ['project', 'org'];

  public ancestors(ref: ResourceRef): Promise<readonly ResourceRef[] | null> {
    if (ref.id === 'gone') return Promise.resolve(null);
    return Promise.resolve(ref.id === 'p1' ? [ref, O1, G] : [ref, G]);
  }
}

const grant = (subject: AssignmentSubject, role: string, scope: ResourceRef): AuthzCommand => ({ kind: 'assignment.grant', subject, role, scope });

describe('authz.rbac.setsWithin', function () {
  this.timeout(20000);
  let d: RbacDomain;

  before(async () => {
    await installHost();
  });

  after(async () => {
    await uninstallHost();
  });

  async function domainWith(within?: readonly string[]): Promise<void> {
    await resetHost();
    if (within !== undefined) config().set(['authz', 'rbac', 'setsWithin'], within);
    d = await rbacDomain('test', { register: (c) => c.register(instance(new ProjectsInOrgs())).as(ScopeResolver) });
  }

  it('lets the members of an org hold roles at the org and below it', async () => {
    await domainWith(['org']);
    ok(await d.admin.execute(alice, [grant(ORG_MEMBERS, 'org.admin', O1), grant(ORG_MEMBERS, 'editor', P1)]));
  });

  it('refuses them a role at another org and at $global, for SYSTEM too', async () => {
    await domainWith(['org']);
    expect(failure(await d.admin.execute(alice, [grant(ORG_MEMBERS, 'org.admin', O2)]))).to.deep.include({ at: 0, code: 'forbidden', field: 'subject.set.scope' });
    expect(failure(await d.admin.execute(SYSTEM, [grant(ORG_MEMBERS, 'plain', G)]))).to.deep.include({ at: 0, code: 'forbidden' });
  });

  it('refuses a set whose scope authz does not know: its org cannot be told', async () => {
    await domainWith(['org']);
    const unknown: AssignmentSubject = { set: { role: 'org.member', scope: { type: 'org', id: 'gone' } } };
    expect(failure(await d.admin.execute(SYSTEM, [grant(unknown, 'org.admin', O1)]))).to.deep.include({ at: 0, code: 'forbidden', field: 'subject.set.scope' });
  });

  it('refuses the members of an org a role at an object authz does not know', async () => {
    await domainWith(['org']);
    expect(failure(await d.admin.execute(SYSTEM, [grant(ORG_MEMBERS, 'plain', { type: 'project', id: 'gone' })]))).to.deep.include({ at: 0, code: 'forbidden', field: 'subject.set.scope' });
  });

  it('lets a set under no org hold a role anywhere', async () => {
    await domainWith(['org']);
    ok(await d.admin.execute(alice, [grant(GROUP_MEMBERS, 'org.admin', O2)]));
  });

  it('checks nothing without the key', async () => {
    await domainWith();
    ok(await d.admin.execute(alice, [grant(ORG_MEMBERS, 'org.admin', O2)]));
  });
});
