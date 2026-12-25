import 'mocha';
import { expect } from 'chai';
import sinon from 'sinon';

import { DI } from '@spinajs/di';
import { fs, fsService } from '../src/index.js';
import { fsNative } from '../src/local-provider.js';
import {
  exists,
  readFile,
  fileHash,
  isOfType,
  isOfMimetype,
  getFs,
  zip,
  unzip,
  write,
  read,
  append,
  copy,
  move,
  rename,
  rm,
  mkdir,
  list,
  stat,
  dirExists,
  isDir,
  download,
  upload,
  hash,
} from '../src/helpers.js';
import { dir, fsApp } from './common.js';
import { IOFail } from '@spinajs/exceptions';
import type { TestApp } from '@spinajs/testing';

describe('fs helpers', function () {
  this.timeout(15000);

  let app: TestApp;

  before(async () => {
    app = await fsApp({ resolve: [fsService] });
  });

  after(async () => {
    await app.dispose();
  });

  afterEach(() => {
    sinon.restore();
  });

  it('getFs resolves a registered provider', () => {
    const f = getFs('fs-temp');
    expect(f).to.not.be.undefined;
    expect(f.Name).to.eq('fs-temp');
  });

  it('getFs returns undefined for a falsy name', () => {
    expect(getFs(undefined as any)).to.be.undefined;
  });

  it('getFs passes an fs instance through unchanged', () => {
    // a value that is an instanceof fs must be returned as-is, not re-resolved by name
    const instance = new fsNative({ name: 'passthrough', basePath: dir('files') });
    expect(getFs(instance)).to.eq(instance);
  });

  it('exists reflects presence of a file', async () => {
    expect(await exists(dir('sample-files/test.txt'))).to.be.true;
    expect(await exists(dir('sample-files/does-not-exist.txt'))).to.be.false;
  });

  it('readFile reads file content', async () => {
    const buf = await readFile(dir('sample-files/test.txt'));
    expect(buf.toString('utf-8')).to.eq('hello world');
  });

  it('fileHash returns the sha256 of a file', async () => {
    const hash = await fileHash(dir('sample-files/test.txt'));
    expect(hash).to.eq('b94d27b9934d3e08a52e52d7da7dabfac484efe37a5380ee9088f7ace2efcde9');
  });

  it('isOfType accepts a matching extension and rejects a mismatch', async () => {
    await isOfType(dir('sample-files/SamplePNGImage_100kbmb.png'), 'png');
    await expect(isOfType(dir('sample-files/SamplePNGImage_100kbmb.png'), 'jpg')).to.be.rejectedWith(IOFail);
  });

  it('isOfMimetype accepts a matching mime and rejects a mismatch', async () => {
    await isOfMimetype(dir('sample-files/SamplePNGImage_100kbmb.png'), 'image/png');
    await expect(isOfMimetype(dir('sample-files/SamplePNGImage_100kbmb.png'), 'image/jpeg')).to.be.rejectedWith(IOFail);
  });

  it('isOfType rejects with IOFail when file type cannot be determined', async () => {
    // plain text has no magic bytes - fileTypeFromFile returns undefined
    await expect(isOfType(dir('sample-files/test.txt'), 'txt')).to.be.rejectedWith(IOFail);
  });

  it('isOfMimetype rejects with IOFail when file type cannot be determined', async () => {
    await expect(isOfMimetype(dir('sample-files/test.txt'), 'text/plain')).to.be.rejectedWith(IOFail);
  });

  it('zip writes the archive into a different destination fs', async () => {
    const tmp = await DI.resolve<fs>('__file_provider__', ['fs-temp']);
    await tmp.write('fp-dst-src.txt', 'zip me elsewhere', 'utf-8');

    const result = await zip(['fp-dst-src.txt'], 'fp-dst-out.zip', 'fs-temp', 'test');

    expect(result.fs.Name).to.eq('test');
    expect(await result.fs.exists(result.asFilePath())).to.be.true;
  });

  it('unzip extracts an archive', async () => {
    const tmp = await DI.resolve<fs>('__file_provider__', ['fs-temp']);
    await tmp.write('fp-unzip-src.txt', 'unzip me', 'utf-8');

    const zipped = await zip(['fp-unzip-src.txt'], 'fp-unzip.zip');
    await unzip(zipped.asFilePath(), 'fp-unzipped');

    expect(await tmp.exists('fp-unzipped/fp-unzip-src.txt')).to.be.true;
    expect((await tmp.read('fp-unzipped/fp-unzip-src.txt', 'utf-8')).toString()).to.eq('unzip me');
  });

  it('zip falls back to the temp fs when no source fs is provided', async () => {
    const tmp = await DI.resolve<fs>('__file_provider__', ['fs-temp']);
    await tmp.write('fp-src.txt', 'zip me', 'utf-8');

    const result = await zip(['fp-src.txt'], 'fp-out.zip');

    expect(result.fs.Name).to.eq('fs-temp');
    expect(await result.fs.exists(result.asFilePath())).to.be.true;
  });

  describe('provider-aware actions', () => {
    before(async () => {
      // local provider write() does not create parent dirs - ensure the working dir exists
      await mkdir('fp', 'test');
    });

    it('write then read round trips through a named provider', async () => {
      await write('fp/write.txt', 'hello fp', 'utf-8', 'test');
      const content = await read('fp/write.txt', 'utf-8', 'test');
      expect(content).to.eq('hello fp');
    });

    it('read without encoding returns a Buffer', async () => {
      await write('fp/buffer.txt', 'raw', 'utf-8', 'test');
      const content = await read('fp/buffer.txt', undefined, 'test');
      expect(Buffer.isBuffer(content)).to.be.true;
    });

    it('append appends to a file', async () => {
      await write('fp/append.txt', 'a', 'utf-8', 'test');
      await append('fp/append.txt', 'b', 'utf-8', 'test');
      expect(await read('fp/append.txt', 'utf-8', 'test')).to.eq('ab');
    });

    it('exists with a provider reflects presence', async () => {
      await write('fp/exists.txt', 'x', 'utf-8', 'test');
      expect(await exists('fp/exists.txt', 'test')).to.be.true;
      expect(await exists('fp/missing.txt', 'test')).to.be.false;
    });

    it('mkdir, dirExists and isDir work together', async () => {
      await mkdir('fp/subdir', 'test');
      expect(await dirExists('fp/subdir', 'test')).to.be.true;
      expect(await isDir('fp/subdir', 'test')).to.be.true;

      await write('fp/file.txt', 'x', 'utf-8', 'test');
      expect(await isDir('fp/file.txt', 'test')).to.be.false;
    });

    it('list returns directory entries', async () => {
      await mkdir('fp/listdir', 'test');
      await write('fp/listdir/a.txt', 'a', 'utf-8', 'test');
      await write('fp/listdir/b.txt', 'b', 'utf-8', 'test');

      const entries = await list('fp/listdir', 'test');
      expect(entries).to.include.members(['a.txt', 'b.txt']);
    });

    it('stat returns file statistics', async () => {
      await write('fp/stat.txt', 'stat me', 'utf-8', 'test');
      const info = await stat('fp/stat.txt', 'test');
      expect(info.IsFile).to.be.true;
      expect(info.Size).to.be.greaterThan(0);
    });

    it('copy copies within a provider', async () => {
      await write('fp/copy-src.txt', 'copy', 'utf-8', 'test');
      await copy('fp/copy-src.txt', 'fp/copy-dst.txt', 'test');
      expect(await exists('fp/copy-dst.txt', 'test')).to.be.true;
    });

    it('copy copies across providers', async () => {
      await write('fp/cross.txt', 'cross', 'utf-8', 'test');
      await copy('fp/cross.txt', 'fp-cross.txt', 'test', 'test-2');
      expect(await exists('fp-cross.txt', 'test-2')).to.be.true;
    });

    it('move moves a file', async () => {
      await write('fp/move-src.txt', 'move', 'utf-8', 'test');
      await move('fp/move-src.txt', 'fp/move-dst.txt', 'test');
      expect(await exists('fp/move-src.txt', 'test')).to.be.false;
      expect(await exists('fp/move-dst.txt', 'test')).to.be.true;
    });

    it('rename renames a file', async () => {
      await write('fp/rename-src.txt', 'rename', 'utf-8', 'test');
      await rename('fp/rename-src.txt', 'fp/rename-dst.txt', 'test');
      expect(await exists('fp/rename-src.txt', 'test')).to.be.false;
      expect(await exists('fp/rename-dst.txt', 'test')).to.be.true;
    });

    it('rm removes a file', async () => {
      await write('fp/rm.txt', 'rm', 'utf-8', 'test');
      await rm('fp/rm.txt', 'test');
      expect(await exists('fp/rm.txt', 'test')).to.be.false;
    });

    it('download returns the local path', async () => {
      await write('fp/download.txt', 'dl', 'utf-8', 'test');
      const local = await download('fp/download.txt', 'test');
      const provider = getFs('test');
      expect(local).to.eq(provider.resolvePath('fp/download.txt'));
    });

    it('upload uploads a local file into a provider', async () => {
      await upload(dir('sample-files/test.txt'), 'fp/uploaded.txt', 'test');
      expect(await read('fp/uploaded.txt', 'utf-8', 'test')).to.eq('hello world');
    });

    it('hash hashes a file through a provider', async () => {
      await write('fp/hash.txt', 'hello world', 'utf-8', 'test');
      const digest = await hash('fp/hash.txt', undefined, 'test');
      expect(digest).to.eq('b94d27b9934d3e08a52e52d7da7dabfac484efe37a5380ee9088f7ace2efcde9');
    });

    it('provider actions fall back to the configured default provider', async () => {
      // TestConfiguration sets fs.defaultProvider = 'test'. No fs arg -> default provider.
      await write('fp/default.txt', 'default', 'utf-8');
      expect(await read('fp/default.txt', 'utf-8')).to.eq('default');

      // exists without a provider is a LOCAL check by design; use stat for the provider path
      const info = await stat('fp/default.txt');
      expect(info.IsFile).to.be.true;
    });
  });
});
