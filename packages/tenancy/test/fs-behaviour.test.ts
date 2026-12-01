import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DI, Injectable, PerInstanceCheck } from '@spinajs/di';
import { FsMiddleware, fsService, fsWrapper, getFs, publishedFs } from '@spinajs/fs';
import type { FsActionContext, fs } from '@spinajs/fs';
import { Log } from '@spinajs/log-common';
import type { ILogEntry } from '@spinajs/log-common';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';
import { runInTenant } from '../src/index.js';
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
