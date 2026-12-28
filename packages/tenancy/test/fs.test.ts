import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { crc32 } from 'node:zlib';
import { DI, Injectable, PerInstanceCheck } from '@spinajs/di';
import { IOFail, InvalidArgument, InvalidOperation, InvalidOption } from '@spinajs/exceptions';
import { FsMiddleware, URI, _read, copy as copyHelper, fs, fsService, fsTemp, fsWrapper, getFs, publishedFs, read as readHelper } from '@spinajs/fs';
import type { FsActionContext } from '@spinajs/fs';
// The real logger, as in an application and as in the whole suite, where other files load it.
import '@spinajs/log';
import { Log } from '@spinajs/log-common';
import type { ILogEntry } from '@spinajs/log-common';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';
import { TenantRequired, runAcrossTenants, runInTenant } from '../src/index.js';
import { TenantFsGuard, fsTenant } from '../src/fs.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

const root = join(tmpdir(), `spinajs-tenancy-fs-${process.pid}`);
const uploads = join(root, 'uploads');
const docs = join(root, 'docs');
const bucket = join(root, 'bucket');
const other = join(root, 'other');
const NATIVE = [
  { service: 'fsNative', name: 'uploads-shared', basePath: uploads },
  { service: 'fsNative', name: 'docs-shared', basePath: docs },
  { service: 'fsNative', name: 'bucket', basePath: bucket },
  { service: 'fsNative', name: 'other', basePath: other },
];
const VIEW = { service: 'fsPassThrough', name: 'uploads-view', provider: 'uploads' };
const SIDE = { service: 'fsPassThrough', name: 'uploads-side', provider: 'uploads-shared' };

@Injectable('fs')
@PerInstanceCheck()
class fsPassThrough extends fsWrapper {}

@Injectable('fs')
@PerInstanceCheck()
class fsTenantArchive extends fsTenant {}

@Injectable('fs')
@PerInstanceCheck()
class fsTenantTestTemp extends fsTemp {}

const noLocalFiles = (): Promise<never> => Promise.reject(new IOFail('fsRemoteStub keeps no local files'));

// A provider whose files are not on a local disk; its basePath option is not a directory it uses.
@Injectable('fs')
@PerInstanceCheck()
class fsRemoteStub extends fs {
  constructor(public Options: { name: string; basePath?: string }) {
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

class Recorder extends FsMiddleware {
  public static seen: string[] = [];

  public override order = 1;

  public before(ctx: FsActionContext): Promise<void> {
    Recorder.seen.push(...ctx.targets.map((target) => `${target.fs.Name}:${target.path}`));
    return Promise.resolve();
  }
}

const tenantRoot = (tenant: string, base = uploads) => join(base, 'tenants', tenant);
const tenantFile = (tenant: string, file: string) => join(tenantRoot(tenant), file);

async function rejection(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (err) {
    return err;
  }
  throw new Error('expected a rejection');
}

interface BootOptions {
  /** Options of the tenant provider `uploads`, which sits on `uploads-shared`. */
  uploads?: Record<string, unknown>;
  /** Options of the tenant provider `docs`, which sits on `docs-shared`. */
  docs?: Record<string, unknown>;
  providers?: Array<Record<string, unknown>>;
  config?: Record<string, unknown>;
  /** Lists `fs.providers` in reverse order. */
  reversed?: boolean;
}

function boot({ uploads: uploadsOptions = {}, docs: docsOptions = {}, providers = [], config = {}, reversed = false }: BootOptions = {}): Promise<TestApp> {
  for (const dir of [uploads, docs, bucket, other]) mkdirSync(dir, { recursive: true });
  const tenantProviders = [
    { service: 'fsTenant', name: 'uploads', provider: 'uploads-shared', ...uploadsOptions },
    { service: 'fsTenant', name: 'docs', provider: 'docs-shared', ...docsOptions },
  ];
  return createTestApp({
    config: { fs: { defaultProvider: 'other', providers: reversed ? [...NATIVE, ...tenantProviders, ...providers].reverse() : [...NATIVE, ...tenantProviders, ...providers] }, ...config },
    register: (container) => container.register(SilentLog).as(Log),
    resolve: [fsService],
  });
}

// A boot that resolves is disposed, so the next case can boot.
async function bootRefusal(options: BootOptions): Promise<unknown> {
  try {
    const app = await boot(options);
    await app.dispose();
  } catch (err) {
    return err;
  }
  return new Error('the boot resolved');
}

/** Every case whose boot did not fail with an InvalidOption matching its pattern. */
async function refusalsOf(cases: Array<[BootOptions, RegExp]>): Promise<string[]> {
  const failures: string[] = [];
  for (const [options, refusal] of cases) {
    const error = await bootRefusal(options);
    if (!(error instanceof InvalidOption) || !refusal.test(error.message)) failures.push(`${refusal.source} <- ${error instanceof Error ? error.message : String(error)}`);
  }
  return failures;
}

/** A stored zip archive whose entry names are taken as written, '../' included. */
function zipOf(entries: Record<string, string>): Buffer {
  const header = (size: number, fields: Array<[number, number, 2 | 4]>): Buffer => {
    const out = Buffer.alloc(size);
    for (const [at, value, bytes] of fields) (bytes === 4 ? out.writeUInt32LE(value, at) : out.writeUInt16LE(value, at));
    return out;
  };
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  for (const [name, text] of Object.entries(entries)) {
    const [data, file, offset] = [Buffer.from(text), Buffer.from(name), Buffer.concat(parts).length];
    const sizes: Array<[number, number, 2 | 4]> = [[4, 20, 2], [14, crc32(data), 4], [18, data.length, 4], [22, data.length, 4], [26, file.length, 2]];
    parts.push(header(30, [[0, 0x04034b50, 4], ...sizes]), file, data);
    central.push(header(46, [[0, 0x02014b50, 4], [6, 20, 2], ...sizes.map(([at, v, b]): [number, number, 2 | 4] => [at + 2, v, b]), [42, offset, 4]]), file);
  }
  const directory = Buffer.concat(central);
  const count = central.length / 2;
  const end = header(22, [[0, 0x06054b50, 4], [8, count, 2], [10, count, 2], [12, directory.length, 4], [16, Buffer.concat(parts).length, 4]]);
  return Buffer.concat([...parts, directory, end]);
}

/** Every file and directory under `dir` with its content, except `skip`. */
function tree(dir: string, skip: string): string {
  const out: string[] = [];
  const walk = (at: string): void => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      const path = join(at, entry.name);
      if (path === skip) continue;
      out.push(entry.isDirectory() ? `${path}/` : `${path}=${readFileSync(path, 'utf-8')}`);
      if (entry.isDirectory()) walk(path);
    }
  };
  walk(dir);
  return out.sort().join('\n');
}

const drain = (stream: NodeJS.ReadableStream) =>
  new Promise<string>((resolve, reject) => {
    let text = '';
    stream.on('data', (chunk) => (text += String(chunk)));
    stream.on('end', () => resolve(text));
    stream.on('error', reject);
  });

const finish = (stream: Awaited<ReturnType<fs['writeStream']>>, data: string) =>
  new Promise<void>((resolve, reject) => {
    stream.on('close', () => resolve());
    stream.on('error', reject);
    stream.end(data);
  });

const OWN = join(root, 'local-src.txt');

/** Every public action of the provider interface, with the hostile path in each path argument. */
const OPERATIONS: Record<string, (f: fs, p: string) => Promise<unknown>> = {
  read: (f, p) => f.read(p, 'utf-8'),
  readStream: async (f, p) => drain(await f.readStream(p)),
  write: (f, p) => f.write(p, 'w'),
  append: (f, p) => f.append(p, 'a'),
  writeStream: async (f, p) => finish(await f.writeStream(p), 'ws'),
  exists: (f, p) => f.exists(p),
  dirExists: (f, p) => f.dirExists(p),
  isDir: (f, p) => f.isDir(p),
  stat: (f, p) => f.stat(p),
  list: (f, p) => f.list(p),
  hasEntries: (f, p) => f.hasEntries(p),
  mkdir: (f, p) => f.mkdir(p),
  rm: (f, p) => f.rm(p),
  hash: (f, p) => f.hash(p),
  download: (f, p) => f.download(p),
  upload: (f, p) => f.upload(OWN, p),
  copyFrom: (f, p) => f.copy(p, 'out.txt'),
  copyTo: (f, p) => f.copy('own.txt', p),
  moveFrom: (f, p) => f.move(p, 'out.txt'),
  moveTo: (f, p) => f.move('own.txt', p),
  renameFrom: (f, p) => f.rename(p, 'out.txt'),
  renameTo: (f, p) => f.rename('own.txt', p),
  zip: (f, p) => f.zip(p, getFs('other'), 'z.zip'),
  unzipFrom: (f, p) => f.unzip(p, 'unzipped'),
  unzipTo: (f, p) => f.unzip('own.zip', p),
  signedUrl: (f, p) => f.signedUrl(p),
  resolvePath: (f, p) => Promise.resolve().then(() => f.resolvePath(p)),
};

// A drive path outside the provider's base: on Windows inside this test's directory; elsewhere no absolute path at all.
const DRIVE_OUTSIDE = process.platform === 'win32' ? join(root, 'outside', 'win.ini') : 'C:\\outside\\win.ini';
const CLIMBS = ['../beta/secret.txt', 'a/../../beta/secret.txt', '..\\beta\\secret.txt', '../../../uploads/tenants/beta/secret.txt', 'x\0.txt', DRIVE_OUTSIDE];
const MAPPED = ['/tenants/beta/secret.txt', '\\tenants\\beta\\secret.txt', join(uploads, 'tenants', 'beta', 'secret.txt'), '%2e%2e/beta/secret.txt', '\uff0e\uff0e/beta/secret.txt', '\u2025/beta/secret.txt', '', '.', '/'];

describe('fsTenant', () => {
  it('overrides every hook of fsWrapper: one left out would hand the backend a path without the prefix', () => {
    const hooks = (type: { prototype: object }) => Object.getOwnPropertyNames(type.prototype).filter((name) => /^do[A-Z]/.test(name));

    expect(hooks(fsWrapper)).to.include('doRead');
    expect(hooks(fsTenant)).to.include.members(hooks(fsWrapper));
  });
});

describe('files per tenant', function () {
  this.timeout(180000);
  let app: TestApp;

  before(async () => {
    DI.register(Recorder).as(FsMiddleware);
    app = await boot({ uploads: { dedicated: { bigcorp: 'bucket' } }, providers: [VIEW, SIDE] });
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

  it("stores a file under the tenant's prefix; another tenant does not see it", async () => {
    await runInTenant('alpha', () => getFs('uploads').write('logo.png', 'alpha logo'));

    expect(readFileSync(tenantFile('alpha', 'logo.png'), 'utf-8')).to.equal('alpha logo');
    expect(await runInTenant('alpha', () => getFs('uploads').read('logo.png', 'utf-8'))).to.equal('alpha logo');
    expect(await runInTenant('alpha', () => getFs('uploads').list(''))).to.deep.equal(['logo.png']);
    expect(await runInTenant('beta', () => getFs('uploads').exists('logo.png'))).to.equal(false);
    await getFs('uploads-shared').rm('tenants/alpha');
    await runInTenant('alpha', () => getFs('uploads').write('again.txt', 'again'));
    expect(await runInTenant('alpha', () => getFs('uploads').list(''))).to.deep.equal(['again.txt']);
  });

  it('refuses an action with no tenant scope and across all tenants, before any other middleware', async () => {
    await expect(getFs('uploads').write('x.txt', 'x')).to.be.rejectedWith(TenantRequired);
    await expect(runAcrossTenants('backup', () => getFs('uploads').list(''))).to.be.rejectedWith(TenantRequired);

    expect(Recorder.seen).to.deep.equal([]);
  });

  it("a path cannot leave the tenant's prefix", async () => {
    await expect(runInTenant('alpha', () => getFs('uploads').write('../beta/x.txt', 'x'))).to.be.rejectedWith(InvalidArgument);

    await runInTenant('alpha', () => getFs('uploads').mkdir('tenants/beta'));
    await runInTenant('alpha', () => getFs('uploads').write('/tenants/beta/y.txt', 'y'));

    expect(existsSync(join(uploads, 'tenants', 'alpha', 'tenants', 'beta', 'y.txt'))).to.equal(true);
    expect(existsSync(tenantFile('beta', 'y.txt'))).to.equal(false);

    await expect(runInTenant('alpha', async () => getFs('uploads').resolvePath('../beta/y.txt'))).to.be.rejectedWith(InvalidArgument);
    const inside = await runInTenant('alpha', async () => getFs('uploads').resolvePath('docs/../y.txt'));
    expect(inside).to.equal(join(uploads, 'tenants', 'alpha', 'y.txt'));
  });

  it('a tenant with a dedicated provider writes there, without a prefix', async () => {
    await runInTenant('bigcorp', () => getFs('uploads').write('logo.png', 'big'));

    expect(readFileSync(join(bucket, 'logo.png'), 'utf-8')).to.equal('big');
    await runInTenant('bigcorp', () => getFs('uploads').zip('logo.png', getFs('other'), 'big.zip'));
    expect(readFileSync(join(await getFs('other').unzip('big.zip', 'big-unzipped'), 'logo.png'), 'utf-8')).to.equal('big');
  });

  it('hands out the tenant provider by its name, one instance per name, and its backend as itself', () => {
    expect(getFs('other')).to.equal(publishedFs('other'));
    expect(getFs('uploads')).to.be.instanceOf(fsTenant);
    expect(getFs('uploads')).to.equal(getFs('uploads'));
    expect(getFs('uploads-shared')).to.not.be.instanceOf(fsTenant);
    expect(getFs('uploads-shared').BasePath).to.equal(resolve(uploads));
  });

  it('reports ScopedPaths, and a wrapper on top of it is still refused outside a tenant', async () => {
    expect(getFs('uploads').ScopedPaths).to.equal(true);
    expect(getFs('uploads-view')).to.be.instanceOf(fsPassThrough);
    expect(getFs('uploads-view').ScopedPaths).to.equal(true);
    expect(await rejection(() => getFs('uploads-view').read('a.txt'))).to.be.instanceOf(TenantRequired);
    await runInTenant('alpha', () => getFs('uploads').write('a.txt', 'x'));
    expect(await runInTenant('alpha', () => getFs('uploads-view').read('a.txt', 'utf-8'))).to.equal('x');
  });

  it('refuses the backend by its own name inside a tenant and allows it outside', async () => {
    await runInTenant('alpha', () => getFs('uploads').write('a.txt', 'x'));
    expect(await runInTenant('alpha', () => rejection(() => getFs('uploads-shared').list('')))).to.be.instanceOf(InvalidOperation);
    expect(await getFs('uploads-shared').exists('tenants/alpha/a.txt')).to.equal(true);
  });

  it('refuses another provider on the backend inside a tenant: it would show every tenant its files', async () => {
    await runInTenant('beta', () => getFs('uploads').write('secret.txt', 'beta'));
    const side = getFs('uploads-side');

    expect(await runInTenant('alpha', () => rejection(() => side.read('tenants/beta/secret.txt', 'utf-8')))).to.be.instanceOf(InvalidOperation);
    expect(await runInTenant('alpha', () => rejection(() => side.list('')))).to.be.instanceOf(InvalidOperation);
    expect(await runInTenant('alpha', () => rejection(() => getFs('docs').copy('a.txt', 'a.txt', side)))).to.be.instanceOf(InvalidOperation);
    expect(await side.read('tenants/beta/secret.txt', 'utf-8')).to.equal('beta');
  });

  it('every operation with a hostile path is refused or stays in the tenant, and shows nothing of another', async () => {
    await runInTenant('beta', async () => {
      await getFs('uploads').write('secret.txt', 'BETA-SECRET');
      await getFs('uploads').write('zz-beta-marker.txt', 'BETA-SECRET');
    });
    writeFileSync(OWN, 'local');
    const betaRoot = tenantRoot('beta');
    const before = tree(root, tenantRoot('alpha'));
    const failures: string[] = [];
    for (const [name, operation] of Object.entries(OPERATIONS)) {
      for (const path of [...CLIMBS, ...MAPPED]) {
        rmSync(tenantRoot('alpha'), { recursive: true, force: true });
        mkdirSync(tenantRoot('alpha'), { recursive: true });
        writeFileSync(tenantFile('alpha', 'own.txt'), 'own');
        writeFileSync(tenantFile('alpha', 'own.zip'), zipOf({ 'a.txt': 'A' }));
        const outcome = await runInTenant('alpha', () => operation(getFs('uploads'), path)).then(
          (value: unknown) => ({ value }),
          (error: unknown) => ({ error }),
        );
        rmSync(join(other, 'z.zip'), { force: true });
        const shown = 'error' in outcome ? String(outcome.error instanceof Error ? outcome.error.message : outcome.error) : JSON.stringify(outcome.value) ?? '';
        const label = `${name}(${JSON.stringify(path)})`;
        if (CLIMBS.includes(path) && !('error' in outcome && outcome.error instanceof InvalidArgument)) failures.push(`${label} was not refused`);
        if (/BETA-SECRET|zz-beta-marker/.test(shown) || (!path.includes(betaRoot) && shown.includes(betaRoot))) failures.push(`${label} showed ${shown}`);
        if (name === 'resolvePath' && 'value' in outcome && !String(outcome.value).startsWith(tenantRoot('alpha'))) failures.push(`${label} resolved to ${String(outcome.value)}`);
        if (tree(root, tenantRoot('alpha')) !== before) failures.push(`${label} changed files outside the tenant`);
      }
    }
    expect(failures).to.deep.equal([]);
  });

  it('a symbolic link below a tenant root never leads to another tenant', async () => {
    await runInTenant('beta', () => getFs('uploads').write('secret.txt', 'BETA-SECRET'));
    mkdirSync(tenantRoot('alpha'), { recursive: true });
    const link = join(tenantRoot('alpha'), 'link');
    symlinkSync(tenantRoot('beta'), link, 'junction');
    symlinkSync(tenantRoot('beta'), tenantRoot('delta'), 'junction');
    await runInTenant('alpha2', () => getFs('uploads').write('x.txt', 'ALPHA2'));
    symlinkSync(tenantRoot('alpha2'), join(tenantRoot('alpha'), 'l2'), 'junction');
    try {
      for (const [tenant, path] of [['alpha', 'link/secret.txt'], ['alpha', 'link'], ['delta', 'secret.txt'], ['delta', ''], ['alpha', 'l2/x.txt']]) {
        const files = () => getFs('uploads');
        await expect(runInTenant(tenant, () => files().read(path, 'utf-8'))).to.be.rejectedWith(InvalidArgument, /symbolic link/);
        await expect(runInTenant(tenant, () => files().write(join(path, 'w.txt'), 'w'))).to.be.rejectedWith(InvalidArgument, /symbolic link/);
        await expect(runInTenant(tenant, () => files().list(path))).to.be.rejectedWith(InvalidArgument, /symbolic link/);
        await expect(runInTenant(tenant, () => files().rm(path))).to.be.rejectedWith(InvalidArgument, /symbolic link/);
        await expect(runInTenant(tenant, async () => files().resolvePath(path))).to.be.rejectedWith(InvalidArgument, /symbolic link/);
      }
    } finally {
      for (const made of [link, tenantRoot('delta'), join(tenantRoot('alpha'), 'l2')]) rmSync(made, { force: true });
    }
    expect(readFileSync(tenantFile('beta', 'secret.txt'), 'utf-8')).to.equal('BETA-SECRET');
  });

  it("copy and move between providers confine each side on its own; a tenant provider's backend is refused in a tenant", async () => {
    await runInTenant('beta', () => getFs('uploads').write('secret.txt', 'BETA-SECRET'));
    await runInTenant('alpha', async () => {
      const [up, doc, shared] = [getFs('uploads'), getFs('docs'), getFs('other')];
      await up.write('a.txt', 'A');
      await up.copy('a.txt', 'kept.txt', doc);
      await up.copy('a.txt', 'to-docs.txt', doc);
      await up.copy('a.txt', 'to-other.txt', shared);
      await shared.move('to-other.txt', 'back.txt', up);
      await doc.move('to-docs.txt', 'moved.txt', up);

      await expect(up.copy('a.txt', 'raw.txt', getFs('uploads-shared'))).to.be.rejectedWith(InvalidOperation, /without the tenant's view/);
      await expect(up.move('a.txt', 'raw.txt', getFs('uploads-shared'))).to.be.rejectedWith(InvalidOperation, /without the tenant's view/);
      await expect(shared.copy('back.txt', 'raw.txt', getFs('docs-shared'))).to.be.rejectedWith(InvalidOperation);
      await expect(getFs('uploads-shared').write('raw.txt', 'x')).to.be.rejectedWith(InvalidOperation);
      await expect(up.upload(tenantFile('beta', 'secret.txt'), 'stolen.txt')).to.be.rejectedWith(InvalidArgument, /outside this tenant's own/);
    });

    expect(readFileSync(join(tenantRoot('alpha', docs), 'kept.txt'), 'utf-8')).to.equal('A');
    expect(existsSync(join(tenantRoot('alpha', docs), 'to-docs.txt'))).to.equal(false);
    expect(readFileSync(tenantFile('alpha', 'back.txt'), 'utf-8')).to.equal('A');
    expect(readFileSync(tenantFile('alpha', 'moved.txt'), 'utf-8')).to.equal('A');
    expect(existsSync(join(other, 'to-other.txt'))).to.equal(false);
    for (const raw of [join(uploads, 'raw.txt'), join(docs, 'raw.txt'), tenantFile('alpha', 'stolen.txt')]) expect(existsSync(raw)).to.equal(false);
  });

  it("a dedicated provider is refused by its own name in every tenant, its owner's included, by an instance taken in its owner's scope and as a destination", async () => {
    await runInTenant('bigcorp', () => getFs('uploads').write('logo.png', 'BIG'));
    const earlier = await runInTenant('bigcorp', async () => getFs('bucket'));
    writeFileSync(OWN, 'local');
    writeFileSync(join(other, 'good.zip'), zipOf({ 'g.txt': 'G' }));
    const before = tree(bucket, '');
    const failures: string[] = [];
    // resolvePath is no action: it answers a path string, and an upload() from it is refused (assertOwnSource)
    for (const [name, operation] of Object.entries(OPERATIONS).filter(([op]) => op !== 'resolvePath')) {
      for (const files of [() => getFs('bucket'), () => earlier]) {
        const outcome = await runInTenant('alpha', () => operation(files(), 'logo.png')).then(() => 'resolved', (error: unknown) => error);
        if (!(outcome instanceof InvalidOperation)) failures.push(`${name}: ${String(outcome)}`);
      }
    }
    await runInTenant('alpha', async () => {
      const [up, shared, theirs] = [getFs('uploads'), getFs('other'), getFs('bucket')];
      await up.write('a.txt', 'A');
      const writes = [() => up.copy('a.txt', 'c.txt', theirs), () => up.move('a.txt', 'c.txt', theirs), () => up.zip('a.txt', theirs, 'z.zip'), () => shared.unzip('good.zip', 'u', theirs), () => shared.copy('good.zip', 'c.zip', theirs)];
      for (const write of writes) await expect(write()).to.be.rejectedWith(InvalidOperation, /without the tenant's view/);
      for (const read of [() => readHelper('logo.png', 'utf-8', 'bucket'), () => _read('logo.png', 'utf-8', 'bucket'), () => new URI('fs://bucket/logo.png').Fs.read('logo.png'), () => publishedFs('bucket')!.list(''), () => copyHelper('a.txt', 'c.txt', up, 'bucket')]) await expect(read()).to.be.rejectedWith(InvalidOperation);
      expect(await getFs('uploads').exists('logo.png')).to.equal(false);
      await expect(up.upload(join(bucket, 'logo.png'), 'stolen.png')).to.be.rejectedWith(InvalidArgument, /outside this tenant's own/);
    });
    expect(failures).to.deep.equal([]);
    expect(tree(bucket, '')).to.equal(before);
    for (const raw of [() => getFs('bucket').read('logo.png', 'utf-8'), () => getFs('bucket').upload(tenantFile('beta', 'secret.txt'), 'x'), () => getFs('bucket').unzip('good.zip', '')]) await expect(runInTenant('bigcorp', async () => { await raw(); })).to.be.rejectedWith(InvalidOperation);
    expect(await getFs('bucket').read('logo.png', 'utf-8')).to.equal('BIG');
  });

  it('an archive of one tenant cannot write into another, also a tenant whose id its own prefixes', async () => {
    const evil = zipOf({ '../acme2/slip.txt': 'X', '../../escape.txt': 'X', 'ok/inner.txt': 'OK' });
    writeFileSync(join(other, 'evil.zip'), evil);
    await runInTenant('acme2', () => getFs('uploads').write('mine.txt', 'acme2'));
    await runInTenant('acme', async () => {
      const up = getFs('uploads');
      await up.write('evil.zip', evil);
      await up.write('good.zip', zipOf({ 'ok/inner.txt': 'OK' }));
      await expect(up.unzip('evil.zip', '')).to.be.rejectedWith(InvalidOperation, /below the tenant's root/);
      await expect(getFs('other').unzip('evil.zip', '/', up)).to.be.rejectedWith(InvalidOperation, /below the tenant's root/);
      await expect(up.unzip('evil.zip', 'x')).to.be.rejectedWith(IOFail, /resolves outside the destination/);
      expect(await up.exists('x/ok/inner.txt')).to.equal(false);
      await up.unzip('good.zip', 'x');
      expect(await up.exists('mine.txt')).to.equal(false);
      expect(await up.list('')).to.have.members(['evil.zip', 'good.zip', 'x']);
    });

    expect(readFileSync(join(tenantRoot('acme'), 'x', 'ok', 'inner.txt'), 'utf-8')).to.equal('OK');
    expect(readdirSync(tenantRoot('acme2'))).to.deep.equal(['mine.txt']);
    for (const escape of [join(uploads, 'tenants', 'escape.txt'), join(uploads, 'escape.txt')]) expect(existsSync(escape)).to.equal(false);
  });

  it('an fsTenant refuses an action with no tenant scope also when TenantFsGuard does not run', async () => {
    DI.unregister(TenantFsGuard);
    DI.uncache(Array.ofType(FsMiddleware));
    try {
      await expect(getFs('uploads').write('unguarded.txt', 'x')).to.be.rejectedWith(TenantRequired);
    } finally {
      DI.register(TenantFsGuard).as(FsMiddleware);
      DI.uncache(Array.ofType(FsMiddleware));
    }
    expect(existsSync(join(uploads, 'unguarded.txt'))).to.equal(false);
  });

  it("refuses an unzip into a tenant's whole root through a wrapper on top of the tenant provider", async () => {
    writeFileSync(join(other, 'view.zip'), zipOf({ 'v.txt': 'V' }));
    await expect(runInTenant('acme', () => getFs('other').unzip('view.zip', '', getFs('uploads-view')))).to.be.rejectedWith(InvalidOperation, /below the tenant's root/);
    expect(existsSync(join(tenantRoot('acme'), 'v.txt'))).to.equal(false);
  });
});

describe('files per tenant on a backend that is a wrapper on a local provider', function () {
  this.timeout(60000);
  let app: TestApp;

  before(async () => {
    app = await boot({ uploads: { provider: 'uploads-pass' }, providers: [{ service: 'fsPassThrough', name: 'uploads-pass', provider: 'uploads-shared' }] });
  });

  after(async () => {
    await app?.dispose();
    rmSync(root, { recursive: true, force: true });
  });

  it('a symbolic link below a tenant root never leads to another tenant', async () => {
    await runInTenant('alpha', () => getFs('uploads').write('secret.txt', 'ALPHA-SECRET'));
    mkdirSync(tenantRoot('beta'), { recursive: true });
    const link = join(tenantRoot('beta'), 'link');
    symlinkSync(tenantRoot('alpha'), link, 'junction');
    try {
      const files = () => getFs('uploads');
      for (const path of ['link/secret.txt', 'link']) {
        await expect(runInTenant('beta', () => files().read(path, 'utf-8'))).to.be.rejectedWith(InvalidArgument, /symbolic link/);
        await expect(runInTenant('beta', () => files().write(join(path, 'w.txt'), 'w'))).to.be.rejectedWith(InvalidArgument, /symbolic link/);
        await expect(runInTenant('beta', () => files().list(path))).to.be.rejectedWith(InvalidArgument, /symbolic link/);
        await expect(runInTenant('beta', () => files().rm(path))).to.be.rejectedWith(InvalidArgument, /symbolic link/);
        await expect(runInTenant('beta', async () => files().resolvePath(path))).to.be.rejectedWith(InvalidArgument, /symbolic link/);
      }
    } finally {
      rmSync(link, { force: true });
    }
    expect(readFileSync(tenantFile('alpha', 'secret.txt'), 'utf-8')).to.equal('ALPHA-SECRET');
  });

  it("an upload cannot take its source from another tenant's files", async () => {
    await runInTenant('beta', () => getFs('uploads').write('secret.txt', 'BETA-SECRET'));
    await expect(runInTenant('alpha', () => getFs('uploads').upload(tenantFile('beta', 'secret.txt'), 'stolen.txt'))).to.be.rejectedWith(InvalidArgument, /outside this tenant's own/);
    expect(existsSync(tenantFile('alpha', 'stolen.txt'))).to.equal(false);
  });
});

describe('files per tenant: the configuration at boot', function () {
  this.timeout(60000);

  after(() => rmSync(root, { recursive: true, force: true }));

  it('reads the prefix of each tenant provider, and fails the boot for a prefix that could leave it', async () => {
    const app = await boot({ docs: { prefix: 'by-tenant/${tenant}' } });
    try {
      await runInTenant('alpha', () => getFs('docs').write('a.txt', 'A'));
    } finally {
      await app.dispose();
    }
    expect(readFileSync(join(docs, 'by-tenant', 'alpha', 'a.txt'), 'utf-8')).to.equal('A');
    for (const prefix of ['tenants/', '${tenant}/${tenant}/', '../${tenant}/', '/${tenant}/', 'a\\${tenant}/', 'a/./${tenant}/']) {
      await expect(boot({ uploads: { prefix } }), prefix).to.be.rejectedWith(InvalidOption, /fs "uploads": prefix/);
    }
  });

  it('a tenant provider guarded by authz-fs fails the boot, in audit and in enforce mode, and so does a provider on top of it', async () => {
    // the way out it names is another provider, never mode "off": FsAcl and relation checks reach the ACL in every mode
    await expect(boot({ config: { authz: { fs: { uploads: { mode: 'enforce' } } } } })).to.be.rejectedWith(InvalidOption, /fs "uploads" is a tenant provider, which .*authz\.fs\.uploads\.mode is "enforce".*on a provider that is neither a tenant provider nor on top of one\.$/);
    await expect(boot({ config: { authz: { fs: { uploads: { mode: 'audit' } } } } })).to.be.rejectedWith(InvalidOption, /authz\.fs\.uploads\.mode is "audit"/);
    await expect(boot({ providers: [VIEW], config: { authz: { fs: { 'uploads-view': { mode: 'enforce' } } } } })).to.be.rejectedWith(InvalidOption, /fs "uploads-view" sits on the tenant provider "uploads", which .*authz\.fs\.uploads-view\.mode is "enforce"/);

    const app = await boot({ config: { authz: { fs: { uploads: { mode: 'off' }, other: { mode: 'enforce' } } } } });
    await app.dispose();
  });

  it('a dedicated provider that is not one tenant’s own fails the boot', async () => {
    const cases: Array<[BootOptions, RegExp]> = [
      [{ uploads: { dedicated: { bigcorp: 'docs' } } }, /fs "uploads"\.dedicated\.bigcorp names "docs", which is a tenant provider/],
      [{ uploads: { dedicated: { bigcorp: 'docs-shared' } } }, /names "docs-shared", which is the backend of the tenant provider "docs"/],
      [{ uploads: { dedicated: { bigcorp: 'bucket' } }, docs: { dedicated: { megacorp: 'bucket' } } }, /dedicated to the tenant "bigcorp" too/],
    ];
    for (const [options, refusal] of cases) await expect(boot(options)).to.be.rejectedWith(InvalidOption, refusal);
  });

  it("a dedicated provider whose chain meets a tenant provider, a backend or another tenant's dedicated provider fails the boot", async () => {
    const pass = (name: string, provider: string) => ({ service: 'fsPassThrough', name, provider });
    const failures = await refusalsOf([
      [{ uploads: { dedicated: { bigcorp: 'big-side' } }, providers: [pass('big-side', 'uploads-shared')] }, /fs "uploads"\.dedicated\.bigcorp names "big-side", which sits on "uploads-shared", the backend of the tenant provider "uploads": a dedicated provider belongs to one tenant/],
      [{ uploads: { dedicated: { bigcorp: 'x-on-bucket', megacorp: 'bucket' } }, providers: [pass('x-on-bucket', 'bucket')] }, /fs "uploads"\.dedicated\.megacorp names "bucket", which is below the dedicated provider "x-on-bucket" of the tenant "bigcorp"/],
      [{ uploads: { dedicated: { bigcorp: 'uploads-view' } }, providers: [VIEW] }, /fs "uploads"\.dedicated\.bigcorp names "uploads-view", which sits on "uploads", a tenant provider/],
      [{ uploads: { provider: 'shared-pass', dedicated: { bigcorp: 'uploads-shared' } }, providers: [pass('shared-pass', 'uploads-shared')] }, /fs "uploads"\.dedicated\.bigcorp names "uploads-shared", which is below the backend of the tenant provider "uploads"/],
      [{ uploads: { dedicated: { bigcorp: 'bucket' } }, docs: { provider: 'bucket-pass' }, providers: [pass('bucket-pass', 'bucket')] }, /fs "uploads"\.dedicated\.bigcorp names "bucket", which is below the backend of the tenant provider "docs"/],
    ]);
    expect(failures).to.deep.equal([]);
  });

  it('two tenant providers on one backend fail the boot, directly or through a wrapper, whatever their prefixes', async () => {
    const archive = (provider: string, prefix?: string) => ({ service: 'fsTenant', name: 'archive', provider, ...(prefix === undefined ? {} : { prefix }) });
    const sameBackend = /fs "archive" and fs "uploads" are tenant providers on the same backend \("uploads-shared"\): one backend serves one tenant provider/;
    const failures = await refusalsOf([
      [{ providers: [archive('uploads-shared', '${tenant}/')] }, sameBackend],
      [{ providers: [SIDE, archive('uploads-side', '${tenant}/')] }, sameBackend],
      [{ uploads: { prefix: '${tenant}/' }, providers: [archive('uploads-shared', '${tenant}-archive/')] }, sameBackend],
      [{ uploads: { prefix: '${tenant}/' }, providers: [SIDE, archive('uploads-side', '${tenant}-archive/')] }, sameBackend],
      [{ providers: [archive('uploads-shared')] }, sameBackend],
      [{ providers: [SIDE, archive('uploads-side')] }, sameBackend],
    ]);
    expect(failures).to.deep.equal([]);
  });

  it('a subclass of fsTenant registered under its own service name is held to the same boot checks', async () => {
    expect(fsTenantArchive.prototype).to.be.instanceOf(fsTenant);
    const failures = await refusalsOf([[{ providers: [{ service: 'fsTenantArchive', name: 'archive', provider: 'uploads-shared' }] }, /fs "archive" and fs "uploads" are tenant providers on the same backend/]]);
    expect(failures).to.deep.equal([]);
  });

  it("a dedicated provider on the parent directory of the backend fails the boot, in any order of fs.providers: through it one tenant would read another's files", async () => {
    mkdirSync(join(uploads, 'tenants', 'alpha'), { recursive: true });
    writeFileSync(join(uploads, 'tenants', 'alpha', 'secret.txt'), 'ALPHA');
    for (const reversed of [false, true]) {
      const options: BootOptions = { uploads: { dedicated: { bigcorp: 'above' } }, providers: [{ service: 'fsNative', name: 'above', basePath: root }], reversed };
      const booted = await boot(options).then(
        (app) => ({ app }),
        (error: unknown) => ({ error }),
      );
      if ('app' in booted) {
        const leaked = await runInTenant('bigcorp', () => getFs('uploads').read('uploads/tenants/alpha/secret.txt', 'utf-8')).catch((error: unknown) => error);
        await booted.app.dispose();
        expect.fail(`the boot resolved (reversed: ${String(reversed)}); bigcorp read ${String(leaked)}`);
        return;
      }
      expect(booted.error).to.be.instanceOf(InvalidOption);
      expect(String(booted.error)).to.match(/the backend of the tenant provider "(uploads|docs)" \(directory ".+"\) and fs "above", dedicated to the tenant "bigcorp" \(directory ".+"\) are the same local directory or lie one inside the other/);
    }
  });

  it("a dedicated local provider with no basePath is compared by the working directory: above the backend it fails the boot", async () => {
    mkdirSync(join(uploads, 'tenants', 'alpha'), { recursive: true });
    writeFileSync(join(uploads, 'tenants', 'alpha', 'secret.txt'), 'ALPHA');
    const cwd = process.cwd();
    process.chdir(root);
    try {
      const booted = await boot({ uploads: { dedicated: { bigcorp: 'here' } }, providers: [{ service: 'fsNative', name: 'here' }] }).then(
        (app) => ({ app }),
        (error: unknown) => ({ error }),
      );
      if ('app' in booted) {
        const leaked = await runInTenant('bigcorp', () => getFs('uploads').read('uploads/tenants/alpha/secret.txt', 'utf-8')).catch((error: unknown) => error);
        await booted.app.dispose();
        expect.fail(`the boot resolved; bigcorp read ${String(leaked)}`);
        return;
      }
      expect(booted.error).to.be.instanceOf(InvalidOption);
      expect(String(booted.error)).to.match(/and fs "here", dedicated to the tenant "bigcorp" \(directory ".+"\) are the same local directory or lie one inside the other/);
    } finally {
      process.chdir(cwd);
    }
  });

  it("two holders of tenants' files on the same or nested local directories fail the boot, also through a wrapper or a junction", async () => {
    const native = (name: string, basePath: string) => ({ service: 'fsNative', name, basePath });
    const pass = (name: string, provider: string) => ({ service: 'fsPassThrough', name, provider });
    mkdirSync(uploads, { recursive: true });
    const link = join(root, 'link-to-uploads');
    symlinkSync(uploads, link, 'junction');
    try {
      const failures = await refusalsOf([
        [{ uploads: { dedicated: { bigcorp: 'same' } }, providers: [native('same', uploads)] }, /fs "uploads-shared", the backend of the tenant provider "uploads" \(directory .+\) and fs "same", dedicated to the tenant "bigcorp" \(directory .+\) are the same local directory/],
        [{ uploads: { dedicated: { bigcorp: 'below' } }, providers: [native('below', join(uploads, 'dedicated', 'bigcorp'))] }, /fs "uploads-shared", .* and fs "below", dedicated to the tenant "bigcorp" .* lie one inside the other/],
        [{ docs: { provider: 'docs-nested' }, providers: [native('docs-nested', join(uploads, 'docs'))] }, /fs "uploads-shared", the backend of the tenant provider "uploads" .* and fs "docs-nested", the backend of the tenant provider "docs"/],
        [{ docs: { provider: 'docs-pass' }, providers: [pass('docs-pass', 'docs-nested'), native('docs-nested', join(uploads, 'docs'))] }, /fs "uploads-shared", .* and fs "docs-pass", the backend of the tenant provider "docs" \(directory .+docs"\)/],
        [{ uploads: { dedicated: { bigcorp: 'linked' } }, providers: [native('linked', join(link, 'bigcorp'))] }, /fs "uploads-shared", .* and fs "linked", dedicated to the tenant "bigcorp" \(directory .+link-to-uploads.+bigcorp"\)/],
      ]);
      expect(failures).to.deep.equal([]);
    } finally {
      rmSync(link, { force: true });
    }
  });

  it('boots holders on sibling directories, one tenant naming its dedicated provider in two tenant providers, also once through a wrapper, and a holder that is not a local provider', async () => {
    const remote = { service: 'fsRemoteStub', name: 'remote', basePath: uploads };
    const bucketView = { service: 'fsPassThrough', name: 'bucket-ro', provider: 'bucket' };
    const layouts: BootOptions[] = [
      { uploads: { dedicated: { bigcorp: 'bucket' } } },
      { uploads: { dedicated: { bigcorp: 'bucket' } }, docs: { dedicated: { bigcorp: 'bucket' } } },
      { uploads: { dedicated: { bigcorp: 'bucket' } }, docs: { dedicated: { bigcorp: 'bucket-ro' } }, providers: [bucketView] },
      { uploads: { dedicated: { bigcorp: 'remote' } }, providers: [remote] },
    ];
    for (const options of layouts) {
      const app = await boot(options);
      await app.dispose();
    }
    expect(fsRemoteStub.name).to.equal('fsRemoteStub');
  });

  it('boots two tenant providers on two backends, and one tenant that names one dedicated provider in two tenant providers', async () => {
    for (const options of [{}, { uploads: { dedicated: { bigcorp: 'bucket' } }, docs: { dedicated: { bigcorp: 'bucket' } } }]) {
      const app = await boot(options);
      await app.dispose();
    }
  });

  it('fails the boot when a provider two levels above a tenant provider is one the framework uses outside a tenant', async () => {
    const above = { service: 'fsPassThrough', name: 'uploads-view-2', provider: 'uploads-view' };
    const failures = await refusalsOf([[{ providers: [VIEW, above], config: { upload: { fs: { files: 'uploads-view-2' } } } }, /fs "uploads-view-2" sits on the tenant provider "uploads", .*upload\.fs\.files names it/]]);
    expect(failures).to.deep.equal([]);
  });

  it("upload.fs.prefix is a path, not a provider: a tenant provider of that name boots, and upload.fs.temp or files naming it still fail the boot", async () => {
    const app = await boot({ config: { upload: { fs: { temp: 'upload-temp', files: 'upload-files', prefix: 'uploads' } } } });
    await app.dispose();
    const failures = await refusalsOf([
      [{ config: { upload: { fs: { temp: 'uploads', files: 'upload-files', prefix: 'uploads' } } } }, /fs "uploads" is a tenant provider, which the framework uses outside any tenant scope: upload\.fs\.temp names it/],
      [{ providers: [VIEW], config: { upload: { fs: { temp: 'upload-temp', files: 'uploads-view', prefix: 'uploads' } } } }, /fs "uploads-view" sits on the tenant provider "uploads", .*upload\.fs\.files names it/],
    ]);
    expect(failures).to.deep.equal([]);
  });

  it('a tenant provider that the framework uses outside any tenant fails the boot', async () => {
    const cases: Array<[BootOptions, RegExp]> = [
      [{ config: { upload: { fs: { temp: 'other', files: 'uploads' } } } }, /fs "uploads" is a tenant provider, which the framework uses outside any tenant scope: upload\.fs\.files names it\. .*name a provider there that holds no tenant's files\.$/],
      [{ config: { email: { templateFs: 'docs' } } }, /fs "docs" is a tenant provider, .*email\.templateFs names it/],
      [{ config: { logger: { targets: [{ name: 'file', type: 'FileTarget', options: { path: 'app.log', fs: 'other', archiveFs: 'uploads' } }], rules: [{ name: '*', level: 'trace', target: 'file' }] } } }, /logger\.targets\[0\]\.options\.archiveFs/],
      [{ providers: [{ service: 'fsTemp', name: 'tmp-docs', provider: 'docs', cleanup: false }] }, /backend of the temporary file system "tmp-docs"/],
      [{ providers: [{ service: 'fsTenant', name: '__fs_http_response_templates__', provider: 'other' }] }, /starts with __fs_/],
    ];
    for (const [options, refusal] of cases) await expect(boot(options)).to.be.rejectedWith(InvalidOption, refusal);
  });

  it('a subclass of fsTemp under its own service name fails the boot as fsTemp does, on a tenant provider and on a provider on top of one', async () => {
    expect(fsTenantTestTemp.prototype).to.be.instanceOf(fsTemp);
    const failures = await refusalsOf([
      [{ providers: [{ service: 'fsTenantTestTemp', name: 'tmp-sub', provider: 'docs', cleanup: false }] }, /fs "docs" is a tenant provider, which the framework uses outside any tenant scope: it is the backend of the temporary file system "tmp-sub"/],
      [{ providers: [VIEW, { service: 'fsTenantTestTemp', name: 'tmp-sub-view', provider: 'uploads-view', cleanup: false }] }, /sits on the tenant provider "uploads", .*temporary file system "tmp-sub-view"/],
    ]);
    expect(failures).to.deep.equal([]);
  });

  it('fails the boot when a provider on top of a tenant provider is one the framework uses outside a tenant', async () => {
    for (const config of [{ upload: { fs: { files: 'uploads-view' } } }, { email: { templateFs: 'uploads-view' } }]) {
      expect(await rejection(() => boot({ providers: [VIEW], config }))).to.be.instanceOf(InvalidOption).with.property('message').that.matches(/fs "uploads-view" sits on the tenant provider "uploads"/);
    }
    const temp = { service: 'fsTemp', name: 'tmp-on-view', provider: 'uploads-view', cleanup: false };
    expect(await rejection(() => boot({ providers: [VIEW, temp] }))).to.be.instanceOf(InvalidOption).with.property('message').that.matches(/sits on the tenant provider "uploads", .*temporary file system "tmp-on-view"/);
  });
});

describe('TenantFsGuard: the file actions it is listed for', function () {
  this.timeout(60000);

  const listsGuard = async (filesystems: fs[], action: string): Promise<boolean> => {
    const listed = await Promise.resolve(DI.resolve(Array.ofType(FsMiddleware).for({ filesystems, action })));
    return listed.some((middleware) => middleware instanceof TenantFsGuard);
  };

  after(() => rmSync(root, { recursive: true, force: true }));

  it('is not listed for an action while no tenant provider is published', async () => {
    for (const dir of [uploads, docs, bucket, other]) mkdirSync(dir, { recursive: true });
    const app = await createTestApp({
      config: { fs: { defaultProvider: 'other', providers: NATIVE } },
      register: (container) => container.register(SilentLog).as(Log),
      resolve: [fsService],
    });
    try {
      expect(await listsGuard([getFs('other'), getFs('bucket')], 'copy')).to.equal(false);
      await getFs('other').write('plain.txt', 'plain');
      expect(readFileSync(join(other, 'plain.txt'), 'utf-8')).to.equal('plain');
    } finally {
      await app.dispose();
    }
  });

  it('is listed for an action that touches a tenant provider, also one that is not published', async () => {
    for (const dir of [uploads, docs, bucket, other]) mkdirSync(dir, { recursive: true });
    const app = await createTestApp({
      config: { fs: { defaultProvider: 'other', providers: NATIVE } },
      register: (container) => container.register(SilentLog).as(Log),
      resolve: [fsService],
    });
    try {
      const unpublished = new fsTenant({ service: 'fsTenant', name: 'unpublished', provider: 'other' });
      expect(await listsGuard([getFs('other'), unpublished], 'copy')).to.equal(true);
    } finally {
      await app.dispose();
    }
  });

  it('is listed for every action while a tenant provider is published', async () => {
    const app = await boot();
    try {
      for (const action of ['write', 'read', 'upload', 'rm', 'list']) {
        expect(await listsGuard([getFs('other')], action), action).to.equal(true);
        expect(await listsGuard([getFs('uploads')], action), action).to.equal(true);
      }
    } finally {
      await app.dispose();
    }
  });
});
