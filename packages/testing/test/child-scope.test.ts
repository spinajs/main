import 'mocha';
import { expect } from 'chai';
import { DI, AsyncService, Injectable, PerInstanceCheck } from '@spinajs/di';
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

class ListedBase extends AsyncService {}

@Injectable(ListedBase)
class Listed extends ListedBase {
  public disposals = 0;
  public async dispose(): Promise<void> {
    this.disposals++;
  }
}

/** One root instance per name: a second name appends to the key the first one created. */
@PerInstanceCheck()
class Checked extends AsyncService {
  public disposed = false;
  constructor(public readonly name: string) {
    super();
  }
  public __checkInstance__(options: unknown[]): boolean {
    return options[0] === this.name;
  }
  public async dispose(): Promise<void> {
    this.disposed = true;
  }
}

class FailingRootSvc extends AsyncService {
  public async dispose(): Promise<void> {
    throw new Error('cannot close twice');
  }
}

/** A root resolution still in flight when a child app is disposed. */
class SlowRootSvc extends AsyncService {
  public async resolve(): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, 300));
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

  it('disposes a root singleton cached under its class and a list key once', async () => {
    const child = await createTestApp({ scope: 'child', bootstrap: false, config: {} });
    const [listed] = await DI.resolve(Array.ofType(ListedBase));
    await child.dispose();
    expect((listed as Listed).disposals).to.equal(1);
  });

  it('drops an instance appended to a root key that existed before it, and keeps the older one', async () => {
    DI.register(Checked).asSelf();
    try {
      const old = await DI.resolve(Checked, ['old']);
      const child = await createTestApp({ scope: 'child', bootstrap: false, config: {} });
      const added = await DI.resolve(Checked, ['new']);
      await child.dispose();
      expect(DI.RootContainer.Cache.get(Checked)).to.deep.equal([old]);
      expect([old.disposed, added.disposed]).to.deep.equal([false, true]);
    } finally {
      DI.RootContainer.uncache(Checked);
      DI.unregister(Checked);
    }
  });

  it('leaves root singletons alone while a root app is booting', async () => {
    DI.register(RootSvc).asSelf();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    try {
      const child = await createTestApp({ scope: 'child', bootstrap: false, config: {}, resolve: [ReachesRoot] });
      const leaked = child.container.get(ReachesRoot)!.root!;
      const booting = createTestApp({ bootstrap: false, config: {}, register: () => gate });
      await child.dispose();
      expect(leaked.disposed).to.be.false;
      release();
      await (await booting).dispose();
    } finally {
      release();
      DI.RootContainer.uncache(RootSvc);
      DI.unregister(RootSvc);
    }
  });

  it('warns about a root singleton that fails to dispose instead of failing the dispose, as a root restore does', async () => {
    DI.register(FailingRootSvc).asSelf();
    const warn = console.warn;
    const warned: unknown[][] = [];
    console.warn = (...args: unknown[]) => void warned.push(args);
    try {
      const child = await createTestApp({ scope: 'child', bootstrap: false, config: {} });
      await DI.resolve(FailingRootSvc);
      await child.dispose();
      expect(warned).to.have.length(1);
      expect(DI.RootContainer.Cache.has(FailingRootSvc)).to.be.false;
    } finally {
      console.warn = warn;
      DI.unregister(FailingRootSvc);
    }
  });

  it('keeps the root entries of an app created while it waits for root resolutions in flight', async () => {
    DI.register(SlowRootSvc).asSelf();
    DI.register(RootSvc).asSelf();
    try {
      const child = await createTestApp({ scope: 'child', bootstrap: false, config: {} });
      const slow = DI.resolve(SlowRootSvc);
      const disposing = child.dispose();
      await new Promise((resolve) => setTimeout(resolve, 30));
      const next = await createTestApp({ scope: 'child', bootstrap: false, config: {}, resolve: [ReachesRoot] });
      const kept = next.container.get(ReachesRoot)!.root!;
      await Promise.all([slow, disposing]);

      expect(DI.RootContainer.Cache.has(RootSvc)).to.be.true;
      expect(kept.disposed).to.be.false;
      await next.dispose();
    } finally {
      DI.unregister(SlowRootSvc);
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
