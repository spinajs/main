import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { MemoryAuditStore } from '@spinajs/audit/testing';
import { DI } from '@spinajs/di';
import type { TestApp } from '@spinajs/testing';

import { AuditTenantLifecycleEvents } from '../../src/audit/index.js';
import { TenantLifecycleEvents, lifecycleBridges, recordLifecycleEvent } from '../../src/index.js';
import { bootRowApp } from '../lifecycle/support/app.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

describe('lifecycle events in the audit trail', function () {
  this.timeout(30_000);
  let app: TestApp;

  before(async () => {
    app = await bootRowApp();
    app.config.set(['audit', 'trails'], { default: { store: 'MemoryAuditStore' } });
  });

  after(async () => {
    await app?.dispose();
  });

  beforeEach(() => {
    MemoryAuditStore.clear();
  });

  it('is the lifecycle events of an app that imports the subpath, and a bridge a deletion needs', async () => {
    expect(await DI.resolve(TenantLifecycleEvents)).to.be.instanceOf(AuditTenantLifecycleEvents);
    expect(await lifecycleBridges()).to.include('@spinajs/tenancy-orm/audit');
  });

  it('writes an action on the tenant with the reason and the data', async () => {
    await recordLifecycleEvent({ action: 'tenant.delete', tenant: 'acme', outcome: 'attempt', reason: 'contract ended', data: { keepExport: false } });
    const [event] = MemoryAuditStore.events();
    expect(event).to.deep.include({ kind: 'action', action: 'tenant.delete', subject: { type: 'tenant', id: 'acme' }, outcome: 'attempt' });
    expect(event.data).to.deep.eq({ reason: 'contract ended', keepExport: false });
  });

  it('rejects when the trail cannot take the event, so a deletion stops before it starts', async () => {
    MemoryAuditStore.failNext(5);
    await expect(recordLifecycleEvent({ action: 'tenant.delete', tenant: 'acme', outcome: 'attempt', reason: 'x' })).to.be.rejected;
  });
});
