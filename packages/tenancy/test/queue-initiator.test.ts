import 'mocha';
import { expect } from 'chai';
import { SYSTEM, runWithPrincipal } from '@spinajs/authz';
import type { Principal } from '@spinajs/principal';
import { Job, QueueJob, isPermanentJobFailure } from '@spinajs/queue';
import type { IQueueMessage } from '@spinajs/queue';
import type { TestApp } from '@spinajs/testing';
import { MemoryTenantRegistry, TenantAccess, runInTenant, tenantRegistry } from '../src/index.js';
import type { TenantRecord } from '../src/index.js';
import { TENANT_INITIATOR_HOOK_ORDER, TENANT_QUEUE_HOOK_ORDER, TenantInitiatorQueueHook } from '../src/queue.js';
import { tenancyApp } from './support/app.js';

@Job({ runAs: 'initiator' })
class AsInitiator extends QueueJob {
  public async execute() {
    return null;
  }
}

@Job({ runAs: 'system' })
class AsSystem extends QueueJob {
  public async execute() {
    return null;
  }
}

/** Only alice may enter acme; nobody may enter globex. */
class AliceOnlyAccess extends TenantAccess {
  public canEnter(principal: Principal, tenant: TenantRecord): Promise<boolean> {
    return Promise.resolve(principal.id === 'alice' && tenant.id === 'acme');
  }
}

const user = (id: string): Principal => ({ type: 'user', id, authenticated: true, source: 'queue', attributes: {} });
const hook = new TenantInitiatorQueueHook();

const outcome = (work: Promise<unknown>): Promise<unknown> =>
  work.then(
    (v) => v,
    (e: unknown) => e,
  );
const handledIn = (tenant: string, message: IQueueMessage, principal: Principal): Promise<unknown> => outcome(runInTenant(tenant, () => runWithPrincipal(principal, () => hook.aroundHandle(message, async () => 'ran'))));

describe('TenantInitiatorQueueHook', () => {
  let app: TestApp;

  beforeEach(async () => {
    app = await tenancyApp({ registry: 'MemoryTenantRegistry', access: 'AliceOnlyAccess' }, (container) => container.register(AliceOnlyAccess).as(TenantAccess));
    const inner = (await tenantRegistry()).inner;
    if (!(inner instanceof MemoryTenantRegistry)) throw new Error('expected the memory registry');
    inner.add({ id: 'acme' });
    inner.add({ id: 'globex' });
  });

  afterEach(async () => {
    await app?.dispose();
  });

  it('runs inside the hook of authz-queue (-50), so after the tenant hook', () => {
    expect(hook.order).to.eq(TENANT_INITIATOR_HOOK_ORDER);
    expect(TENANT_INITIATOR_HOOK_ORDER).to.eq(-40);
    expect(hook.order).to.be.greaterThan(TENANT_QUEUE_HOOK_ORDER);
  });

  it('runs a job whose initiator may still enter the tenant', async () => {
    expect(await handledIn('acme', new AsInitiator(), user('alice'))).to.eq('ran');
  });

  it('fails a job for good when its initiator may no longer enter the tenant', async () => {
    const err = await handledIn('acme', new AsInitiator(), user('bob'));
    expect(isPermanentJobFailure(err)).to.eq(true);
    expect((err as Error).message).to.match(/^tenant_forbidden: /);
    // The tenant the job runs in is asked, not one the initiator may enter.
    expect(isPermanentJobFailure(await handledIn('globex', new AsInitiator(), user('alice')))).to.eq(true);
  });

  it('fails a job for good when its tenant is gone by the time the hook asks', async () => {
    const inner = (await tenantRegistry()).inner;
    if (!(inner instanceof MemoryTenantRegistry)) throw new Error('expected the memory registry');
    const err = await runInTenant('acme', () =>
      runWithPrincipal(user('alice'), async () => {
        // The outer hook admitted acme; it is deleted before this hook looks it up.
        inner.get = () => Promise.resolve(undefined);
        return outcome(hook.aroundHandle(new AsInitiator(), async () => 'ran'));
      }),
    );
    expect(isPermanentJobFailure(err) && (err as Error).message).to.match(/^tenant_forbidden: /);
  });

  it('checks nothing for another runAs, outside a tenant, or for a job SYSTEM emitted', async () => {
    expect(await handledIn('acme', new AsSystem(), user('bob'))).to.eq('ran');
    expect(await outcome(runWithPrincipal(user('bob'), () => hook.aroundHandle(new AsInitiator(), async () => 'ran')))).to.eq('ran');
    // authz-queue rebuilds a `system` stamp as SYSTEM; AliceOnlyAccess would refuse it.
    expect(await handledIn('acme', new AsInitiator(), SYSTEM)).to.eq('ran');
  });
});
