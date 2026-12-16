import 'mocha';
import { expect } from 'chai';
import { BaseSocketController, Command, SocketController, SocketHub } from '@spinajs/http-socket';
import { currentTenant, tenantChanged } from '@spinajs/tenancy';
import type { MemoryTenantRegistry, TenantState } from '@spinajs/tenancy';
import '../src/socket.js';
import { TENANT_CLOSED_REASON, TenantSocketSweep, storedTenant } from '../src/socket-sweep.js';
import { seedTenants } from './support/source.js';
import { call, connected, startSocketApp } from './support/sockets.js';
import type { SocketApp } from './support/sockets.js';
import { BusyTenantSocketSweep, IdleTenantSocketSweep, disconnectNotice } from './support/socket-tenants.js';

@SocketController('sweep-probe')
export class SweepProbeSocket extends BaseSocketController {
  @Command('where')
  public where(): Promise<string | null> {
    return Promise.resolve(currentTenant()?.id ?? null);
  }
}

// A generous real bound: the close takes one registry read; the sweep of these apps runs hourly or every 25 ms.
const BOUND_MS = 5_000;
const ENDED = { reason: TENANT_CLOSED_REASON };
const viaHost = (host: string): Record<string, string> => ({ 'x-forwarded-host': host });

describe('sockets of a tenant that is no longer active', function () {
  this.timeout(30_000);

  let sockets: SocketApp | undefined;
  let registry: MemoryTenantRegistry;

  const start = async (sweep: typeof TenantSocketSweep): Promise<SocketApp> => {
    // revalidateMs 0 switches principal revalidation off; it must not switch this off
    const app = await startSocketApp('loopback', { http: { baseDomains: ['127.0.0.1', 'app.example.com'] } }, undefined, { register: (c) => c.register(sweep).as(TenantSocketSweep), revalidateMs: 0 });
    sockets = app;
    registry = await seedTenants();
    registry.add({ id: 'globex' });
    return app;
  };

  afterEach(async () => {
    await sockets?.close();
    sockets = undefined;
  });

  /** Holds the registry lookups of `id` until `release()` and counts them; `reached` settles at the first one. */
  const holdLookup = (id: string) => {
    const get = registry.get.bind(registry);
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    let reach = (): void => undefined;
    const reached = new Promise<void>((resolve) => (reach = resolve));
    let lookups = 0;
    registry.get = (asked: string) => {
      if (asked !== id) return get(asked);
      lookups += 1;
      reach();
      return held.then(() => get(asked));
    };
    return {
      reached,
      release,
      lookups: () => lookups,
      restore: () => {
        release();
        registry.get = get;
      },
    };
  };

  describe('with the tenant change bus, and no sweep', () => {
    let app: SocketApp;
    const open = (auth: Record<string, unknown>, headers: Record<string, string> = {}) => connected(app.connect(auth, headers));

    beforeEach(async () => {
      app = await start(IdleTenantSocketSweep);
    });

    it('ends every socket of a suspended tenant within 5 s of the change, with a session, without one and anonymous, and the client reads why', async () => {
      const withSession = await open({ sessionTenant: 'acme', tenant: 'acme' });
      const withoutSession = await open({ user: 'alice', tenant: 'acme' });
      const anonymous = await open({}, viaHost('acme-inc.app.example.com'));
      const notices = [withSession, withoutSession, anonymous].map((socket) => disconnectNotice(socket, BOUND_MS));

      registry.set('acme', { state: 'suspended' });
      const started = Date.now();
      await tenantChanged('acme', app.app.container);

      expect(await Promise.all(notices)).to.deep.equal([ENDED, ENDED, ENDED]);
      expect(Date.now() - started).to.be.below(BOUND_MS);
    });

    it('leaves the sockets of another tenant and of no tenant open', async () => {
      const acme = await open({ user: 'alice', tenant: 'acme' });
      const globex = await open({ user: 'carol', tenant: 'globex' });
      const none = await open({ user: 'bob' });
      const ended = disconnectNotice(acme, BOUND_MS);

      registry.set('acme', { state: 'suspended' });
      await tenantChanged('acme', app.app.container);

      expect(await ended).to.deep.equal(ENDED);
      expect(await call(globex, 'sweep-probe.where')).to.equal('globex');
      expect(await call(none, 'sweep-probe.where')).to.equal(null);
    });

    it('ends them for a deleting and a deleted tenant, and not for one that is active again', async () => {
      const states: TenantState[] = ['deleting', 'deleted'];
      states.forEach((_, i) => registry.add({ id: `gone-${i}` }));
      registry.add({ id: 'back' });
      const gone = await Promise.all(states.map((_, i) => open({}, viaHost(`gone-${i}.app.example.com`))));
      const back = await open({}, viaHost('back.app.example.com'));
      const notices = gone.map((socket) => disconnectNotice(socket, BOUND_MS));

      for (const [i, state] of states.entries()) {
        registry.set(`gone-${i}`, { state });
        await tenantChanged(`gone-${i}`, app.app.container);
      }
      registry.set('back', { state: 'suspended' });
      registry.set('back', { state: 'active' });
      await tenantChanged('back', app.app.container);

      expect(await Promise.all(notices)).to.deep.equal([ENDED, ENDED]);
      expect(await call(back, 'sweep-probe.where')).to.equal('back');
    });

    it('ends the sockets of a tenant the registry no longer knows', async () => {
      const acme = await open({ user: 'alice', tenant: 'acme' });
      const ended = disconnectNotice(acme, BOUND_MS);
      const get = registry.get.bind(registry);
      registry.get = (id: string) => (id === 'acme' ? Promise.resolve(undefined) : get(id));
      try {
        await tenantChanged('acme', app.app.container);
        expect(await ended).to.deep.equal(ENDED);
      } finally {
        registry.get = get;
      }
    });

    it('checks every tenant with open sockets at once on a change of every tenant', async () => {
      const acme = await open({ user: 'alice', tenant: 'acme' });
      const globex = await open({ user: 'carol', tenant: 'globex' });
      const ended = disconnectNotice(acme, BOUND_MS);

      registry.set('acme', { state: 'suspended' });
      await tenantChanged(undefined, app.app.container);

      expect(await ended).to.deep.equal(ENDED);
      expect(await call(globex, 'sweep-probe.where')).to.equal('globex');
    });

    it('runs its own pass on a change of every tenant instead of joining one that read the tenant before the change', async () => {
      const acme = await open({ user: 'alice', tenant: 'acme' });
      await open({ user: 'carol', tenant: 'globex' });
      // The pass reads acme first (sockets in connection order), then waits on globex until released.
      const globex = holdLookup('globex');
      try {
        const inFlight = (await app.app.resolve(TenantSocketSweep)).sweep();
        await globex.reached;
        const ended = disconnectNotice(acme, BOUND_MS);

        registry.set('acme', { state: 'suspended' });
        await tenantChanged(undefined, app.app.container);
        globex.release();
        await inFlight;

        expect(await ended).to.deep.equal(ENDED);
      } finally {
        globex.restore();
      }
    });

    it('shares one new pass among many changes of every tenant that arrive during a pass', async () => {
      await open({ user: 'alice', tenant: 'acme' });
      const acme = holdLookup('acme');
      try {
        const inFlight = (await app.app.resolve(TenantSocketSweep)).sweep();
        await acme.reached;
        for (let i = 0; i < 4; i += 1) await tenantChanged(undefined, app.app.container);
        // The changes' listeners run detached: let them reach their wait on the pass in flight.
        await new Promise((resolve) => setTimeout(resolve, 50));
        acme.release();
        await inFlight;
        await new Promise((resolve) => setTimeout(resolve, 100));
        expect(acme.lookups()).to.equal(2);
      } finally {
        acme.restore();
      }
    });

    it('runs its own pass on a change of every tenant when the pass in flight fails', async () => {
      const acme = await open({ user: 'alice', tenant: 'acme' });
      await open({ user: 'carol', tenant: 'globex' });
      const hub = await app.app.resolve(SocketHub);
      const server = [...hub.Connections.values()].find((c) => storedTenant(c.context) === 'globex');
      if (server === undefined) throw new Error('no globex connection');
      const disconnect = server.disconnect.bind(server);
      server.disconnect = () => {
        server.disconnect = disconnect;
        throw new Error('disconnect failed');
      };
      const globex = holdLookup('globex');
      try {
        const inFlight = (await app.app.resolve(TenantSocketSweep)).sweep();
        await globex.reached;
        const ended = disconnectNotice(acme, BOUND_MS);
        registry.set('acme', { state: 'suspended' });
        registry.set('globex', { state: 'suspended' });
        await tenantChanged(undefined, app.app.container);
        globex.release();
        let failed = false;
        await inFlight.catch(() => (failed = true));
        expect(failed).to.equal(true);
        expect(await ended).to.deep.equal(ENDED);
      } finally {
        globex.restore();
      }
    });

    it('ends the sockets of a tenant whose change this process missed at the next sweep', async () => {
      const acme = await open({ user: 'alice', tenant: 'acme' });
      const globex = await open({ user: 'carol', tenant: 'globex' });
      const ended = disconnectNotice(acme, BOUND_MS);

      registry.set('acme', { state: 'suspended' });
      await (await app.app.resolve(TenantSocketSweep)).sweep();

      expect(await ended).to.deep.equal(ENDED);
      expect(await call(globex, 'sweep-probe.where')).to.equal('globex');
    });

    it('keeps the sockets through a registry failure in the sweep, and ends them when the registry fails after a change', async () => {
      const acme = await open({ user: 'alice', tenant: 'acme' });
      const get = registry.get.bind(registry);
      registry.get = () => Promise.reject(new Error('registry down'));

      await (await app.app.resolve(TenantSocketSweep)).sweep();
      expect(await call(acme, 'sweep-probe.where')).to.equal('acme');

      const ended = disconnectNotice(acme, BOUND_MS);
      await tenantChanged('acme', app.app.container);
      expect(await ended).to.deep.equal(ENDED);
      registry.get = get;
    });
  });

  it('stops its timer when the container is disposed', async () => {
    class CountingSweep extends BusyTenantSocketSweep {
      public passes = 0;
      public override sweep(): Promise<void> {
        this.passes += 1;
        return super.sweep();
      }
    }
    const app = await start(CountingSweep);
    await connected(app.connect({ user: 'alice', tenant: 'acme' }));
    const sweep = await app.app.resolve(TenantSocketSweep);
    if (!(sweep instanceof CountingSweep)) throw new Error('the counting sweep is not registered');
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(sweep.passes).to.be.above(0);
    await app.close();
    sockets = undefined;
    const passes = sweep.passes;
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(sweep.passes).to.equal(passes);
  });

  it('starts no pass once disposed, for a change of every tenant that waited on a pass in flight', async () => {
    const app = await start(IdleTenantSocketSweep);
    await connected(app.connect({ user: 'alice', tenant: 'acme' }));
    const sweep = await app.app.resolve(TenantSocketSweep);
    const acme = holdLookup('acme');
    try {
      const inFlight = sweep.sweep();
      await acme.reached;
      await tenantChanged(undefined, app.app.container);
      // The change's listener runs detached: let it reach its wait on the pass in flight.
      await new Promise((resolve) => setTimeout(resolve, 50));

      const disposed = sweep.dispose();
      acme.release();
      await inFlight;
      await disposed;
      await new Promise((resolve) => setTimeout(resolve, 50));

      expect(acme.lookups()).to.equal(1);
    } finally {
      acme.restore();
    }
  });

  it('runs the sweep on its own, with no change and no call', async () => {
    const app = await start(BusyTenantSocketSweep);
    const acme = await connected(app.connect({ user: 'alice', tenant: 'acme' }));
    const ended = disconnectNotice(acme, BOUND_MS);

    registry.set('acme', { state: 'suspended' });

    expect(await ended).to.deep.equal(ENDED);
  });
});
