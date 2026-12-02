import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import nodeFs, { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DI, Injectable, PerInstanceCheck } from '@spinajs/di';
import { IOFail, InvalidOperation, InvalidOption } from '@spinajs/exceptions';
import { FsMiddleware, fs, fsService, getFs } from '@spinajs/fs';
import { Log } from '@spinajs/log-common';
import type { ILogEntry } from '@spinajs/log-common';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';
import { runInTenant } from '../src/index.js';
import { TenantFsGuard } from '../src/fs.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

// `files` is a local provider that holds no tenant's files, on the folder that holds the tenant provider's backend and
// a dedicated provider: the usual default provider of an application.
const root = join(tmpdir(), `spinajs-tenancy-foreign-${process.pid}`);
const data = join(root, 'data');
const uploadsDir = join(data, 'uploads');
const bucketDir = join(data, 'bucket');
const thirdDir = join(root, 'third');

const noLocalFiles = (): Promise<never> => Promise.reject(new IOFail('fsForeignRemote keeps no local files'));

@Injectable('fs')
@PerInstanceCheck()
class fsForeignRemote extends fs {
  constructor(public Options: { name: string }) {
    super();
  }
  public get Name(): string {
    return this.Options.name;
  }
  public resolvePath(path: string): string {
    return path;
  }
  public tmppath(): string {
    return 'tmp';
  }
  protected doDownload(): Promise<never> { return noLocalFiles(); }
  protected doUpload(): Promise<never> { return noLocalFiles(); }
  protected doRead(): Promise<never> { return noLocalFiles(); }
  protected doReadStream(): Promise<never> { return noLocalFiles(); }
  protected doWrite(): Promise<never> { return noLocalFiles(); }
  protected doWriteStream(): Promise<never> { return noLocalFiles(); }
  protected doAppend(): Promise<never> { return noLocalFiles(); }
  protected doExists(): Promise<never> { return noLocalFiles(); }
  protected doDirExists(): Promise<never> { return noLocalFiles(); }
  protected doStat(): Promise<never> { return noLocalFiles(); }
  protected doIsDir(): Promise<never> { return noLocalFiles(); }
  protected doList(): Promise<never> { return noLocalFiles(); }
  protected doMkdir(): Promise<never> { return noLocalFiles(); }
  protected doRm(): Promise<never> { return noLocalFiles(); }
  protected doCopy(): Promise<never> { return noLocalFiles(); }
  protected doMove(): Promise<never> { return noLocalFiles(); }
  protected doRename(): Promise<never> { return noLocalFiles(); }
  protected doZip(): Promise<never> { return noLocalFiles(); }
  protected doUnzip(): Promise<never> { return noLocalFiles(); }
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

const PROVIDERS = [
  { service: 'fsNative', name: 'files', basePath: data },
  { service: 'fsNative', name: 'uploads-shared', basePath: uploadsDir },
  { service: 'fsNative', name: 'bucket', basePath: bucketDir },
  { service: 'fsNative', name: 'third', basePath: thirdDir },
  { service: 'fsTenant', name: 'uploads', provider: 'uploads-shared', dedicated: { bigcorp: 'bucket' } },
  { service: 'fsForeignRemote', name: 'remote' },
];

function boot(extra: Array<Record<string, unknown>> = []): Promise<TestApp> {
  return createTestApp({
    config: { fs: { defaultProvider: 'files', providers: [...PROVIDERS, ...extra] } },
    register: (container) => container.register(SilentLog).as(Log),
    resolve: [fsService],
  });
}

/** Every file under `dir` with its content; a link is listed, not followed. */
function tree(dir: string): string {
  const out: string[] = [];
  const walk = (at: string): void => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      const path = join(at, entry.name);
      if (entry.isSymbolicLink()) {
        out.push(`${path}@`);
        continue;
      }
      out.push(entry.isDirectory() ? `${path}/` : `${path}=${readFileSync(path, 'utf-8')}`);
      if (entry.isDirectory()) walk(path);
    }
  };
  walk(dir);
  return out.sort().join('\n');
}

/** The number of statSync and realpathSync.native calls `run` makes. */
async function localCallsOf(run: () => Promise<unknown>): Promise<number> {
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
    await run();
  } finally {
    Object.assign(nodeFs, { statSync });
    Object.assign(realpathSync, { native });
    syncBuiltinESMExports();
  }
  return calls;
}

const outcome = (run: () => Promise<unknown>): Promise<unknown> => run().then((value) => value, (error: unknown) => error);

describe('files per tenant: a provider that holds no tenant files on the folder above them', function () {
  this.timeout(60000);
  let app: TestApp;

  before(async () => {
    for (const dir of [join(uploadsDir, 'tenants', 'beta'), join(uploadsDir, 'tenants', 'alpha'), bucketDir, join(data, 'plain'), thirdDir]) mkdirSync(dir, { recursive: true });
    writeFileSync(join(uploadsDir, 'tenants', 'beta', 'secret.txt'), 'BETA');
    writeFileSync(join(uploadsDir, 'tenants', 'alpha', 'own.txt'), 'ALPHA');
    writeFileSync(join(bucketDir, 'big.txt'), 'BIG');
    writeFileSync(join(thirdDir, 'x.txt'), 'X');
    symlinkSync(join(uploadsDir, 'tenants', 'beta'), join(data, 'jb'), 'junction');
    app = await boot();
  });

  after(async () => {
    await app?.dispose();
    rmSync(join(data, 'jb'), { force: true });
    rmSync(root, { recursive: true, force: true });
  });

  it("inside a tenant, a read through it of another tenant's file is refused", async () => {
    const read = await runInTenant('alpha', () => outcome(() => getFs('files').read('uploads/tenants/beta/secret.txt', 'utf-8')));

    expect(read, String(read)).to.be.instanceOf(InvalidOperation);
    expect(String(read)).to.match(/fs "files" path "uploads\/tenants\/beta\/secret\.txt" lies in the directory of fs "uploads-shared".*tenant "alpha".*use the tenant provider "uploads"/);
  });

  it("inside a tenant, every action through it on a path in a holder's directory is refused, through a junction, a '..' and for a path that does not exist yet", async () => {
    const files = () => getFs('files');
    const paths = ['uploads/tenants/beta/secret.txt', 'uploads/tenants/alpha/own.txt', 'bucket/big.txt', 'jb/secret.txt', 'plain/../uploads/tenants/beta/secret.txt', 'uploads/tenants/beta/new/x.txt', 'uploads'];
    const actions: Record<string, (path: string) => Promise<unknown>> = {
      read: (path) => files().read(path, 'utf-8'),
      write: (path) => files().write(path, 'w'),
      rm: (path) => files().rm(path),
      list: (path) => files().list(path),
    };
    const before = tree(data);
    const failures: string[] = [];
    for (const [name, action] of Object.entries(actions)) {
      for (const path of paths) {
        const answer = await runInTenant('alpha', () => outcome(() => action(path)));
        if (!(answer instanceof InvalidOperation)) failures.push(`${name}(${path}): ${String(answer)}`);
      }
    }
    expect(failures).to.deep.equal([]);
    expect(tree(data)).to.equal(before);
  });

  it('inside a tenant, a copy, move or zip through it of the folder that holds a backend, and a copy into a holder through it, are refused', async () => {
    const files = () => getFs('files');
    const third = () => getFs('third');
    for (const action of [() => files().copy('', 'all', third()), () => files().move('', 'all', third()), () => files().zip('', third(), 'all.zip'), () => third().copy('x.txt', 'uploads/tenants/beta/x.txt', files())]) {
      expect(await runInTenant('alpha', () => outcome(action))).to.be.instanceOf(InvalidOperation);
    }
    expect(readdirSync(thirdDir)).to.deep.equal(['x.txt']);
    expect(existsSync(join(uploadsDir, 'tenants', 'beta', 'x.txt'))).to.equal(false);
  });

  it("inside a tenant, a path of it outside every holder's directory works, and so do list and exists of the folder that holds them", async () => {
    await runInTenant('alpha', async () => {
      const files = getFs('files');
      await files.write('plain/a.txt', 'A');
      expect(await files.read('plain/a.txt', 'utf-8')).to.equal('A');
      expect(await files.list('plain')).to.deep.equal(['a.txt']);
      expect(await files.list('')).to.include.members(['uploads', 'bucket', 'plain']);
      expect(await files.exists('')).to.equal(true);
    });
  });

  it('outside a tenant scope it reaches every path, the operator path', async () => {
    const files = getFs('files');
    expect(await files.read('uploads/tenants/beta/secret.txt', 'utf-8')).to.equal('BETA');
    await files.write('uploads/tenants/beta/operator.txt', 'O');
    expect(await files.list('uploads/tenants/beta')).to.include('operator.txt');
    await files.rm('uploads/tenants/beta/operator.txt');
    await files.zip('uploads', getFs('third'), 'uploads.zip');
    expect(existsSync(join(thirdDir, 'uploads.zip'))).to.equal(true);
    rmSync(join(thirdDir, 'uploads.zip'));
  });

  it('a provider that is not local is not checked inside a tenant', async () => {
    const answer = await runInTenant('alpha', () => outcome(() => getFs('remote').read('uploads/tenants/beta/secret.txt')));

    expect(answer).to.be.instanceOf(IOFail).and.not.be.instanceOf(InvalidOperation);
  });

  it('costs no local file system call for an action on the tenant provider or on a provider that is not local; an action on it does', async () => {
    const reads = {
      tenant: () => runInTenant('alpha', () => getFs('uploads').read('own.txt', 'utf-8')),
      remote: () => runInTenant('alpha', () => outcome(() => getFs('remote').read('a.txt'))),
      foreign: () => runInTenant('alpha', () => getFs('files').read('plain/a.txt', 'utf-8')),
    };
    const guarded = { tenant: await localCallsOf(reads.tenant), remote: await localCallsOf(reads.remote), foreign: await localCallsOf(reads.foreign) };
    DI.unregister(TenantFsGuard);
    DI.uncache(Array.ofType(FsMiddleware));
    let unguarded: { tenant: number; remote: number; foreign: number };
    try {
      unguarded = { tenant: await localCallsOf(reads.tenant), remote: await localCallsOf(reads.remote), foreign: await localCallsOf(reads.foreign) };
    } finally {
      DI.register(TenantFsGuard).as(FsMiddleware);
      DI.uncache(Array.ofType(FsMiddleware));
    }

    expect(guarded.tenant, 'tenant provider').to.equal(unguarded.tenant);
    expect(guarded.remote, 'provider that is not local').to.equal(0);
    expect(guarded.foreign, `foreign provider: ${guarded.foreign - unguarded.foreign} calls of the check`).to.be.greaterThan(unguarded.foreign);
  });
});

describe('files per tenant: a provider that holds no tenant files, at boot', function () {
  this.timeout(60000);

  after(() => rmSync(root, { recursive: true, force: true }));

  it("a local provider that holds no tenant files on a holder's directory or inside it fails the boot; one above boots", async () => {
    mkdirSync(uploadsDir, { recursive: true });
    for (const [name, basePath] of [['on-backend', uploadsDir], ['in-backend', join(uploadsDir, 'sub')], ['in-bucket', join(bucketDir, 'x')]]) {
      await expect(boot([{ service: 'fsNative', name, basePath }]), name).to.be.rejectedWith(InvalidOption, new RegExp(`fs "${name}" \\(directory .+\\) holds no tenant's files but lies at or inside the directory of fs "(uploads-shared|bucket)"`));
    }
    const app = await boot();
    await app.dispose();
    expect(fsForeignRemote.name).to.equal('fsForeignRemote');
  });
});
