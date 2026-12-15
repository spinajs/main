import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Injectable, PerInstanceCheck } from '@spinajs/di';
import { InvalidArgument, InvalidOperation, ResourceDuplicated } from '@spinajs/exceptions';
import { fsService, fsWrapper, getFs } from '@spinajs/fs';
import { Log } from '@spinajs/log-common';
import type { ILogEntry } from '@spinajs/log-common';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';

import { runInTenant } from '../src/index.js';
import type { TenantDataPartContext } from '../src/index.js';
import { FsTenantExportStore, TenantFilesPart } from '../src/fs.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

// Named apart from the pass-through wrappers of the other fs suites: they load in one process, and fsService picks a class by name.
@Injectable('fs')
@PerInstanceCheck()
class fsLifecyclePass extends fsWrapper {}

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

const context = (id: string, keep: TenantDataPartContext['keep'] = [], state: 'deleting' | 'active' = 'deleting'): TenantDataPartContext => ({
  tenant: { id, slug: id, name: id, state, domains: [], settings: {} },
  keep,
});

const emptied = (dir: string): void => {
  for (const name of existsSync(dir) ? readdirSync(dir) : []) rmSync(join(dir, name), { recursive: true, force: true });
};

describe("a tenant's files in its export and its deletion", function () {
  this.timeout(15000);
  let app: TestApp;
  let root: string;
  let shared: string;
  let bigcorp: string;
  let frozen: string;
  let exports: string;

  before(async () => {
    root = mkdtempSync(join(tmpdir(), 'spinajs-tenancy-fs-lifecycle-'));
    [shared, bigcorp, frozen, exports] = ['uploads', 'bigcorp', 'frozen', 'exports'].map((dir) => join(root, dir));
    for (const dir of [shared, bigcorp, frozen, exports]) mkdirSync(dir, { recursive: true });
    app = await createTestApp({
      config: {
        fs: {
          defaultProvider: 'exports',
          providers: [
            { service: 'fsNative', name: 'uploads-shared', basePath: shared },
            { service: 'fsNative', name: 'bigcorp-files', basePath: bigcorp },
            { service: 'fsNative', name: 'frozen-files', basePath: frozen },
            { service: 'fsReadOnly', name: 'frozen-read-only', provider: 'frozen-files' },
            { service: 'fsNative', name: 'exports', basePath: exports },
            { service: 'fsTenant', name: 'uploads', provider: 'uploads-shared', dedicated: { bigcorp: 'bigcorp-files', frozen: 'frozen-read-only' } },
            { service: fsLifecyclePass.name, name: 'uploads-pass', provider: 'uploads' },
          ],
        },
      },
      register: (container) => container.register(SilentLog).as(Log),
      resolve: [fsService],
    });
  });

  after(async () => {
    await app?.dispose();
    rmSync(root, { recursive: true, force: true });
  });

  beforeEach(async () => {
    rmSync(join(shared, 'tenants'), { recursive: true, force: true });
    for (const dir of [bigcorp, frozen, exports]) emptied(dir);
    await runInTenant('acme', async () => {
      await getFs('uploads').mkdir('docs');
      await getFs('uploads').write('docs/contract.pdf', 'pdf');
      await getFs('uploads').write('logo.png', 'png');
    });
    await runInTenant('globex', () => getFs('uploads').write('logo.png', 'globex'));
    await runInTenant('bigcorp', () => getFs('uploads').write('logo.png', 'bigcorp'));
    writeFileSync(join(frozen, 'logo.png'), 'frozen');
  });

  it('writes an export to a provider and refuses to write over one', async () => {
    await runInTenant('acme', async () => {
      const writer = await new FsTenantExportStore().open({ fs: 'exports', path: 'acme' });
      await writer.append('models/Order.jsonl', ['{"Id":1}', '{"Id":2}']);
      await writer.append('models/Empty.jsonl', []);
      await writer.write('manifest.json', '{}');
    });
    expect(readFileSync(join(exports, 'acme', 'models', 'Order.jsonl'), 'utf-8')).to.eq('{"Id":1}\n{"Id":2}\n');
    expect(readFileSync(join(exports, 'acme', 'models', 'Empty.jsonl'), 'utf-8')).to.eq('');
    await expect(runInTenant('acme', () => new FsTenantExportStore().open({ fs: 'exports', path: 'acme' }))).to.be.rejectedWith(ResourceDuplicated);
  });

  it('refuses a folder that holds what a stopped export left, and a file at the path; takes an empty folder', async () => {
    mkdirSync(join(exports, 'stopped', 'models'), { recursive: true });
    writeFileSync(join(exports, 'stopped', 'models', 'Order.jsonl'), '{"Id":1}\n');
    writeFileSync(join(exports, 'a-file'), 'x');
    mkdirSync(join(exports, 'empty'));

    await expect(runInTenant('acme', () => new FsTenantExportStore().open({ fs: 'exports', path: 'stopped' }))).to.be.rejectedWith(ResourceDuplicated);
    await expect(runInTenant('acme', () => new FsTenantExportStore().open({ fs: 'exports', path: 'a-file' }))).to.be.rejectedWith(ResourceDuplicated);
    await runInTenant('acme', async () => (await new FsTenantExportStore().open({ fs: 'exports', path: 'empty' })).write('manifest.json', '{}'));

    expect(readFileSync(join(exports, 'stopped', 'models', 'Order.jsonl'), 'utf-8')).to.eq('{"Id":1}\n');
    expect(readFileSync(join(exports, 'empty', 'manifest.json'), 'utf-8')).to.eq('{}');
  });

  it('refuses a target path that leaves its folder or has another spelling, and writes nothing', async () => {
    for (const path of ['acme/../globex', '../acme', '/acme', 'acme/', '', 'acme\\x']) {
      await expect(runInTenant('acme', () => new FsTenantExportStore().open({ fs: 'exports', path })), path).to.be.rejectedWith(InvalidArgument);
    }
    expect(readdirSync(exports)).to.deep.eq([]);
    expect(readdirSync(root).sort()).to.deep.eq(['bigcorp', 'exports', 'frozen', 'uploads']);
  });

  it("copies the tenant's files into the export, and only its own", async () => {
    // Named like a folder of the tenant: the export's own folder is left out only on the provider it is written to.
    const target = { fs: 'exports', path: 'docs' };
    const items = await runInTenant('acme', async () => new TenantFilesPart().export(context('acme'), target, await new FsTenantExportStore().open(target)));
    expect(items).to.eq(2);
    expect(readFileSync(join(exports, 'docs', 'files', 'uploads', 'docs', 'contract.pdf'), 'utf-8')).to.eq('pdf');
    expect(readFileSync(join(exports, 'docs', 'files', 'uploads', 'logo.png'), 'utf-8')).to.eq('png');
  });

  it("leaves the export's own folder out when it lies in the tenant's files", async () => {
    const target = { fs: 'uploads', path: 'out' };
    const items = await runInTenant('acme', async () => {
      await getFs('uploads').write('outbox.txt', 'mail');
      const writer = await new FsTenantExportStore().open(target);
      await writer.append('models/Order.jsonl', ['{"Id":1}']);
      return new TenantFilesPart().export(context('acme'), target, writer);
    });
    expect(items).to.eq(3);
    expect(readdirSync(join(shared, 'tenants', 'acme', 'out', 'files', 'uploads')).sort()).to.deep.eq(['docs', 'logo.png', 'outbox.txt']);
  });

  it('keeps an export written through a wrapper over the tenant provider, and leaves it out of the export', async () => {
    const target = { fs: 'uploads-pass', path: 'final' };
    const items = await runInTenant('acme', async () => {
      const writer = await new FsTenantExportStore().open(target);
      await writer.append('models/Order.jsonl', ['{"Id":1}']);
      return new TenantFilesPart().export(context('acme'), target, writer);
    });
    expect(items).to.eq(2);
    await runInTenant('acme', () => new TenantFilesPart().purge(context('acme', [target])));
    expect(readdirSync(join(shared, 'tenants', 'acme'))).to.deep.eq(['final']);
  });

  it('refuses a target spelled in another case than a folder that exists', async () => {
    await expect(runInTenant('acme', () => new FsTenantExportStore().open({ fs: 'uploads', path: 'Docs/final' }))).to.be.rejectedWith(InvalidArgument, 'spell it as listed');
    expect(readdirSync(join(shared, 'tenants', 'acme')).sort()).to.deep.eq(['docs', 'logo.png']);
  });

  it("purges the tenant's files, keeps a kept export, and leaves every other tenant's, shared or dedicated", async () => {
    await runInTenant('acme', async () => {
      await getFs('uploads').mkdir('final');
      await getFs('uploads').write('final/manifest.json', '{}');
      await getFs('uploads').write('final-old.txt', 'old');
    });
    await runInTenant('acme', () => new TenantFilesPart().purge(context('acme', [{ fs: 'uploads', path: 'final' }])));

    expect(readdirSync(join(shared, 'tenants', 'acme'))).to.deep.eq(['final']);
    expect(readFileSync(join(shared, 'tenants', 'globex', 'logo.png'), 'utf-8')).to.eq('globex');
    expect(readFileSync(join(bigcorp, 'logo.png'), 'utf-8')).to.eq('bigcorp');

    await runInTenant('acme', () => new TenantFilesPart().purge(context('acme')));
    expect(readdirSync(join(shared, 'tenants', 'acme'))).to.deep.eq([]);
    expect(existsSync(join(shared, 'tenants', 'globex', 'logo.png'))).to.eq(true);
  });

  it('keeps the kept export inside a folder and removes the rest of that folder', async () => {
    await runInTenant('acme', async () => {
      await getFs('uploads').mkdir('docs/exports/final');
      await getFs('uploads').write('docs/exports/final/manifest.json', '{}');
      await getFs('uploads').write('docs/exports/old.txt', 'old');
      await getFs('uploads').mkdir('doc');
      await getFs('uploads').write('doc/x.txt', 'x');
    });
    await runInTenant('acme', () => new TenantFilesPart().purge(context('acme', [{ fs: 'uploads', path: 'docs/exports/final' }, { fs: 'exports', path: 'docs' }])));

    expect(readdirSync(join(shared, 'tenants', 'acme'))).to.deep.eq(['docs']);
    expect(readdirSync(join(shared, 'tenants', 'acme', 'docs'))).to.deep.eq(['exports']);
    expect(readdirSync(join(shared, 'tenants', 'acme', 'docs', 'exports'))).to.deep.eq(['final']);
  });

  it("purges a tenant's dedicated provider, keeps its root, and leaves the shared backend alone", async () => {
    await runInTenant('bigcorp', () => new TenantFilesPart().purge(context('bigcorp')));
    expect(readdirSync(bigcorp)).to.deep.eq([]);
    expect(readdirSync(join(shared, 'tenants')).sort()).to.deep.eq(['acme', 'globex']);
  });

  it('purges nothing of a tenant that never wrote a file', async () => {
    await runInTenant('initech', () => new TenantFilesPart().purge(context('initech')));
    expect(readdirSync(join(shared, 'tenants')).sort()).to.deep.eq(['acme', 'globex']);
  });

  it('stops at a read-only provider of the tenant and removes nothing there', async () => {
    await expect(runInTenant('frozen', () => new TenantFilesPart().purge(context('frozen')))).to.be.rejectedWith(InvalidOperation, 'read-only');
    expect(readFileSync(join(frozen, 'logo.png'), 'utf-8')).to.eq('frozen');
  });

  it("refuses a link in the tenant's files that leads to another tenant's, and removes nothing through it", async () => {
    const link = join(shared, 'tenants', 'acme', 'globex');
    symlinkSync(join(shared, 'tenants', 'globex'), link, 'junction');
    try {
      const target = { fs: 'exports', path: 'acme' };
      await expect(runInTenant('acme', async () => new TenantFilesPart().export(context('acme'), target, await new FsTenantExportStore().open(target)))).to.be.rejectedWith(InvalidArgument, 'symbolic link');
      await expect(runInTenant('acme', () => new TenantFilesPart().purge(context('acme')))).to.be.rejectedWith(InvalidArgument, 'symbolic link');
      expect(readFileSync(join(shared, 'tenants', 'globex', 'logo.png'), 'utf-8')).to.eq('globex');
      expect(existsSync(join(exports, 'acme', 'files', 'uploads', 'globex'))).to.eq(false);
    } finally {
      rmSync(link);
    }
  });

  it('removes a link inside a folder of the tenant without following it', async () => {
    symlinkSync(join(shared, 'tenants', 'globex'), join(shared, 'tenants', 'acme', 'docs', 'globex'), 'junction');
    await runInTenant('acme', () => new TenantFilesPart().purge(context('acme')));
    expect(readdirSync(join(shared, 'tenants', 'acme'))).to.deep.eq([]);
    expect(readFileSync(join(shared, 'tenants', 'globex', 'logo.png'), 'utf-8')).to.eq('globex');
  });

  it('refuses a tenant that is not deleting, and a purge from another scope', async () => {
    await expect(runInTenant('acme', () => new TenantFilesPart().purge(context('acme', [], 'active')))).to.be.rejectedWith(InvalidOperation, 'only while it is deleting');
    await expect(runInTenant('globex', () => new TenantFilesPart().purge(context('acme')))).to.be.rejectedWith(InvalidOperation, 'inside its own scope');
    expect(readdirSync(join(shared, 'tenants', 'acme')).sort()).to.deep.eq(['docs', 'logo.png']);
    expect(readdirSync(join(shared, 'tenants', 'globex'))).to.deep.eq(['logo.png']);
  });
});
