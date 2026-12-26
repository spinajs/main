import 'mocha';
import { expect } from 'chai';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { DI } from '@spinajs/di';
import { IOFail } from '@spinajs/exceptions';
import type { TestApp } from '@spinajs/testing';

import { fsApp, tempOptions } from './common.js';
import { fsNative, MaxAgeTempCleanupStrategy } from '../src/index.js';
import type { IFsLocalOptions } from '../src/index.js';

describe('fsNative without a basePath', function () {
  this.timeout(15000);

  const cwd = process.cwd();
  let app: TestApp;
  let sandbox: string;
  let files: fsNative<IFsLocalOptions>;

  before(async () => {
    app = await fsApp();
  });

  beforeEach(async () => {
    sandbox = await mkdtemp(join(tmpdir(), 'spinajs-fs-cwd-'));
    await mkdir(join(sandbox, 'dir'));
    await writeFile(join(sandbox, 'a.txt'), 'a');
    process.chdir(sandbox);
    files = new fsNative({ name: 'no-base', service: 'fsNative' });
  });

  afterEach(async () => {
    process.chdir(cwd);
    await rm(sandbox, { recursive: true, force: true });
  });

  after(async () => {
    await app.dispose();
  });

  it('reads its root, the working directory', async () => {
    expect(await files.list('/')).to.have.members(['a.txt', 'dir']);
    expect(await files.list('.')).to.have.members(['a.txt', 'dir']);
    expect(await files.exists('/')).to.be.true;
    expect(await files.dirExists('/')).to.be.true;
    expect(await files.hasEntries('/')).to.be.true;
    expect((await files.stat('/')).IsDirectory).to.be.true;
  });

  it('does not empty the working directory on rm of the root', async () => {
    await files.rm('/');

    expect(await readdir(sandbox)).to.have.members(['a.txt', 'dir']);
  });

  it('is not swept as a temp backend', async () => {
    const strategy = await DI.resolve(MaxAgeTempCleanupStrategy);
    const options = tempOptions({ name: 'fs-temp-cwd', provider: 'no-base', maxFileAge: 0 });

    await expect(strategy.cleanup(files, options)).to.be.rejectedWith(IOFail, 'working directory');
    expect(await readdir(sandbox)).to.have.members(['a.txt', 'dir']);
  });
});
