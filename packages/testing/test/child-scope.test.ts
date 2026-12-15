import 'mocha';
import { expect } from 'chai';
import { DI, AsyncService } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { createTestApp, disposeTestApps } from '../src/index.js';

class ChildSvc extends AsyncService {
  public disposed = false;
  public async dispose(): Promise<void> {
    this.disposed = true;
  }
}

/** A singleton registered in root. */
class RootSvc extends AsyncService {
  public disposed = false;
  public async dispose(): Promise<void> {
    this.disposed = true;
  }
}

/** Reaches root through the global DI, as framework code that calls DI.resolve does. */
class ReachesRoot extends AsyncService {
  public root?: RootSvc;
  public async resolve(): Promise<void> {
    this.root = await DI.resolve(RootSvc);
    await super.resolve();
  }
}

describe('createTestApp (child scope)', () => {
  afterEach(disposeTestApps);

  it('two child apps live side by side with their own configuration', async () => {
    const a = await createTestApp({ scope: 'child', bootstrap: false, config: { app: { name: 'a' } } });
    const b = await createTestApp({ scope: 'child', bootstrap: false, config: { app: { name: 'b' } } });
    expect(a.config.get('app.name')).to.equal('a');
    expect(b.config.get('app.name')).to.equal('b');
    expect(a.container).to.not.equal(b.container);
    expect(a.container.Parent).to.equal(DI.RootContainer);
    expect(DI.RootContainer.isResolved(Configuration, false)).to.be.false;
    await a.dispose();
    await b.dispose();
    expect(DI.RootContainer.getCacheStats().childrenCount).to.equal(0);
  });

  it('owns the singletons it resolves and disposes them', async () => {
    DI.register(ChildSvc).asSelf();
    try {
      const app = await createTestApp({ scope: 'child', bootstrap: false, config: {}, resolve: [ChildSvc] });
      const svc = app.container.get(ChildSvc)!;
      expect(DI.RootContainer.Cache.has(ChildSvc)).to.be.false;
      await app.dispose();
      expect(svc.disposed).to.be.true;
    } finally {
      DI.unregister(ChildSvc);
    }
  });

  it('uncaches and disposes the root singletons first resolved during its life, so the next root app builds them fresh', async () => {
    DI.register(RootSvc).asSelf();
    try {
      const child = await createTestApp({ scope: 'child', bootstrap: false, config: {}, resolve: [ReachesRoot] });
      const leaked = child.container.get(ReachesRoot)!.root!;
      expect(DI.RootContainer.Cache.has(RootSvc)).to.be.true;
      await child.dispose();

      expect(DI.RootContainer.Cache.has(RootSvc)).to.be.false;
      expect(leaked.disposed).to.be.true;
      const root = await createTestApp({ bootstrap: false, config: {} });
      const fresh = await root.resolve(RootSvc);
      await root.dispose();
      expect(fresh).to.not.equal(leaked);
    } finally {
      DI.unregister(RootSvc);
    }
  });

  it('leaves root singletons alone while another app is open, and drops them when the last one is disposed', async () => {
    DI.register(RootSvc).asSelf();
    try {
      const other = await createTestApp({ scope: 'child', bootstrap: false, config: {} });
      const child = await createTestApp({ scope: 'child', bootstrap: false, config: {}, resolve: [ReachesRoot] });
      const shared = child.container.get(ReachesRoot)!.root!;
      await child.dispose();
      expect(DI.RootContainer.Cache.has(RootSvc)).to.be.true;
      expect(shared.disposed).to.be.false;

      await other.dispose();
      expect(DI.RootContainer.Cache.has(RootSvc)).to.be.false;
      expect(shared.disposed).to.be.true;
    } finally {
      DI.unregister(RootSvc);
    }
  });

  it('a failed child boot leaves no child behind', async () => {
    const schema = { $id: 'spec/c', $configurationModule: 'c', type: 'object', required: ['n'] };
    let error: unknown;
    try {
      await createTestApp({ scope: 'child', bootstrap: false, schemas: [schema], config: { c: {} } });
    } catch (e) {
      error = e;
    }
    expect(error).to.be.instanceOf(Error);
    expect(DI.RootContainer.getCacheStats().childrenCount).to.equal(0);
  });
});
