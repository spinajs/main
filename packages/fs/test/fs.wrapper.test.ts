import 'mocha';
import { expect } from 'chai';
import { mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DI, Injectable, PerInstanceCheck, ResolveException } from '@spinajs/di';
import { Log } from '@spinajs/log-common';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';

import { SilentLog } from './common.js';
import { FsMiddleware, fsNative, fsService, fsWrapper, getFs } from '../src/index.js';
import type { FsActionContext, IFsLocalOptions } from '../src/index.js';

const root = join(tmpdir(), `spinajs-fs-wrapper-${process.pid}`);

@Injectable('fs')
@PerInstanceCheck()
class fsPassThrough extends fsWrapper {}

@Injectable('fs')
@PerInstanceCheck()
class fsScopedNative extends fsNative<IFsLocalOptions> {
  public override get ScopedPaths(): boolean {
    return true;
  }
}

class Recorder extends FsMiddleware {
  public static seen: string[] = [];

  public before(ctx: FsActionContext): Promise<void> {
    Recorder.seen.push(`${ctx.action}:${ctx.fs.Name}`);
    return Promise.resolve();
  }
}

async function rejection(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (err) {
    return err;
  }
  throw new Error('expected a rejection');
}

function boot(providers: Array<Record<string, unknown>>): Promise<TestApp> {
  return createTestApp({
    config: { fs: { defaultProvider: 'raw', providers } },
    register: (container) => container.register(SilentLog).as(Log),
    resolve: [fsService],
  });
}

describe('fsWrapper', function () {
  this.timeout(15000);
  let app: TestApp | undefined;

  beforeEach(() => {
    mkdirSync(join(root, 'raw'), { recursive: true });
    mkdirSync(join(root, 'scoped'), { recursive: true });
    Recorder.seen = [];
  });

  afterEach(async () => {
    await app?.dispose();
    app = undefined;
    rmSync(root, { recursive: true, force: true });
  });

  const providers = [
    { service: 'fsPassThrough', name: 'view', provider: 'raw' },
    { service: 'fsNative', name: 'raw', basePath: join(root, 'raw') },
  ];

  it('forwards every action to the provider its provider option names, whatever the config order', async () => {
    app = await boot(providers);
    const view = getFs('view');

    await view.write('a.txt', 'one');
    await view.append('a.txt', '+two');
    expect(await getFs('raw').read('a.txt', 'utf-8')).to.equal('one+two');
    expect(await view.read('a.txt', 'utf-8')).to.equal('one+two');
    expect(await view.exists('a.txt')).to.equal(true);
    expect(await view.list('')).to.deep.equal(['a.txt']);
    await view.rename('a.txt', 'b.txt');
    await view.copy('b.txt', 'c.txt');
    await view.rm('b.txt');
    expect((await getFs('raw').list('')).sort()).to.deep.equal(['c.txt']);
  });

  it('keeps its own name and answers the base path, the backend and the capabilities of its backend', async () => {
    app = await boot([
      ...providers,
      { service: 'fsScopedNative', name: 'scoped', basePath: join(root, 'scoped') },
      { service: 'fsPassThrough', name: 'scoped-view', provider: 'scoped' },
      { service: 'fsPassThrough', name: 'twice', provider: 'scoped-view' },
    ]);
    const view = getFs('view');

    expect(view.Name).to.equal('view');
    expect(view.BasePath).to.equal(getFs('raw').BasePath);
    expect((view as fsPassThrough).Backend).to.equal(getFs('raw'));
    expect([view.ScopedPaths, view.ReadOnly]).to.deep.equal([false, false]);
    expect(getFs('scoped')).to.be.instanceOf(fsScopedNative);
    expect(getFs('scoped-view').ScopedPaths).to.equal(true);
    expect(getFs('twice').ScopedPaths).to.equal(true);
  });

  it('runs the middlewares once per action, on the wrapper', async () => {
    app = await createTestApp({
      config: { fs: { defaultProvider: 'raw', providers } },
      register: (container) => {
        container.register(SilentLog).as(Log);
        container.register(Recorder).as(FsMiddleware);
      },
      resolve: [fsService],
    });

    await getFs('view').write('a.txt', 'x');

    expect(Recorder.seen).to.deep.equal(['write:view']);
  });

  it('fails the boot without a provider option and with itself as backend', async () => {
    const none = await rejection(() => boot([{ service: 'fsPassThrough', name: 'view' }]));
    expect(none).to.be.instanceOf(ResolveException);
    expect((none as Error).message).to.match(/File provider view has no backend fs configured/);

    // fsService orders the entries first: sortByDependencies refuses a self reference before the wrapper is created.
    const self = await rejection(() => boot([{ service: 'fsPassThrough', name: 'view', provider: 'view' }]));
    expect(self).to.be.instanceOf(ResolveException);
    expect((self as Error).message).to.match(/'view' depends on itself/);
  });

  it('refuses itself as backend when resolved outside fsService', async () => {
    app = await boot(providers);

    const self = await rejection(() => DI.resolve(fsPassThrough, [{ name: 'v', provider: 'v' }]));

    expect(self).to.be.instanceOf(ResolveException);
    expect((self as Error).message).to.match(/File provider v cannot use itself as backend fs/);
  });
});
