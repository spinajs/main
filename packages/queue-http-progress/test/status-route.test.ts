import 'mocha';

import { expect } from 'chai';
import sinon from 'sinon';
import { DI } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { JobsController } from '../src/controllers/JobsControllers.js';
import type { IJobStatusResponse } from '../src/models/JobEntry.js';
import { JobModel } from '@spinajs/queue';
import { AuthzDomains, SYSTEM } from '@spinajs/authz';
import type { AuthzService, Principal } from '@spinajs/authz';
import { fixtureDsl, userPrincipal } from '@spinajs/authz-testing';
import type { HarnessSession, SetupContext, World } from '@spinajs/authz-testing';

import { statusHarness } from './support/status-harness.js';

const { combine, permit, relation, staticModel } = fixtureDsl;
const alice = userPrincipal('alice');
const bob = userPrincipal('bob');
const carol = userPrincipal('carol');

const world: World = {
  permissions: [],
  principals: { alice, bob, carol },
  combine: combine('deny-overrides', 'm1'),
  models: [staticModel('m1', { votes: (req) => (req.permission !== 'job:read' ? {} : req.principal.id === 'carol' ? permit() : permit(relation('owner'))) })],
  lane: {
    queue: {
      records: [
        { id: 'j1', job: 'export', initiator: { type: 'user', id: 'alice' }, status: 'success' },
        { id: 'j2', job: 'export', initiator: { type: 'user', id: 'bob' }, status: 'executing' },
      ],
    },
  },
};

interface JobHooks {
  authzOf(req: unknown): Promise<AuthzService>;
  canRead(req: unknown, row: JobModel): Promise<boolean>;
}

const requestOf = (domain: string | undefined, principal?: Principal) => ({ storage: { Principal: principal, AuthzHttpRoute: domain === undefined ? undefined : { domain } } });

describe('GET jobs/v1/:jobId/status', () => {
  const harness = statusHarness();
  let session: HarnessSession;
  let scope: IContainer;

  before(() => harness.beforeAll?.());
  after(() => harness.afterAll?.());
  beforeEach(async () => {
    session = await harness.setup(world, { id: 'B30', part: 'status', case: 'status-route', title: 'status-route', facets: ['engine', 'http', 'queue'] } as SetupContext);
    scope = DI.child();
  });
  afterEach(async () => {
    await scope.dispose();
    await session.dispose();
  });

  const hooks = async () => (await scope.resolve(JobsController)) as unknown as JobHooks;

  const get = (jobId: string, who?: typeof alice) => session.lane!.http!.request({ method: 'GET', path: `/jobs/v1/${jobId}/status`, ...(who ? { principal: who } : {}) });

  it('answers another user and an unknown job identically', async () => {
    const denied = await get('j2', alice);
    const unknown = await get('nope', alice);
    expect(denied.status).to.equal(404);
    // Only the echoed id may differ.
    const shape = (r: { status: number; body: unknown }, id: string) => JSON.parse(JSON.stringify(r).split(id).join('<id>'));
    expect(shape(unknown, 'nope')).to.deep.equal(shape(denied, 'j2'));
  });

  it('answers the owner of each job, from a row loaded as SYSTEM', async () => {
    const runAs = sinon.spy(session.authz as unknown as AuthzService, 'runAs');
    expect((await get('j1', alice)).status).to.equal(200);
    expect(runAs.calledWith(SYSTEM, 'job-status:load')).to.equal(true);
    const running = await get('j2', bob);
    expect(running.status).to.equal(200);
    expect(running.body).to.include({ jobId: 'j2', status: 'executing', finishedAt: null });
  });

  it('lets an unconditional holder read any job and gets 404 for an unknown one', async () => {
    expect((await get('j2', carol)).status).to.equal(200);
    expect((await get('nope', carol)).status).to.equal(404);
  });

  it('sends the last error only for a job that failed or waits for its retry', async () => {
    const authz = session.authz as unknown as AuthzService;
    const sent: Record<string, string | undefined> = {};
    for (const Status of ['created', 'executing', 'retrying', 'success', 'error', 'dead'] as const) {
      await authz.runAs(SYSTEM, 'test', async () => {
        await JobModel.update({ Status, Progress: 75, LastError: 'no space left' }).where('JobId', 'j1');
      });
      const body = (await get('j1', alice)).body as IJobStatusResponse;
      expect(body).to.include({ status: Status, progress: 75 });
      sent[Status] = body.error;
    }
    expect(sent).to.deep.equal({ created: undefined, executing: undefined, retrying: 'no space left', success: undefined, error: 'no space left', dead: 'no space left' });
  });

  it('refuses a request without a principal', async () => {
    expect((await get('j1')).status).to.equal(401);
  });

  it('canRead alone denies another user row and allows the owner, without the ORM scope', async () => {
    const authz = session.authz as unknown as AuthzService;
    const row = (await authz.runAs(SYSTEM, 'test', () => JobModel.where({ JobId: 'j1' }).first()))!;
    const controller = await hooks();
    const check = (who: typeof alice) => controller.canRead(requestOf('test', who), row);
    expect(await check(bob)).to.equal(false);
    expect(await check(alice)).to.equal(true);
    expect(await check(carol)).to.equal(true);
  });

  it('asks the AuthzDomains of its container for the domain of the route, root without one', async () => {
    scope.register(() => ({ service: (asked: string) => Promise.resolve({ asked }) })).as(AuthzDomains);
    const controller = await hooks();
    const asked = await Promise.all(['root', 'test', undefined].map(async (domain): Promise<unknown> => Reflect.get(await controller.authzOf(requestOf(domain)), 'asked')));
    expect(asked).to.deep.equal(['root', 'test', 'root']);
  });
});
