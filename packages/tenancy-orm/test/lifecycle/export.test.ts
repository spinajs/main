import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { InvalidArgument, InvalidOperation, ResourceDuplicated } from '@spinajs/exceptions';
import type { TestApp } from '@spinajs/testing';
import { TenantDataPart, TenantExportStore, TenantSwitchDenied, currentTenant, runInTenant } from '@spinajs/tenancy';
import type { TenantDataPartContext, TenantExportTarget, TenantExportWriter } from '@spinajs/tenancy';

import { DefaultTenantLifecycle, EXPORT_FORMAT, TenantLifecycle, TenantModel, TenantSystemScope } from '../../src/index.js';
import type { LifecycleLease } from '../../src/lifecycle/lease.js';
import { requireRow, tenancyDriver } from '../../src/lifecycle/record.js';
import { clearTenants, seedTenant } from '../support/tenants.js';
import { bootRowApp } from './support/app.js';
import { MemoryTenantExportStore } from './support/export-store.js';
import { LcCustomer, LcMemo, LcOrder, LcOrderLine } from './support/models.js';

class RecordingSystemScope extends TenantSystemScope {
  public static readonly entered: string[] = [];

  public run<T>(fn: () => Promise<T>): Promise<T> {
    RecordingSystemScope.entered.push(currentTenant()?.id ?? '-');
    return fn();
  }
}

chai.use(chaiAsPromised);
const expect = chai.expect;

class NotesPart extends TenantDataPart {
  public static fail = false;
  public readonly name = 'notes';
  public readonly order = 1;
  public readonly module = 'test:notes';

  public purge(): Promise<void> {
    return Promise.resolve();
  }

  public override async export(context: TenantDataPartContext, _target: TenantExportTarget, writer: TenantExportWriter): Promise<number> {
    if (NotesPart.fail) throw new Error('notes failed');
    await writer.write('parts/notes.json', JSON.stringify({ tenant: context.tenant.id }));
    return 2;
  }
}

async function fill(tenant: string, lines: number): Promise<void> {
  await runInTenant(tenant, async () => {
    await LcCustomer.insert({ name: `${tenant} customer`, country_id: null });
    const [customer] = await LcCustomer.all();
    await LcOrder.insert({ customer_id: customer.Id, code: `${tenant}-1` });
    const [order] = await LcOrder.all();
    await LcOrderLine.insert(Array.from({ length: lines }, (_v, i) => ({ order_id: order.Id, sku: `sku-${i}` })));
  });
}

const lines = (key: string): string[] => MemoryTenantExportStore.files.get(key) ?? [];

describe('exporting a tenant', function () {
  this.timeout(60_000);
  let app: TestApp;
  let lifecycle: TenantLifecycle;

  before(async () => {
    app = await bootRowApp({}, (c) => {
      c.register(MemoryTenantExportStore).as(TenantExportStore);
      c.register(NotesPart).as(TenantDataPart);
      c.register(RecordingSystemScope).as(TenantSystemScope);
    });
    lifecycle = await app.resolve(TenantLifecycle);
  });

  after(async () => {
    await app?.dispose();
  });

  beforeEach(async () => {
    await clearTenants();
    MemoryTenantExportStore.clear();
    for (const model of [LcOrderLine, LcOrder, LcCustomer]) await model.destroy().where(true).acrossTenants('test cleanup');
    // destroy() of a @SoftDelete model only marks the rows
    const driver = await tenancyDriver();
    for (const tenant of ['acme', 'globex']) await runInTenant(tenant, async () => void (await driver.del().from('lc_memo')));
    RecordingSystemScope.entered.length = 0;
  });

  it('writes one JSON Lines file per tenant model with the rows of that tenant only, the parts, then the manifest', async () => {
    await seedTenant({ id: 'acme', state: 'suspended' });
    await seedTenant({ id: 'globex' });
    await fill('acme', 1201);
    await fill('globex', 3);

    const report = await lifecycle.export('acme', { fs: 'exports', path: 'acme-final' });

    expect(report.models).to.deep.eq([
      { model: 'LcCustomer', file: 'models/LcCustomer.jsonl', rows: 1 },
      { model: 'LcOrder', file: 'models/LcOrder.jsonl', rows: 1 },
      { model: 'LcMemo', file: 'models/LcMemo.jsonl', rows: 0 },
      { model: 'LcOrderLine', file: 'models/LcOrderLine.jsonl', rows: 1201 },
    ]);
    expect(RecordingSystemScope.entered).to.deep.eq(['-']);
    expect(report.parts).to.deep.eq([{ part: 'notes', items: 2 }]);
    const exported = lines('exports:acme-final/models/LcOrderLine.jsonl').map((line) => JSON.parse(line) as { tenant_id: string; sku: string });
    expect(exported).to.have.length(1201);
    expect(new Set(exported.map((row) => row.tenant_id))).to.deep.eq(new Set(['acme']));
    expect(new Set(exported.map((row) => row.sku)).size).to.eq(1201);
    const manifest = JSON.parse(lines('exports:acme-final/manifest.json')[0]) as { format: string; tenant: { id: string }; models: unknown[] };
    expect(manifest).to.deep.include({ format: EXPORT_FORMAT });
    expect(manifest.tenant.id).to.eq('acme');
    expect(manifest.models).to.deep.eq(report.models);
    expect([...MemoryTenantExportStore.scopes]).to.deep.eq(['acme']);
    expect((await requireRow('acme')).lifecycleRecord().exports).to.deep.eq([{ fs: 'exports', path: 'acme-final', at: report.at }]);
  });

  it('never overwrites an export, and refuses a target it cannot use', async () => {
    await seedTenant({ id: 'acme' });
    await lifecycle.export('acme', { fs: 'exports', path: 'acme' });
    await expect(lifecycle.export('acme', { fs: 'exports', path: 'acme' })).to.be.rejectedWith(ResourceDuplicated);
    await lifecycle.export('acme', { fs: 'exports', path: 'acme-2' });
    expect((await requireRow('acme')).lifecycleRecord().exports?.map((e) => e.path)).to.deep.eq(['acme', 'acme-2']);
    await expect(runInTenant('acme', () => lifecycle.export('acme', { fs: 'exports', path: 'x' }))).to.be.rejectedWith(TenantSwitchDenied);
    await expect(lifecycle.export('acme', { fs: 'exports', path: '../other' })).to.be.rejectedWith(InvalidArgument, 'an export path is relative and stays inside its provider');
    await expect(lifecycle.export('acme', { fs: '', path: 'x' })).to.be.rejectedWith(InvalidArgument, 'an export names a file provider');
  });

  it('refuses a tenant that is not active or suspended', async () => {
    await seedTenant({ id: 'fresh', state: 'provisioning' });
    await expect(lifecycle.export('fresh', { fs: 'exports', path: 'fresh' })).to.be.rejectedWith(InvalidOperation, 'only an active or suspended tenant is exported');
  });

  it('checks the state again under the lease', async () => {
    class DeletedMeanwhile extends DefaultTenantLifecycle {
      protected override async leased<T>(id: string, fn: (lease: LifecycleLease) => Promise<T>): Promise<T> {
        await TenantModel.update({ state: 'deleting' }).where('id', id);
        return super.leased(id, fn);
      }
    }
    await seedTenant({ id: 'acme', state: 'suspended' });
    await expect(new DeletedMeanwhile().export('acme', { fs: 'exports', path: 'late' })).to.be.rejectedWith(InvalidOperation, 'tenant "acme" is deleting');
    expect(MemoryTenantExportStore.files.size).to.eq(0);
    expect((await requireRow('acme')).lifecycleRecord().exports).to.eq(undefined);
  });

  it('leaves no manifest when a step fails, and never writes into the folder of a stopped export', async () => {
    await seedTenant({ id: 'acme', state: 'suspended' });
    await fill('acme', 3);
    NotesPart.fail = true;
    try {
      await expect(lifecycle.export('acme', { fs: 'exports', path: 'stopped' })).to.be.rejectedWith('notes failed');
    } finally {
      NotesPart.fail = false;
    }
    expect(MemoryTenantExportStore.files.has('exports:stopped/manifest.json')).to.eq(false);
    expect((await requireRow('acme')).lifecycleRecord().exports).to.eq(undefined);
    await expect(lifecycle.export('acme', { fs: 'exports', path: 'stopped' })).to.be.rejectedWith(ResourceDuplicated);
  });

  it('exports the soft-deleted rows of the tenant too', async () => {
    await seedTenant({ id: 'acme', state: 'suspended' });
    await seedTenant({ id: 'globex' });
    await runInTenant('globex', () => LcMemo.insert({ text: 'globex' }));
    await runInTenant('acme', async () => {
      await LcMemo.insert([{ text: 'kept' }, { text: 'gone' }]);
      const [, gone] = await LcMemo.all();
      await gone.destroy();
    });

    await lifecycle.export('acme', { fs: 'exports', path: 'memos' });

    const memos = lines('exports:memos/models/LcMemo.jsonl').map((line) => JSON.parse(line) as { text: string; DeletedAt: string | null });
    expect(memos.map((m) => [m.text, m.DeletedAt === null])).to.deep.eq([
      ['kept', true],
      ['gone', false],
    ]);
  });
});
