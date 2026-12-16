import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { DI } from '@spinajs/di';
import { InvalidOperation } from '@spinajs/exceptions';
import type { TestApp } from '@spinajs/testing';

import { DefaultTenantLifecycle, TenantDomainService, TenantSettingsService, TenantStateConflict, TenantStateService } from '../../src/index.js';
import { clearTenants, seedTenant } from '../support/tenants.js';
import { bootRowApp, seedLifecycle } from './support/app.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

const refusalOf = (work: Promise<unknown>): Promise<unknown> =>
  work.then(
    () => 'done',
    (err: unknown) => err,
  );

const STARTED_DELETE = { operation: { kind: 'delete' as const, done: [], startedAt: '2026-12-01T00:00:00.000Z', reason: 'contract ended' } };

describe('a lifecycle call refused by the state of the tenant', function () {
  this.timeout(60_000);
  let app: TestApp;
  let lifecycle: DefaultTenantLifecycle;

  before(async () => {
    app = await bootRowApp({ config: { overridable: ['theme'] } });
  });

  after(async () => {
    await app?.dispose();
  });

  beforeEach(async () => {
    await clearTenants();
    lifecycle = new DefaultTenantLifecycle();
  });

  const conflict = async (work: () => Promise<unknown>, message: string): Promise<void> => {
    const err = await refusalOf(work());
    expect(err, message).to.be.instanceOf(TenantStateConflict);
    expect(err).to.be.instanceOf(InvalidOperation);
    expect(err).to.have.property('message').that.includes(message);
  };

  it('throws TenantStateConflict from every lifecycle operation the state refuses', async () => {
    await seedTenant({ id: 'live' });
    await seedTenant({ id: 'paused', state: 'suspended' });
    await seedTenant({ id: 'gone', state: 'deleted' });
    await seedTenant({ id: 'going', state: 'deleting' });

    await conflict(() => lifecycle.delete('live', { reason: 'x' }), 'is active; suspend it first');
    await conflict(() => lifecycle.suspend('paused', 'x'), 'is already suspended');
    await conflict(() => lifecycle.suspend('gone', 'x'), 'cannot go from deleted to suspended');
    await conflict(() => lifecycle.resume('live'), 'only a suspended tenant resumes');
    await conflict(() => lifecycle.migrate('gone'), 'a tenant on its way out is not migrated');
    await conflict(() => lifecycle.resolveMigration('gone', 'Some_2026_01_01_00_00_00', 'applied'), 'a tenant on its way out is not migrated');
    await conflict(() => lifecycle.export('going', { fs: 'exports', path: 'going' }), 'only an active or suspended tenant is exported');
    await conflict(() => lifecycle.provision({ id: 'paused', slug: 'paused', name: 'paused', domains: [] }), 'only a provisioning that did not finish is provisioned again');
  });

  it('throws TenantStateConflict when a deletion started or another operation holds the tenant', async () => {
    await seedTenant({ id: 'paused', state: 'suspended' });
    await seedLifecycle('paused', STARTED_DELETE);
    await conflict(() => lifecycle.resume('paused'), 'a deletion is finished, not resumed');

    await seedTenant({ id: 'busy', state: 'provisioning' });
    await seedLifecycle('busy', STARTED_DELETE);
    await conflict(() => lifecycle.provision({ id: 'busy', slug: 'busy', name: 'busy', domains: [] }), 'is in the middle of delete; finish it before provision');
  });

  it('throws TenantStateConflict from the services that change a tenant on its way out', async () => {
    await seedTenant({ id: 'gone', state: 'deleted' });
    await conflict(() => DI.resolve(TenantDomainService).set('gone', ['gone.example']), 'its domains are not changed any more');
    await conflict(() => DI.resolve(TenantSettingsService).set('gone', 'theme', 'dark'), 'its settings are not changed any more');
    await conflict(() => DI.resolve(TenantStateService).transition('gone', 'active'), 'cannot go from deleted to active');
  });

  it('keeps a refusal that is no matter of state a plain InvalidOperation', async () => {
    await seedTenant({ id: 'live' });
    const err = await refusalOf(lifecycle.resolveMigration('live', 'Some_2026_01_01_00_00_00', 'applied'));
    expect(err).to.be.instanceOf(InvalidOperation).and.not.be.instanceOf(TenantStateConflict);
    expect(err).to.have.property('message').that.includes('has no schema of its own');
  });
});
