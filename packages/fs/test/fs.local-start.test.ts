import 'mocha';
import { expect } from 'chai';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { DI } from '@spinajs/di';
import type { TestApp } from '@spinajs/testing';

import { fsApp } from './common.js';
import { fsNative } from '../src/index.js';

describe('fsNative at start', function () {
  this.timeout(15000);

  const workspace = process.env.WORKSPACE_ROOT_PATH;
  let app: TestApp;
  let sandbox: string;

  before(async () => {
    app = await fsApp();
  });

  beforeEach(() => {
    sandbox = mkdtempSync(join(tmpdir(), 'spinajs-fs-start-'));
    process.env.WORKSPACE_ROOT_PATH = join(sandbox, 'workspace');
  });

  afterEach(() => {
    if (workspace === undefined) delete process.env.WORKSPACE_ROOT_PATH;
    else process.env.WORKSPACE_ROOT_PATH = workspace;
    rmSync(sandbox, { recursive: true, force: true });
  });

  after(async () => {
    await app.dispose();
  });

  it('creates a missing basePath', async () => {
    await DI.resolve(fsNative, [{ name: 'start-base', service: 'fsNative', basePath: join(sandbox, 'a', 'b') }]);

    expect(existsSync(join(sandbox, 'a', 'b'))).to.equal(true);
  });

  it('refuses an empty basePath instead of opening the working directory', async () => {
    await expect(DI.resolve(fsNative, [{ name: 'start-empty-base', service: 'fsNative', basePath: '' }])).to.be.rejectedWith('ENOENT');
  });

  it('creates nothing without a basePath: its root is the working directory', async () => {
    await DI.resolve(fsNative, [{ name: 'start-no-base', service: 'fsNative' }]);

    expect(existsSync(join(sandbox, 'workspace'))).to.equal(false);
  });
});
