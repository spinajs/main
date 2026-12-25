/* eslint-disable security/detect-non-literal-fs-filename */
import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { InvalidArgument, IOFail } from '@spinajs/exceptions';

import { fsNative } from '../src/index.js';
import type { IFsLocalOptions } from '../src/index.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

describe('fsNative basePath', () => {
  let sandbox: string;
  let base: string;
  let provider: fsNative<IFsLocalOptions>;

  beforeEach(async () => {
    sandbox = await mkdtemp(join(tmpdir(), 'fs-base-path-'));
    base = join(sandbox, 'data');
    await mkdir(join(base, '..data'), { recursive: true });
    await mkdir(join(sandbox, 'data-old'));
    await writeFile(join(base, '..data', 'token.txt'), 'inside');
    await writeFile(join(sandbox, 'secret.txt'), 'outside');
    await writeFile(join(sandbox, 'data-old', 'secret.txt'), 'outside');
    provider = new fsNative({ name: 'mounted', service: 'fsNative', basePath: base });
  });

  afterEach(async () => {
    await rm(sandbox, { recursive: true, force: true });
  });

  it('takes a folder whose name starts with two dots as inside', async () => {
    const token = join(base, '..data', 'token.txt');

    expect(provider.resolvePath('..data/token.txt')).to.equal(token);
    expect(provider.resolvePath(token)).to.equal(token);
    expect(provider.resolvePath(join(base, '..data'))).to.equal(join(base, '..data'));
    expect(await provider.read('..data/token.txt', 'utf-8')).to.equal('inside');
    expect(await provider.list('..data')).to.deep.equal(['token.txt']);
  });

  const escapes = ['..', '../', '../secret.txt', '../data-old/secret.txt', '../..data/token.txt', '..data/../../secret.txt', 'sub/../../secret.txt', '/../secret.txt'];

  for (const path of escapes) {
    it(`refuses ${path}`, async () => {
      expect(() => provider.resolvePath(path)).to.throw(IOFail);
      await expect(provider.read(path)).to.be.rejectedWith(InvalidArgument);
      await expect(provider.write(path, 'changed')).to.be.rejectedWith(InvalidArgument);
      expect((await readdir(sandbox)).sort()).to.deep.equal(['data', 'data-old', 'secret.txt']);
    });
  }

  // Win32 drops trailing dots and spaces in some calls, which would turn these names into '..'
  for (const path of ['..\\secret.txt', '.. /secret.txt', '.../secret.txt', '..data\\..\\..\\secret.txt']) {
    it(`refuses ${JSON.stringify(path)} in a file action`, async () => {
      await expect(provider.read(path)).to.be.rejectedWith(InvalidArgument);
    });
  }

  it('never resolves an absolute path outside to that path', () => {
    for (const path of [sandbox, join(sandbox, 'secret.txt'), join(sandbox, 'data-old', 'secret.txt')]) {
      if (process.platform === 'win32') {
        expect(() => provider.resolvePath(path)).to.throw(IOFail);
      } else {
        // a rooted path starts at the root of the file system
        expect(provider.resolvePath(path)).to.equal(join(base, path));
      }
    }
  });
});
