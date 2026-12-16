import { execFileSync } from 'node:child_process';

import * as chai from 'chai';
import 'mocha';
import { DI } from '@spinajs/di';
import { Orm } from '@spinajs/orm';
import { getScheduleDeclarations } from '@spinajs/scheduler';
import { runAcrossTenants, runInTenant } from '@spinajs/tenancy';
import { Tenant } from '@spinajs/tenancy-orm';

import type { RetentionResult } from '../../src/index.js';
import { PrivacyRetentionTask } from '../../src/scheduler.js';
import { PRIVACY_TENANT_RETENTION_SCHEDULE, PrivacyTenantRetentionTask } from '../../src/tenancy/scheduler.js';
import { Contact, Shipment } from '../models/retention.js';
import { boot, shutdown } from '../support/db.js';

const expect = chai.expect;

type Row = Record<string, unknown>;

const DAY = 24 * 60 * 60 * 1000;
// The task runs at the real clock: 7y retention, so 8 years old is expired and one year old is fresh.
const ago = (days: number): string => new Date(Date.now() - days * DAY).toISOString();

async function addresses(): Promise<Row[]> {
  const driver = (await DI.resolve(Orm)).Connections.get('sqlite');
  if (!driver) throw new Error('no sqlite connection');
  return runAcrossTenants('test read', async () => await driver.select<Row[]>().from('shipments').orderBy('Id'));
}

/** Runs a task's execute as the scheduler's instance does, inside one tenant or none, and keeps what it puts on the run. */
async function execute(task: PrivacyRetentionTask | PrivacyTenantRetentionTask, tenant?: string): Promise<{ out: RetentionResult; results: unknown[] }> {
  const results: unknown[] = [];
  const ctx = { result: (data: unknown): void => void results.push(data) };
  const out = tenant ? await runInTenant(tenant, () => task.execute(ctx)) : await task.execute(ctx);
  return { out, results };
}

describe('retention of tenant models, inside each tenant', function () {
  this.timeout(30000);

  beforeEach(async () => {
    await boot({ scope: false, extra: Shipment, register: () => Tenant()(Shipment) });
    const driver = (await DI.resolve(Orm)).Connections.get('sqlite');
    for (const [tenant, id] of [['acme', 1], ['globex', 3]] as const) {
      await runInTenant(tenant, async () => {
        await driver?.insert().into('shipments').values([
          { Id: id, tenant_id: tenant, DeliveryAddress: `${tenant} old`, CreatedAt: ago(8 * 366) },
          { Id: id + 1, tenant_id: tenant, DeliveryAddress: `${tenant} new`, CreatedAt: ago(366) },
        ]);
      });
    }
  });
  afterEach(shutdown);

  it('is declared daily on the leader, once per active tenant', () => {
    const declared = getScheduleDeclarations().find((d) => d.name === PRIVACY_TENANT_RETENTION_SCHEDULE);
    expect(PRIVACY_TENANT_RETENTION_SCHEDULE).to.eq('privacy.retention.tenants');
    expect(declared?.options).to.deep.eq({ every: '24h', runOn: 'leader', overlap: 'skip', misfire: 'run-once', tenancy: 'each' });
  });

  it("blanks the expired rows of acme inside acme, then of globex inside globex, and puts each result on the run", async () => {
    const acme = await execute(new PrivacyTenantRetentionTask(), 'acme');
    expect(acme.out).to.deep.eq({ blanked: { Shipment: 1 }, deleted: {}, failed: {} });
    expect(acme.results).to.deep.eq([acme.out]);
    expect((await addresses()).map((r) => r.DeliveryAddress)).to.deep.eq([null, 'acme new', 'globex old', 'globex new']);
    expect((await execute(new PrivacyTenantRetentionTask(), 'globex')).out.blanked).to.deep.eq({ Shipment: 1 });
    expect((await addresses()).map((r) => r.DeliveryAddress)).to.deep.eq([null, 'acme new', null, 'globex new']);
  });

  it('leaves the global models out of the tenant run', async () => {
    await boot({ scope: false, extra: [Shipment, Contact], register: () => Tenant()(Shipment) });
    const driver = (await DI.resolve(Orm)).Connections.get('sqlite');
    if (!driver) throw new Error('no sqlite connection');
    await driver.insert().into('contacts').values([{ Id: 1, Phone: '+48 600 000 001', Handle: 'h1', CreatedAt: ago(3 * 366), UpdatedAt: ago(3 * 366) }]);
    await runInTenant('acme', async () => await driver.insert().into('shipments').values([{ Id: 1, tenant_id: 'acme', DeliveryAddress: 'acme old', CreatedAt: ago(8 * 366) }]));
    expect((await execute(new PrivacyTenantRetentionTask(), 'acme')).out.blanked).to.deep.eq({ Shipment: 1 });
    expect((await driver.select<Row[]>().from('contacts'))[0]).to.include({ Handle: 'h1' });
  });

  // Other test files register the tenant scope in this process, so the import of the subpath is checked in a fresh one, against lib/.
  it('registers the tenant scope on its own, in a process that imports nothing else', () => {
    const script = [
      "const { DI } = await import('@spinajs/di');",
      "const { PersonalDataScope } = await import('@spinajs/privacy');",
      "await import('@spinajs/privacy/tenancy/scheduler');",
      'process.stdout.write((DI.getRegisteredTypes(PersonalDataScope) ?? []).map((t) => t.name).join(","));',
    ].join('\n');
    const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' });
    expect(out.split(',').at(-1)).to.eq('TenantPersonalDataScope');
  });

  it('leaves tenant models out of the global task', async () => {
    const { out } = await execute(new PrivacyRetentionTask());
    expect(out.blanked).to.not.have.property('Shipment');
    expect((await addresses()).map((r) => r.DeliveryAddress)).to.deep.eq(['acme old', 'acme new', 'globex old', 'globex new']);
  });

  it('refuses to run outside a tenant', async () => {
    const err = await new PrivacyTenantRetentionTask().execute({ result: () => undefined }).then(() => undefined, (e: unknown) => e);
    expect(String(err)).to.match(/inside one tenant/);
  });
});
