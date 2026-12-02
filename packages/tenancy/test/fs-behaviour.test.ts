import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import nodeFs, { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DI, Injectable, PerInstanceCheck } from '@spinajs/di';
import { InvalidOperation } from '@spinajs/exceptions';
import { FsMiddleware, fsNative, fsService, fsWrapper, getFs, publishedFs } from '@spinajs/fs';
import type { FsActionContext, IFsLocalOptions, fs } from '@spinajs/fs';
import { Log } from '@spinajs/log-common';
import type { ILogEntry } from '@spinajs/log-common';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';
import { runAcrossTenants, runInTenant } from '../src/index.js';
import '../src/fs.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

// What @spinajs/tenancy/fs does beside isolation; the isolation properties are pinned in fs.test.ts.
const root = join(tmpdir(), `tenancy-fs-behaviour-${process.pid}`);
const uploads = join(root, 'uploads');
const bucket = join(root, 'bucket');
const other = join(root, 'other');

// Named apart from the pass-through of fs.test.ts: the suite loads both files, and fsService picks a class by name.
@Injectable('fs')
@PerInstanceCheck()
class fsBehaviourPass extends fsWrapper {}

// A local provider that answers ReadOnly; RefuseReadOnlyWrites below refuses the writes, as a read-only guard would.
@Injectable('fs')
@PerInstanceCheck()
class fsBehaviourReadOnly extends fsNative<IFsLocalOptions> {
  public override get ReadOnly(): boolean {
    return true;
  }
}

class RefuseReadOnlyWrites extends FsMiddleware {
  public override order = -900;

  public override isEnabled(provider: fs): boolean {
    return provider.ReadOnly;
  }

  public before(ctx: FsActionContext): Promise<void> {
    const refused = ctx.targets.find((target) => target.fs.ReadOnly && target.access.some((access) => access === 'write' || access === 'delete'));
    if (refused !== undefined) throw new InvalidOperation(`fs ${refused.fs.Name} is read-only: ${ctx.action} refused`);
    return Promise.resolve();
  }
}

class SilentLog extends Log {
  public trace(): void {}
  public debug(): void {}
  public info(): void {}
  public warn(): void {}
  public error(): void {}
  public fatal(): void {}
  public security(): void {}
  public success(): void {}
  public write(_entry: ILogEntry): Promise<PromiseSettledResult<void>[]> {
    return Promise.resolve([]);
  }
}

class Recorder extends FsMiddleware {
  public static seen: string[] = [];

  public override order = 1;

  public before(ctx: FsActionContext): Promise<void> {
    Recorder.seen.push(...ctx.targets.map((target) => `${target.fs.Name}:${target.path}`));
    return Promise.resolve();
  }
}

const tenantFile = (tenant: string, file: string) => join(uploads, 'tenants', tenant, file);

const finish = (stream: Awaited<ReturnType<fs['writeStream']>>, data: string) =>
  new Promise<void>((resolve, reject) => {
    stream.on('close', () => resolve());
    stream.on('error', reject);
    stream.end(data);
  });

function boot(tenantProviders: Array<Record<string, unknown>>): Promise<TestApp> {
  for (const dir of [uploads, bucket, other]) mkdirSync(dir, { recursive: true });
  const providers = [
    { service: 'fsNative', name: 'uploads-shared', basePath: uploads },
    { service: 'fsNative', name: 'bucket', basePath: bucket },
    { service: 'fsNative', name: 'other', basePath: other },
    ...tenantProviders,
  ];
  return createTestApp({
    config: { fs: { defaultProvider: 'other', providers } },
    register: (container) => container.register(SilentLog).as(Log),
    resolve: [fsService],
  });
}

describe('files per tenant: behaviour', function () {
  this.timeout(60000);
  let app: TestApp;

  before(async () => {
    DI.register(Recorder).as(FsMiddleware);
    app = await boot([
      { service: 'fsTenant', name: 'uploads', provider: 'uploads-shared', dedicated: { bigcorp: 'bucket' } },
      { service: 'fsBehaviourPass', name: 'uploads-view', provider: 'uploads' },
    ]);
    DI.uncache(Array.ofType(FsMiddleware));
  });

  after(async () => {
    await app?.dispose();
    DI.unregister(Recorder);
    DI.uncache(Array.ofType(FsMiddleware));
    rmSync(root, { recursive: true, force: true });
  });

  beforeEach(() => {
    Recorder.seen = [];
  });

  it("middlewares see the application's path on the provider name it uses, once", async () => {
    await runInTenant('alpha', () => getFs('uploads').write('a.txt', 'x'));

    expect(Recorder.seen).to.deep.equal(['uploads:a.txt']);
  });

  it('copies, renames and streams inside the tenant', async () => {
    await runInTenant('gamma', async () => {
      const files = getFs('uploads');
      await files.write('a.txt', 'A');
      await files.copy('a.txt', 'b.txt');
      await files.rename('b.txt', 'c.txt');
      const stream = await files.writeStream('d.txt');
      await finish(stream, 'D');
    });

    expect(readFileSync(tenantFile('gamma', 'c.txt'), 'utf-8')).to.equal('A');
    expect(readFileSync(tenantFile('gamma', 'd.txt'), 'utf-8')).to.equal('D');
    expect(existsSync(tenantFile('gamma', 'b.txt'))).to.equal(false);
  });

  it('a path the view returns can be passed back to it; another tenant still reads only its own files', async () => {
    await runInTenant('acme', async () => {
      const files = getFs('uploads');
      await files.write('a.txt', 'A');
      expect(await files.read(await files.download('a.txt'), 'utf-8')).to.equal('A');
      expect(await files.read(files.resolvePath('a.txt'), 'utf-8')).to.equal('A');
      expect(files.resolvePath(files.resolvePath('a.txt'))).to.equal(files.resolvePath('a.txt'));
      await files.zip('a.txt', files, 'own.zip');
      expect(await files.list(await files.unzip('own.zip', 'u'))).to.deep.equal(['a.txt']);
    });
    await runInTenant('bigcorp', async () => {
      await getFs('uploads').write('logo.png', 'B');
      expect(await getFs('uploads').read(await getFs('uploads').download('logo.png'), 'utf-8')).to.equal('B');
    });
    const acmeFile = tenantFile('acme', 'a.txt');
    expect(await runInTenant('beta', () => getFs('uploads').exists(acmeFile))).to.equal(false);
    await expect(runInTenant('beta', () => getFs('uploads').read(join(bucket, 'logo.png')))).to.be.rejected;
  });

  it('a wrapper on top of the tenant provider takes relative paths only: a returned absolute path fails and reaches no other tenant', async () => {
    expect(getFs('uploads-view')).to.be.instanceOf(fsBehaviourPass);
    await runInTenant('zeta', () => getFs('uploads').write('a.txt', 'ZETA'));
    const answers = await runInTenant('eta', async () => {
      const view = getFs('uploads-view');
      await view.write('a.txt', 'ETA');
      const local = await view.download('a.txt');
      const settle = (call: Promise<unknown>) => call.then((value) => ({ value }), (error: unknown) => ({ error }));
      return {
        returned: await settle(view.read(local, 'utf-8')),
        otherTenant: await settle(view.read(tenantFile('zeta', 'a.txt'), 'utf-8')),
        relative: await settle(view.read('a.txt', 'utf-8')),
      };
    });

    expect(answers.returned).to.have.property('error');
    expect(answers.otherTenant).to.have.property('error');
    expect(answers.relative).to.deep.equal({ value: 'ETA' });
    expect(JSON.stringify(answers)).to.not.include('ZETA');
  });
});

describe('files per tenant: no tenant provider configured', function () {
  this.timeout(60000);

  after(() => rmSync(root, { recursive: true, force: true }));

  it('every provider is handed out as published and acts as published, also inside a tenant', async () => {
    const app = await boot([]);
    try {
      expect(getFs('uploads-shared')).to.equal(publishedFs('uploads-shared'));
      await getFs('uploads-shared').write('plain.txt', 'x');
      await runInTenant('alpha', () => getFs('uploads-shared').write('plain-in-tenant.txt', 'y'));
      expect(readdirSync(uploads)).to.include.members(['plain.txt', 'plain-in-tenant.txt']);
    } finally {
      await app.dispose();
    }
  });
});

/** The number of statSync and realpathSync.native calls `run` makes. */
function localCallsOf(run: () => void): number {
  const { statSync, realpathSync } = nodeFs;
  const native = realpathSync.native;
  let calls = 0;
  const counting = <F extends (...args: never[]) => unknown>(target: F): F =>
    new Proxy(target, {
      apply(fn, self, args): unknown {
        calls += 1;
        const result: unknown = Reflect.apply(fn, self, args);
        return result;
      },
    });
  Object.assign(nodeFs, { statSync: counting(statSync) });
  Object.assign(realpathSync, { native: counting(native) });
  syncBuiltinESMExports();
  try {
    run();
  } finally {
    Object.assign(nodeFs, { statSync });
    Object.assign(realpathSync, { native });
    syncBuiltinESMExports();
  }
  return calls;
}

describe('files per tenant: ReadOnly answers for the provider the current tenant is on', function () {
  this.timeout(60000);
  let app: TestApp;
  const oldcorp = join(root, 'oldcorp');
  const records = join(root, 'records');
  const recordsBig = join(root, 'records-big');

  before(async () => {
    for (const dir of [oldcorp, records, recordsBig]) mkdirSync(dir, { recursive: true });
    DI.register(RefuseReadOnlyWrites).as(FsMiddleware);
    app = await boot([
      { service: 'fsBehaviourReadOnly', name: 'oldcorp-disk', basePath: oldcorp },
      { service: 'fsTenant', name: 'uploads', provider: 'uploads-shared', dedicated: { oldcorp: 'oldcorp-disk', ghost: 'not-configured' } },
      { service: 'fsBehaviourPass', name: 'uploads-view', provider: 'uploads' },
      { service: 'fsBehaviourReadOnly', name: 'records-shared', basePath: records },
      { service: 'fsNative', name: 'records-big', basePath: recordsBig },
      { service: 'fsTenant', name: 'records', provider: 'records-shared', dedicated: { bigcorp: 'records-big' } },
    ]);
    DI.uncache(Array.ofType(FsMiddleware));
    await getFs('other').write('a.txt', 'A');
    await getFs('other').zip('a.txt', getFs('other'), 'x.zip');
    copyFileSync(join(other, 'x.zip'), join(oldcorp, 'x.zip'));
  });

  after(async () => {
    await app?.dispose();
    DI.unregister(RefuseReadOnlyWrites);
    DI.uncache(Array.ofType(FsMiddleware));
    rmSync(root, { recursive: true, force: true });
  });

  it("inside a tenant whose dedicated provider is read-only, the tenant provider and a wrapper on it are read-only, and a write or an unzip into it is refused", async () => {
    expect(publishedFs('oldcorp-disk')).to.be.instanceOf(fsBehaviourReadOnly);
    await runInTenant('oldcorp', async () => {
      expect(getFs('uploads').ReadOnly).to.equal(true);
      expect(getFs('uploads-view').ReadOnly).to.equal(true);
      for (const write of [() => getFs('uploads').write('w.txt', 'w'), () => getFs('other').unzip('x.zip', 'out', getFs('uploads')), () => getFs('uploads').unzip('x.zip', 'out2')]) {
        await expect(write()).to.be.rejectedWith(InvalidOperation, /read-only/);
      }
    });
    expect(readdirSync(oldcorp)).to.deep.equal(['x.zip']);
  });

  it('inside a tenant on a writable shared backend it is not read-only and writes work', async () => {
    await runInTenant('alpha', async () => {
      expect(getFs('uploads').ReadOnly).to.equal(false);
      expect(getFs('uploads-view').ReadOnly).to.equal(false);
      await getFs('uploads').write('w.txt', 'w');
    });
    expect(readFileSync(tenantFile('alpha', 'w.txt'), 'utf-8')).to.equal('w');
  });

  it('with a read-only shared backend and a writable dedicated provider, the dedicated tenant writes and the others are refused', async () => {
    await runInTenant('bigcorp', async () => {
      expect(getFs('records').ReadOnly).to.equal(false);
      await getFs('records').write('r.txt', 'r');
    });
    await runInTenant('alpha', async () => {
      expect(getFs('records').ReadOnly).to.equal(true);
      await expect(getFs('records').write('r.txt', 'r')).to.be.rejectedWith(InvalidOperation, /read-only/);
    });
    expect(readFileSync(join(recordsBig, 'r.txt'), 'utf-8')).to.equal('r');
    expect(existsSync(join(records, 'tenants'))).to.equal(false);
  });

  it("answers the backend's outside a tenant scope and across all tenants, true for a dedicated provider that is not configured, and never touches the disk", async () => {
    const answers: Record<string, boolean[]> = {};
    const read = (scope: string) => () => {
      answers[scope] = [getFs('uploads').ReadOnly, getFs('uploads-view').ReadOnly, getFs('records').ReadOnly];
    };
    const calls = [
      localCallsOf(read('none')),
      await runAcrossTenants('a read-only check', async () => localCallsOf(read('all'))),
      await runInTenant('ghost', async () => localCallsOf(read('ghost'))),
      await runInTenant('oldcorp', async () => localCallsOf(read('oldcorp'))),
      await runInTenant('alpha', async () => localCallsOf(read('alpha'))),
    ];

    expect(calls).to.deep.equal([0, 0, 0, 0, 0]);
    expect(answers).to.deep.equal({ none: [false, false, true], all: [false, false, true], ghost: [true, true, true], oldcorp: [true, true, true], alpha: [false, false, true] });
  });
});
