import 'mocha';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { DI } from '@spinajs/di';
import { InvalidArgument, InvalidOperation } from '@spinajs/exceptions';
import { Orm, OrmMigrationGuard } from '@spinajs/orm';
import type { TestApp } from '@spinajs/testing';
import { TenantDataPart, TenantExportStore, currentTenant, runInTenant } from '@spinajs/tenancy';
import type { TenantDataPartContext } from '@spinajs/tenancy';

import { DefaultTenantLifecycle, TENANCY_BRIDGES_TABLE, TenancyBridges_2026_12_03_00_00_00, TenantLifecycle, TenantLifecycleEvents, knownBridges, recordProcessBridges } from '../../src/index.js';
import type { LifecycleOperationKind, LifecycleSteps } from '../../src/index.js';
import { recordKnownBridges } from '../../src/lifecycle/known-bridges.js';
import { requireRow, tenancyDriver } from '../../src/lifecycle/record.js';
import type { TenantModel } from '../../src/models/TenantModel.js';
import { clearTenants, seedTenant } from '../support/tenants.js';
import { bootMigratedApp, bootRowApp } from './support/app.js';
import { RecordedEvents } from './support/events.js';
import { MemoryTenantExportStore } from './support/export-store.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

class Present extends TenantDataPart {
  public static readonly seen: string[] = [];
  public readonly name = 'present';
  public readonly order = 1;
  public readonly module = 'test:present';

  public purge(context: TenantDataPartContext): Promise<void> {
    Present.seen.push(`${context.tenant.id}@${currentTenant()?.id ?? '-'}`);
    return Promise.resolve();
  }
}

/** Another process records a bridge after delete() read the installation's record, before the lease is claimed. */
class RecordedMeanwhile extends DefaultTenantLifecycle {
  protected override async operate<T>(id: string, kind: LifecycleOperationKind, reason: string | undefined, body: (steps: LifecycleSteps) => Promise<T>, admit?: (row: TenantModel) => void | Promise<void>): Promise<T> {
    await recordKnownBridges(['test:meanwhile'], Date.now());
    return super.operate(id, kind, reason, body, admit);
  }
}

const forgetKnown = async (): Promise<void> => {
  await (await tenancyDriver()).del().from(TENANCY_BRIDGES_TABLE).where(true);
};

/** Bridges imported after the ORM resolved: a controller file, a module of system.dirs.*. */
abstract class Late extends TenantDataPart {
  public readonly order = 5;

  public purge(): Promise<void> {
    return Promise.resolve();
  }
}
class LateA extends Late {
  public readonly name = 'late-a';
  public readonly module = 'test:late-a';
}
class LateB extends Late {
  public readonly name = 'late-b';
  public readonly module = 'test:late-b';
}
class LateC extends Late {
  public readonly name = 'late-c';
  public readonly module = 'test:late-c';
}
class LateD extends Late {
  public readonly name = 'late-d';
  public readonly module = 'test:late-d';
}

/** The record is written in the background; it holds `modules` within two seconds. */
async function recorded(...modules: string[]): Promise<void> {
  for (let round = 0; round < 40; round++) {
    const known = await knownBridges().catch((): string[] => []);
    if (modules.every((module) => known.includes(module))) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`the record does not hold ${modules.join(', ')}`);
}

const dropRecord = async (): Promise<void> => {
  await (await tenancyDriver()).schema().dropTable(TENANCY_BRIDGES_TABLE);
};

const createRecord = async (): Promise<void> => {
  await new TenancyBridges_2026_12_03_00_00_00().up(await tenancyDriver());
};

describe('the bridges an installation knows (READ-H-4)', function () {
  this.timeout(60_000);

  describe('in a process without a bridge the application was served with', () => {
    let app: TestApp;
    let lifecycle: TenantLifecycle;

    before(async () => {
      app = await bootRowApp({}, (c) => {
        c.register(RecordedEvents).as(TenantLifecycleEvents);
        c.register(MemoryTenantExportStore).as(TenantExportStore);
      });
      lifecycle = await app.resolve(TenantLifecycle);
    });

    after(async () => {
      await app?.dispose();
    });

    beforeEach(async () => {
      await clearTenants();
      await forgetKnown();
      RecordedEvents.clear();
      // what the serving application recorded when its Orm resolved
      await recordKnownBridges(['test:present'], Date.now());
    });

    it('refuses to delete or export a tenant whose row lists no bridge, and names the import', async () => {
      // what `spinajs tenant:create` in a CLI without the bridges leaves: no list on the row
      await seedTenant({ id: 'acme', state: 'suspended' });
      expect((await requireRow('acme')).lifecycleRecord().bridges).to.eq(undefined);

      await expect(lifecycle.delete('acme', { reason: 'x' })).to.be.rejectedWith(InvalidOperation, 'tenant "acme" was served with test:present, which this process did not import');
      await expect(lifecycle.export('acme', { fs: 'exports', path: 'a' })).to.be.rejectedWith(InvalidOperation, 'which this process did not import');
      expect((await requireRow('acme')).state).to.eq('suspended');
      expect(RecordedEvents.events).to.deep.eq([]);
    });

    it('deletes it when the operator names the bridge the application no longer has, and records that', async () => {
      await seedTenant({ id: 'acme', state: 'suspended' });
      await expect(lifecycle.delete('acme', { reason: 'x', leaveBridges: ['test:other'] })).to.be.rejectedWith(InvalidArgument, 'was not served with test:other');

      await lifecycle.delete('acme', { reason: 'teams dropped in 4.2', leaveBridges: ['test:present'] });
      expect((await requireRow('acme')).state).to.eq('deleted');
      expect(RecordedEvents.events[0]).to.deep.include({ action: 'tenant.delete', outcome: 'attempt' });
      expect(RecordedEvents.events[0].data).to.deep.include({ left: ['test:present'] });
    });
  });

  describe('in a process with the bridge', () => {
    let app: TestApp;
    let lifecycle: TenantLifecycle;

    before(async () => {
      app = await bootRowApp({}, (c) => c.register(Present).as(TenantDataPart));
      lifecycle = await app.resolve(TenantLifecycle);
    });

    after(async () => {
      await app?.dispose();
    });

    beforeEach(async () => {
      await clearTenants();
      await forgetKnown();
      Present.seen.length = 0;
    });

    it('records its bridges for the installation, and deletes a tenant with no list with every part', async () => {
      expect(await recordProcessBridges()).to.deep.eq(['test:present']);
      expect(await knownBridges()).to.deep.eq(['test:present']);
      await seedTenant({ id: 'acme', state: 'suspended' });

      await lifecycle.delete('acme', { reason: 'contract ended' });
      // Its step, before the rows of rows:verify and of parts:verify, then the sweep of parts:verify.
      expect(Present.seen).to.deep.eq(['acme@acme', 'acme@acme', 'acme@acme', 'acme@acme']);
      expect((await requireRow('acme')).state).to.eq('deleted');
    });

    it('reads the record again under the lease and refuses a bridge recorded since, before any step', async () => {
      await seedTenant({ id: 'acme', state: 'suspended' });
      await expect(new RecordedMeanwhile().delete('acme', { reason: 'x' })).to.be.rejectedWith(InvalidOperation, 'was served with test:meanwhile');
      expect(Present.seen).to.deep.eq([]);
      const row = await requireRow('acme');
      expect(row.state).to.eq('suspended');
      // No started deletion stays on the row, so the tenant can still be resumed.
      expect(row.lifecycleRecord().operation).to.eq(undefined);
    });

    it('refuses when the record does not hold the bridges of this process after the write, and names the table', async () => {
      await seedTenant({ id: 'acme', state: 'suspended' });
      const driver = await tenancyDriver();
      // A write that reports success and keeps nothing.
      await driver.schema().raw(`CREATE TRIGGER lc_forget AFTER INSERT ON ${TENANCY_BRIDGES_TABLE} BEGIN DELETE FROM ${TENANCY_BRIDGES_TABLE} WHERE module = NEW.module; END`);
      try {
        await expect(lifecycle.delete('acme', { reason: 'x' })).to.be.rejectedWith(InvalidOperation, 'test:present is not in it after the write');
      } finally {
        await driver.schema().raw('DROP TRIGGER lc_forget');
      }
      expect(Present.seen).to.deep.eq([]);
      expect((await requireRow('acme')).lifecycleRecord().operation).to.eq(undefined);
    });

    it('refuses to leave a bridge this process has', async () => {
      await seedTenant({ id: 'beta', state: 'suspended' });
      await expect(lifecycle.delete('beta', { reason: 'x', leaveBridges: ['test:present'] })).to.be.rejectedWith(InvalidArgument, 'is imported in this process');
    });
  });

  describe('written when a bridge registers, and again after a write failed (fix pass 4, READ-H2-4)', () => {
    let app: TestApp;
    let lifecycle: TenantLifecycle;

    before(async () => {
      app = await bootRowApp();
      lifecycle = await app.resolve(TenantLifecycle);
    });

    after(async () => {
      await app?.dispose();
    });

    beforeEach(async () => {
      await clearTenants();
      await forgetKnown();
    });

    it('adds a module after one the record already holds', async () => {
      await recordKnownBridges(['test:late-a'], Date.now());
      await recordKnownBridges(['test:late-a', 'test:late-b'], Date.now());
      expect(await knownBridges()).to.include.members(['test:late-a', 'test:late-b']);
    });

    it('refuses a record row without a module name instead of reading it as no bridge', async () => {
      const driver = await tenancyDriver();
      await dropRecord();
      try {
        await driver.schema().raw(`CREATE TABLE ${TENANCY_BRIDGES_TABLE} (module varchar(255), first_seen bigint)`);
        await driver.schema().raw(`INSERT INTO ${TENANCY_BRIDGES_TABLE} (module, first_seen) VALUES (NULL, 1)`);
        await expect(knownBridges()).to.be.rejectedWith(InvalidOperation, 'a row of tenancy_bridges has no module name');
      } finally {
        await dropRecord();
        await createRecord();
      }
    });

    it('records a bridge registered after the ORM resolved, with no export or deletion', async () => {
      app.container.register(LateA).as(TenantDataPart);
      await recorded('test:late-a');
    });

    it('writes every bridge of the process at the next registration after a failed write', async () => {
      await dropRecord();
      app.container.register(LateB).as(TenantDataPart);
      // the registration's write runs at the next turn of the loop; this one is queued after it, and both fail
      await new Promise((resolve) => setImmediate(resolve));
      await expect(recordProcessBridges()).to.be.rejected;
      await createRecord();
      app.container.register(LateC).as(TenantDataPart);
      await recorded('test:late-a', 'test:late-b', 'test:late-c');
    });

    it('writes again at the next tenant the process enters after a failed write', async () => {
      await dropRecord();
      app.container.register(LateD).as(TenantDataPart);
      await new Promise((resolve) => setImmediate(resolve));
      await expect(recordProcessBridges()).to.be.rejected;
      await createRecord();
      await new Promise((resolve) => setTimeout(resolve, 1100));
      await runInTenant('acme', () => Promise.resolve());
      await recorded('test:late-d');
    });

    it('refuses a deletion and an export while the record cannot be written and read back, and names it', async () => {
      await seedTenant({ id: 'acme', state: 'suspended' });
      await dropRecord();
      try {
        await expect(lifecycle.delete('acme', { reason: 'x' })).to.be.rejectedWith(InvalidOperation, "the installation's record of lifecycle bridges (table tenancy_bridges, migration TenancyBridges_2026_12_03_00_00_00)");
        await expect(lifecycle.export('acme', { fs: 'exports', path: 'a' })).to.be.rejectedWith(InvalidOperation, 'tenancy_bridges');
        expect((await requireRow('acme')).state).to.eq('suspended');
      } finally {
        await createRecord();
      }
      await lifecycle.delete('acme', { reason: 'x' });
      expect((await requireRow('acme')).state).to.eq('deleted');
    });
  });

  describe('written in the background only through an Orm already resolved', () => {
    class Imported extends Late {
      public readonly name = 'imported';
      public readonly module = 'test:imported';
    }
    class ImportedLater extends Late {
      public readonly name = 'imported-later';
      public readonly module = 'test:imported-later';
    }

    it('resolves nothing in the container of an app that is gone, so the next app migrates its own database', async () => {
      const snapshot = DI.RootContainer.snapshot();
      // what importing a bridge module does: the registration outlives every app of the process
      DI.register(Imported).as(TenantDataPart);
      try {
        const first = await bootRowApp();
        await first.dispose();

        DI.register(ImportedLater).as(TenantDataPart);
        await new Promise((resolve) => setImmediate(resolve));
        await new Promise((resolve) => setTimeout(resolve, 200));
        expect(DI.RootContainer.isResolved(OrmMigrationGuard)).to.eq(false);
        expect(DI.RootContainer.isResolved(Orm)).to.eq(false);

        const next = await bootRowApp();
        await next.dispose();
      } finally {
        await DI.RootContainer.restore(snapshot);
      }
    });
  });

  describe('written when the Orm of an application resolves', () => {
    const filename = join(tmpdir(), `tenancy-orm-known-bridges-${process.pid}-${Date.now()}.sqlite`);

    after(async () => {
      await rm(filename, { force: true });
    });

    it('records a bridge registered before the Orm resolved, with no export or deletion', async () => {
      // what migrate-up does before the application starts; in bootRowApp() alone the Orm resolves before the record table exists
      await (await bootRowApp({}, undefined, filename)).dispose();

      const app = await bootMigratedApp(filename, (c) => c.register(Present).as(TenantDataPart));
      try {
        // the registration's own write finds no Orm and waits for the next trigger
        await new Promise((resolve) => setTimeout(resolve, 100));
        expect(DI.RootContainer.isResolved(Orm)).to.eq(false);

        await app.resolve(Orm);
        await recorded('test:present');
      } finally {
        await app.dispose();
      }
    });
  });
});
