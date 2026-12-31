import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { MemoryTenantRegistry, TenantSettings, TenantUnavailable, tenantRecord } from '../src/index.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

describe('tenant settings in the process', () => {
  let registry: MemoryTenantRegistry;
  let now: number;
  let failed: unknown[];
  let settings: TenantSettings;

  beforeEach(() => {
    registry = new MemoryTenantRegistry();
    registry.add({ id: 'acme', settings: { plan: 'pro' } });
    now = 0;
    failed = [];
    settings = new TenantSettings(registry, () => 1000, (_tenant, error) => void failed.push(error), () => now);
  });

  it('answers nothing for a tenant not loaded, and its settings once loaded or remembered', async () => {
    expect(settings.settingsOf('acme')).to.equal(undefined);

    await settings.load('acme');
    expect(settings.settingsOf('acme')).to.deep.equal({ plan: 'pro' });

    settings.remember(registry.add({ id: 'globex', settings: { plan: 'free' } }));
    expect(settings.settingsOf('globex')).to.deep.equal({ plan: 'free' });
  });

  it('answers stale settings and reads them again in the background once older than the ttl', async () => {
    await settings.load('acme');
    registry.set('acme', { settings: { plan: 'enterprise' } });

    now = 1500;
    expect(settings.settingsOf('acme')).to.deep.equal({ plan: 'pro' });
    await new Promise((resolve) => setImmediate(resolve));

    expect(settings.settingsOf('acme')).to.deep.equal({ plan: 'enterprise' });
  });

  it('reloads with a read that starts after the one already running, which may hold the old settings', async () => {
    await settings.load('acme');
    const running = settings.load('acme');
    registry.set('acme', { settings: { plan: 'enterprise' } });

    const reloaded = settings.reload('acme');

    expect(await running).to.deep.equal({ plan: 'pro' });
    expect(await reloaded).to.deep.equal({ plan: 'enterprise' });
    expect(settings.settingsOf('acme')).to.deep.equal({ plan: 'enterprise' });
  });

  it('keeps the settings whose read started last, whichever read ends last', async () => {
    const older = settings.startRead();
    await settings.load('acme');
    const newer = settings.startRead();

    settings.remember(tenantRecord({ id: 'acme', settings: { plan: 'older' } }), older);
    expect(settings.settingsOf('acme')).to.deep.equal({ plan: 'pro' });

    settings.remember(tenantRecord({ id: 'acme', settings: { plan: 'newer' } }), newer);
    expect(settings.settingsOf('acme')).to.deep.equal({ plan: 'newer' });
  });

  it('refuses an unknown tenant with TenantUnavailable and forgets it', async () => {
    await expect(settings.load('nobody')).to.be.rejectedWith(TenantUnavailable);
    expect(settings.settingsOf('nobody')).to.equal(undefined);
  });
});
