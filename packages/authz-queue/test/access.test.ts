import 'mocha';

import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { GLOBAL } from '@spinajs/authz';
import type { Ceiling, ResourceRef } from '@spinajs/authz';
import { MemoryAssignmentStore, MemoryRoleStore, RbacModel } from '@spinajs/authz-rbac';
import type { Assignment, RoleDef } from '@spinajs/authz-rbac';
import { testHost } from '@spinajs/authz-testing';
import { Job, QueueJob } from '@spinajs/queue';

import { AuthzQueueHook, InitiatorPrincipalFactory, JobAccessDenied, StampedInitiatorPrincipalFactory } from '../src/index.js';

@Job({ runAs: 'initiator', access: 'report:run' })
class RebuildReports extends QueueJob {
  async execute() {
    return 1;
  }
}

@Job({ runAs: 'initiator', access: 'report:run', resource: () => GLOBAL })
class RebuildEveryReport extends QueueJob {
  async execute() {
    return 1;
  }
}

@Job({ runAs: 'initiator', access: 'report:run', resource: (job: RebuildOrgReports) => ({ type: 'org', id: job.OrgId }) })
class RebuildOrgReports extends QueueJob {
  public OrgId: string;
  async execute() {
    return 1;
  }
}

const ORG_7: ResourceRef = { type: 'org', id: 'org-7' };

const role = (name: string, extra: Partial<RoleDef> = {}): RoleDef => ({ name, extends: [], grants: [{ permission: 'report:run' }], assignable: true, source: 'test', ...extra });
const held = (user: string, name: string, scope: ResourceRef): Assignment => ({ id: `${user}-${name}`, subject: { type: 'user', id: user }, role: name, scope, source: 'test' });

describe('AuthzQueueHook: what @Job({ access }) accepts from authz-rbac', () => {
  let hook: AuthzQueueHook;

  const forget = (): void => {
    DI.uncache(AuthzQueueHook);
    DI.uncache(InitiatorPrincipalFactory);
    DI.uncache(StampedInitiatorPrincipalFactory);
  };

  before(async () => {
    const cfg = await testHost.installHost();
    cfg.set(['authz', 'queue'], { domain: 'root', systemTask: 'deny', stampedInitiatorWarning: false });
    cfg.set(['authz', 'permissions', 'report:run'], { types: ['report', 'org'] });
    // Importing the package makes QueueChangeBus the bus, which would retry against a queue this test has not configured.
    cfg.set(['authz', 'bus'], { service: 'InProcessChangeBus' });
    const roles = [role('reporter'), role('author', { grants: [{ permission: 'report:run', relation: 'owner' }] }), role('barred', { deny: true })];
    const assignments = [held('regional', 'reporter', ORG_7), held('chief', 'reporter', GLOBAL), held('author', 'author', GLOBAL), held('limited', 'reporter', GLOBAL), held('limited', 'barred', ORG_7)];
    testHost.activate(DI.RootContainer, 'root', new RbacModel({ roles: new MemoryRoleStore(roles), assignments: new MemoryAssignmentStore(assignments) }));
    forget();
    hook = await DI.resolve<AuthzQueueHook>(AuthzQueueHook);
  });

  after(async () => {
    forget();
    await testHost.uninstallHost();
  });

  /** What the job answers when `user` queued it, or the error the hook refused it with. */
  const handle = (job: QueueJob, user: string, ceiling?: Ceiling): Promise<unknown> => {
    job.Initiator = { type: 'user', id: user, ...(ceiling ? { ceiling } : {}) };
    return hook.aroundHandle<unknown>(job, async () => 'ran').catch((err: unknown) => err);
  };
  const refusal = async (outcome: Promise<unknown>): Promise<string> => {
    const err = await outcome;
    expect(err).to.be.instanceOf(JobAccessDenied);
    return err instanceof Error ? err.message : '';
  };

  it('runs a job without a resource for a role held at $global', async () => {
    expect(await handle(new RebuildReports(), 'chief')).to.equal('ran');
  });

  it('refuses it to a role held in one org, to an owner-only grant and to a token limited to one org', async () => {
    const message = 'access_denied: job RebuildReports needs report:run on report (conditional)';
    expect(await refusal(handle(new RebuildReports(), 'regional'))).to.equal(message);
    expect(await refusal(handle(new RebuildReports(), 'author'))).to.equal(message);
    expect(await refusal(handle(new RebuildReports(), 'chief', { resources: [ORG_7] }))).to.equal(message);
  });

  it('runs the job of the org the role is held in, and no other', async () => {
    expect(await handle(Object.assign(new RebuildOrgReports(), { OrgId: 'org-7' }), 'regional')).to.equal('ran');
    expect(await refusal(handle(Object.assign(new RebuildOrgReports(), { OrgId: 'org-8' }), 'regional'))).to.contain('on org:org-8 (no_access)');
  });

  it('a null id in the payload does not widen the check to every org', async () => {
    expect(await refusal(handle(Object.assign(new RebuildOrgReports(), { OrgId: null }), 'regional'))).to.contain('on org (conditional)');
  });

  it('a global role barred in one org passes on $global, not on the bare type', async () => {
    expect(await refusal(handle(new RebuildReports(), 'limited'))).to.contain('on report (conditional)');
    expect(await handle(new RebuildEveryReport(), 'limited')).to.equal('ran');
    expect(await refusal(handle(new RebuildEveryReport(), 'regional'))).to.contain('on $global (no_access)');
  });
});
