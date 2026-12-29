import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { InvalidArgument, InvalidOperation } from '@spinajs/exceptions';
import type { TestApp } from '@spinajs/testing';
import { TenantExportStore, runAcrossTenants, runInTenant } from '@spinajs/tenancy';

import { TenantCreateCommand } from '../../src/cli/commands/tenant-create.js';
import { TenantDeleteCommand } from '../../src/cli/commands/tenant-delete.js';
import { TenantExportCommand } from '../../src/cli/commands/tenant-export.js';
import { TenantListCommand } from '../../src/cli/commands/tenant-list.js';
import { TenantMigrateCommand } from '../../src/cli/commands/tenant-migrate.js';
import { TenantMigrateResolveCommand } from '../../src/cli/commands/tenant-migrate-resolve.js';
import { TenantResumeCommand } from '../../src/cli/commands/tenant-resume.js';
import { TenantSuspendCommand } from '../../src/cli/commands/tenant-suspend.js';
import { TENANCY_BRIDGES_TABLE, TenantLifecycleEvents } from '../../src/index.js';
import { recordKnownBridges } from '../../src/lifecycle/known-bridges.js';
import { requireRow, tenancyDriver } from '../../src/lifecycle/record.js';
import { clearTenants, seedTenant } from '../support/tenants.js';
import { bootRowApp } from './support/app.js';
import { RecordedEvents } from './support/events.js';
import { MemoryTenantExportStore } from './support/export-store.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

const lines: string[] = [];
const quiet = <T extends { Print: (line: string) => void }>(command: T): T => Object.assign(command, { Print: (line: string) => void lines.push(line) });

describe('the tenant:* commands', function () {
  this.timeout(30_000);
  let app: TestApp;

  before(async () => {
    app = await bootRowApp({}, (c) => {
      c.register(MemoryTenantExportStore).as(TenantExportStore);
      c.register(RecordedEvents).as(TenantLifecycleEvents);
    });
  });

  after(async () => {
    await app?.dispose();
  });

  beforeEach(async () => {
    await clearTenants();
    await (await tenancyDriver()).del().from(TENANCY_BRIDGES_TABLE).where(true);
    MemoryTenantExportStore.clear();
    RecordedEvents.clear();
    lines.length = 0;
  });

  it('creates, lists, suspends, resumes and migrates a tenant', async () => {
    await quiet(new TenantCreateCommand()).execute('acme', { slug: 'acme-ltd', name: 'Acme Ltd', domain: ['acme.example'], settings: '{}' });
    expect(lines.pop()).to.eq('provisioned acme  active  acme-ltd  -  acme.example  Acme Ltd');

    await quiet(new TenantSuspendCommand()).execute('acme', { reason: 'unpaid' });
    await quiet(new TenantListCommand()).execute({ state: ['suspended'] });
    expect(lines.splice(-2)).to.deep.eq(['acme  suspended  acme-ltd  -  acme.example  Acme Ltd', '1 tenant(s)']);
    await quiet(new TenantListCommand()).execute({});
    expect(lines.splice(-2)).to.deep.eq(['acme  suspended  acme-ltd  -  acme.example  Acme Ltd', '1 tenant(s)']);

    await quiet(new TenantResumeCommand()).execute('acme');
    await quiet(new TenantMigrateCommand()).execute('acme');
    expect(lines.pop()).to.eq('acme: skipped');
  });

  it('resolves a migration only with exactly one of --applied and --rolled-back, and only of a tenant with a schema', async () => {
    const resolve = (id: string, options: { applied?: boolean; rolledBack?: boolean }) => quiet(new TenantMigrateResolveCommand()).execute(id, 'Invoice_2026_12_05_00_00_00', options);
    for (const options of [{}, { applied: false }, { applied: true, rolledBack: true }, { applied: false, rolledBack: false }]) {
      await expect(resolve('nobody', options), JSON.stringify(options)).to.be.rejectedWith(InvalidArgument, 'give exactly one of --applied and --rolled-back');
    }
    await seedTenant({ id: 'acme' });
    await expect(resolve('acme', { rolledBack: true })).to.be.rejectedWith(InvalidOperation, 'tenant "acme" has no schema of its own; resolve its migrations with migrate-resolve');
    expect(lines).to.deep.eq([]);
  });

  it('exports and deletes, the deletion only with the id confirmed', async () => {
    await seedTenant({ id: 'acme', state: 'suspended' });
    await quiet(new TenantExportCommand()).execute('acme', { fs: 'exports', path: 'acme-final' });
    expect(lines.pop()).to.match(/^exported acme to exports:acme-final \(\d+ model\(s\), 0 part\(s\)\)$/);

    await expect(quiet(new TenantDeleteCommand()).execute('acme', { reason: 'gone', confirm: 'acm' })).to.be.rejectedWith(InvalidArgument, 'confirm the deletion with --confirm acme');
    expect((await requireRow('acme')).state).to.eq('suspended');
    await quiet(new TenantDeleteCommand()).execute('acme', { reason: 'gone', confirm: 'acme', keepExport: true });
    expect((await requireRow('acme')).state).to.eq('deleted');
    expect(lines.pop()).to.eq('deleted acme');
    expect(RecordedEvents.events.find((event) => event.action === 'tenant.delete' && event.outcome === 'ok')?.reason).to.eq('gone');
    expect(RecordedEvents.events.find((event) => event.action === 'tenant.delete')?.data).to.deep.include({ keepExport: true });
  });

  it('leaves a bridge the application no longer has only when --leave-bridge names it', async () => {
    await seedTenant({ id: 'acme', state: 'suspended' });
    await recordKnownBridges(['test:gone'], Date.now());

    await expect(quiet(new TenantDeleteCommand()).execute('acme', { reason: 'gone', confirm: 'acme' })).to.be.rejectedWith(InvalidOperation, 'is named with leaveBridges (tenant:delete --leave-bridge <module>)');
    expect((await requireRow('acme')).state).to.eq('suspended');
    await quiet(new TenantDeleteCommand()).execute('acme', { reason: 'gone', confirm: 'acme', leaveBridge: ['test:gone'] });
    expect((await requireRow('acme')).state).to.eq('deleted');
    expect(RecordedEvents.events.find((event) => event.action === 'tenant.delete')?.data).to.deep.include({ keepExport: false });
  });

  it('refuses to run inside a --tenant or --all-tenants scope, and a list state it does not know', async () => {
    await seedTenant({ id: 'globex', state: 'suspended' });
    const scoped: [string, string, () => Promise<void>][] = [
      ['tenant:create', 'acts on the tenant its argument names', () => quiet(new TenantCreateCommand()).execute('x', {})],
      ['tenant:list', 'reads every tenant', () => quiet(new TenantListCommand()).execute({})],
      ['tenant:suspend', 'acts on the tenant its argument names', () => quiet(new TenantSuspendCommand()).execute('globex', { reason: 'x' })],
      ['tenant:resume', 'acts on the tenant its argument names', () => quiet(new TenantResumeCommand()).execute('globex')],
      ['tenant:migrate', 'acts on the tenant its argument names', () => quiet(new TenantMigrateCommand()).execute('globex')],
      ['tenant:migrate-resolve', 'acts on the tenant its argument names', () => quiet(new TenantMigrateResolveCommand()).execute('globex', 'Invoice_2026_12_05_00_00_00', { applied: true })],
      ['tenant:export', 'acts on the tenant its argument names', () => quiet(new TenantExportCommand()).execute('globex', { fs: 'exports', path: 'p' })],
      ['tenant:delete', 'acts on the tenant its argument names', () => quiet(new TenantDeleteCommand()).execute('globex', { reason: 'x', confirm: 'globex' })],
    ];
    for (const [name, acts, run] of scoped) {
      await expect(runInTenant('globex', run), name).to.be.rejectedWith(InvalidOperation, `${name} ${acts}; run it without --tenant`);
      await expect(runAcrossTenants('cleanup', run), name).to.be.rejectedWith(InvalidOperation, `${name} ${acts}; run it without --all-tenants`);
    }
    expect((await requireRow('globex')).state).to.eq('suspended');
    expect(lines).to.deep.eq([]);
    await expect(quiet(new TenantListCommand()).execute({ state: ['frozen'] })).to.be.rejectedWith(InvalidArgument, 'frozen is not a tenant state');
    await expect(quiet(new TenantCreateCommand()).execute('x', { settings: '[1]' })).to.be.rejectedWith(InvalidArgument, '--settings is a JSON object');
  });
});
