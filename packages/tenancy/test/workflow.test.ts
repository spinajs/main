import 'mocha';
import { expect } from 'chai';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { currentPrincipal, runWithPrincipal } from '@spinajs/authz';
import { DI } from '@spinajs/di';
import type { Principal } from '@spinajs/principal';
import type { TestApp } from '@spinajs/testing';
import type { WorkflowInstanceRef } from '@spinajs/workflow';
import { TenantMismatch, TenantRequired, TenantUnavailable, runAcrossTenants, runInTenant, tenantScope } from '../src/index.js';
import { TenantWorkflowTenancy } from '../src/workflow.js';
import { tenancyApp } from './support/app.js';

const TENANTS = [
  { id: 'acme', slug: 'acme', name: 'Acme', state: 'active', domains: [], settings: {} },
  { id: 'globex', slug: 'globex', name: 'Globex', state: 'suspended', domains: [], settings: {} },
];
const ACME: WorkflowInstanceRef = { id: 'wf-1', tenant: 'acme' };
const NO_TENANT: WorkflowInstanceRef = { id: 'wf-2', tenant: null };

const tenancy = (): TenantWorkflowTenancy => DI.resolve(TenantWorkflowTenancy);
const failureOf = (work: Promise<unknown>): Promise<unknown> =>
  work.then(
    () => 'done',
    (err: unknown) => err,
  );

describe('@spinajs/tenancy/workflow', () => {
  let app: TestApp;

  beforeEach(async () => {
    app = await tenancyApp({ tenants: TENANTS });
  });

  afterEach(() => app.dispose());

  it("records the caller's tenant at start, and tells one tenant, no scope and all tenants apart for reads", async () => {
    expect(await runInTenant('acme', () => Promise.resolve([tenancy().tenantForStart(), tenancy().visibility()]))).to.deep.eq(['acme', { kind: 'tenant', id: 'acme' }]);
    expect([tenancy().tenantForStart(), tenancy().visibility()]).to.deep.eq([null, { kind: 'none' }]);
    expect(await runAcrossTenants('ops', () => Promise.resolve([tenancy().tenantForStart(), tenancy().visibility()]))).to.deep.eq([null, { kind: 'all' }]);
    expect(tenancy().entersActivations()).to.eq(true);
  });

  it('lets a tenant reach its own instances, and anyone an instance of no tenant', async () => {
    await runInTenant('acme', async () => {
      tenancy().assertWritable(ACME, 'signal');
      tenancy().assertWritable(NO_TENANT, 'cancel');
    });
    tenancy().assertWritable(NO_TENANT, 'signal');
  });

  it('refuses another tenant and a caller with no scope, and lets the cross-tenant scope through', async () => {
    const mismatch = await failureOf(runInTenant('acme', async () => tenancy().assertWritable({ id: 'wf-9', tenant: 'globex' }, 'signal')));
    expect(mismatch).to.be.instanceOf(TenantMismatch);
    expect(String(mismatch)).to.contain(`cannot signal workflow instance 'wf-9' from tenant "acme": it belongs to another tenant`);
    expect(() => tenancy().assertWritable(ACME, 'retry')).to.throw(TenantRequired, /belongs to tenant "acme"; retry it inside runInTenant/);
    await runAcrossTenants('support ticket 88', async () => tenancy().assertWritable(ACME, 'cancel'));
  });

  it('logs a write across all tenants with its reason', async () => {
    const logged: unknown[][] = [];
    const watched = new TenantWorkflowTenancy();
    Object.defineProperty(watched, 'Log', { value: { info: (...args: unknown[]) => void logged.push(args) } });
    await runAcrossTenants('support ticket 88', async () => watched.assertWritable(ACME, 'cancel'));
    expect(logged).to.deep.eq([[{ instance: 'wf-1', tenant: 'acme', action: 'cancel', reason: 'support ticket 88' }, 'Workflow instance ${instance} of tenant ${tenant}: ${action} across tenants (${reason})']]);
  });

  it('runs an activation inside its tenant once admitted, and one of no tenant with no scope', async () => {
    expect(await tenancy().aroundActivation(ACME, async () => tenantScope())).to.deep.include({ kind: 'tenant' });
    expect((await tenancy().aroundActivation(ACME, async () => tenantScope())) ?? {}).to.have.nested.property('tenant.id', 'acme');
    expect(await runInTenant('acme', () => tenancy().aroundActivation(NO_TENANT, async () => tenantScope()))).to.eq(undefined);

    const refused = await failureOf(tenancy().aroundActivation({ id: 'wf-3', tenant: 'globex' }, async () => 'ran'));
    if (!(refused instanceof TenantUnavailable)) throw new Error(`expected TenantUnavailable, got ${String(refused)}`);
    expect(refused.reason).to.eq('inactive');
  });

  it('runs an activation as no principal, whoever drives the engine', async () => {
    const user: Principal = { type: 'user', id: 'u1', authenticated: true, source: 'test', attributes: { tenants: ['acme'] } };
    expect(await runWithPrincipal(user, () => tenancy().aroundActivation(ACME, async () => currentPrincipal().type))).to.eq('unattended');
  });
});

describe('@spinajs/tenancy/workflow: loaded alone', function () {
  this.timeout(120000);

  it('admits the tenant of an activation in a process that imports nothing else of the package', async () => {
    const args = ['--no-warnings', '--loader', 'ts-node/esm', '--experimental-specifier-resolution=node', 'test/support/workflow-subpath.ts'];
    const { stdout } = await promisify(execFile)(process.execPath, args, { cwd: new URL('..', import.meta.url), env: { ...process.env, TS_NODE_PROJECT: 'tsconfig.json' } });
    expect(JSON.parse(stdout.trim().split('\n').pop() ?? '')).to.deep.eq({ tenant: 'acme', error: null });
  });
});
