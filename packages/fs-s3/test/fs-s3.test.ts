import 'mocha';

import sinon from 'sinon';

import { DI } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { fs, FsBootstrapper, fsService } from '@spinajs/fs';
import './../src/index.js';
import '@spinajs/templates-pug';
import { dir, TestConfiguration } from './common.js';
import { fsS3 } from './../src/index.js';
import { newProvider } from './backends.js';
import { existsSync, statSync } from 'fs';
import { extname } from 'path';
import { expect } from 'chai';
import { PutObjectCommand, S3Client, S3ServiceException } from '@aws-sdk/client-s3';
import { ResourceDuplicated } from '@spinajs/exceptions';

async function f() {
  return await DI.resolve<fs>('__file_provider__', ['aws']);
}

async function fl() {
  return await DI.resolve<fs>('__file_provider__', ['test']);
}

async function ft() {
  return await DI.resolve<fs>('__file_provider__', ['fs-temp-s3']);
}

describe('fs s3 basic tests', function () {
  this.timeout(65000);

  before(async () => {
    const bootstrapper = DI.resolve(FsBootstrapper);
    bootstrapper.bootstrap();

    DI.register(TestConfiguration).as(Configuration);
    await DI.resolve(Configuration);
    await DI.resolve(fsService);
  
  });

  after(async () => {
    // Cleanup all providers to allow process to exit
    try {
      const f3 = await f();
      await f3.dispose();
      
      const fLocal = await fl();
      await fLocal.dispose();
      
      const fTemp = await ft();
      await fTemp.dispose();
    } catch (err) {
      console.error('Error during cleanup:', err);
    }
  });

  afterEach(() => {
    sinon.restore();
  });

  it('Should register in di container', () => {
    const registered = DI.checkType(fs, fsS3);
    expect(registered).to.be.true;
  });

  it('should check if file not exists', async () => {
    const f3 = await f();
    const exists = await f3.exists('nonExists.txt');
    expect(exists).to.be.false;
  });

  it('should upload file', async () => {
    const f3 = await f();
    await f3.write('test.txt', 'hello world');
    const exists = await f3.exists('test.txt');
    expect(exists).to.be.true;
  });

  it('should read file', async () => {
    const f3 = await f();
    const content = await f3.read('test.txt');

    expect(content).to.eq('hello world');
  }); 

  it('Should readable stream work', async () => {
    const f3 = await f();
    const t = await ft();

    const path = t.tmpname();
    const wstream = await t.writeStream(path);
    const rstream = await f3.readStream('test.txt');

    await new Promise<void>((resolve) => {
      rstream.pipe(wstream).on('close', () => {
        t.read(path).then((result) => {
          expect(result).to.equal('hello world');
          resolve();
        });
      });
    });
  });

  it('Should append to file', async () => {
    const f3 = await f();

    await f3.append('test.txt', ' hello world 2');

    const content = await f3.read('test.txt');

    expect(content).to.eq('hello world hello world 2');
  });

  it('should delete file', async () => {
    const f3 = await f();
    await f3.rm('test.txt');

    const exists = await f3.exists('test.txt');
    expect(exists).to.be.false;
  });

  it('should upload big file', async () => {
    const f3 = await f();
    const fLocal = await fl();

    await f3.rm('Big_Buck_Bunny_1080_10s_30MB.mp4');

    let ex = await f3.exists('Big_Buck_Bunny_1080_10s_30MB.mp4');
    expect(ex).to.be.false;

    await f3.upload(fLocal.resolvePath('Big_Buck_Bunny_1080_10s_30MB.mp4'));

    ex = await f3.exists('Big_Buck_Bunny_1080_10s_30MB.mp4');
    expect(ex).to.be.true;

    const lStat = await fLocal.stat('Big_Buck_Bunny_1080_10s_30MB.mp4');
    const stat = await f3.stat('Big_Buck_Bunny_1080_10s_30MB.mp4');

    expect(stat.Size).to.eq(lStat.Size);
  });

  it('should download file', async () => {
    const f3 = await f();
    const file = await f3.download('Big_Buck_Bunny_1080_10s_30MB.mp4');

    expect(file).to.be.not.null;
    expect(file).to.be.not.undefined;
    expect(existsSync(file)).to.be.true;

    const stat = await f3.stat('Big_Buck_Bunny_1080_10s_30MB.mp4');
    const lStat = statSync(file);

    expect(stat.Size).to.eq(lStat.size);
  });

  it('should retrieve file medata', async () => {
    const f3 = (await f()) as fsS3;

    const m = await f3.getMetadata('Big_Buck_Bunny_1080_10s_30MB.mp4');

    expect(m!.height).to.eq('1080');
  });

  it('should copy file within S3', async () => {
    const f3 = await f();
    
    await f3.copy('Big_Buck_Bunny_1080_10s_30MB.mp4', 'Big_Buck_Bunny_copy.mp4');
    
    const exists = await f3.exists('Big_Buck_Bunny_copy.mp4');
    expect(exists).to.be.true;
    
    const originalStat = await f3.stat('Big_Buck_Bunny_1080_10s_30MB.mp4');
    const copyStat = await f3.stat('Big_Buck_Bunny_copy.mp4');
    expect(copyStat.Size).to.eq(originalStat.Size);
  });

  it('should move/rename file', async () => {
    const f3 = await f();
    
    await f3.rename('Big_Buck_Bunny_copy.mp4', 'Big_Buck_Bunny_renamed.mp4');
    
    const oldExists = await f3.exists('Big_Buck_Bunny_copy.mp4');
    expect(oldExists).to.be.false;
    
    const newExists = await f3.exists('Big_Buck_Bunny_renamed.mp4');
    expect(newExists).to.be.true;
  });

  it('should list files', async () => {
    const f3 = await f();
    
    const files = await f3.list('');
    
    expect(files).to.be.an('array');
    expect(files.length).to.be.greaterThan(0);
    expect(files).to.include('Big_Buck_Bunny_1080_10s_30MB.mp4');
  });

  it('should get file hash from metadata', async () => {
    const f3 = await f();
    
    const hash = await f3.hash('Big_Buck_Bunny_1080_10s_30MB.mp4');
    
    expect(hash).to.be.a('string');
    expect(hash.length).to.be.greaterThan(0);
  });

  it('should handle dirExists (always true for S3)', async () => {
    const f3 = await f();
    
    const exists = await f3.dirExists('any/path');
    expect(exists).to.be.true;
  });

  it('should handle isDir (always false for S3)', async () => {
    const f3 = await f();
    
    const isDir = await f3.isDir('Big_Buck_Bunny_1080_10s_30MB.mp4');
    expect(isDir).to.be.false;
  });

  it('should throw error for non-existent file exists check with errors', async () => {
    const f3 = await f();
    
    const exists = await f3.exists('definitely-does-not-exist-12345.txt');
    expect(exists).to.be.false;
  });

  it('should return empty array when listing empty prefix', async () => {
    const f3 = await f();

    const files = await f3.list('non-existent-prefix/');
    expect(files).to.be.an('array');
    expect(files.length).to.eq(0);
  });

  it('download should preserve file extension', async () => {
    const s3 = await f();
    const local = await fl();

    await s3.upload(local.resolvePath('sample.mjml'), 'extension-test/sample.mjml');
    const downloaded = await s3.download('extension-test/sample.mjml');

    expect(extname(downloaded)).to.eq('.mjml');
    expect(existsSync(downloaded)).to.be.true;
  });

  it('stat should expose ETag as Version', async () => {
    const s3 = await f();
    const local = await fl();

    await s3.upload(local.resolvePath('sample.mjml'), 'version-test/sample.mjml');
    const stat = await s3.stat('version-test/sample.mjml');

    expect(stat.Version).to.be.a('string');
    expect(stat.Version).to.have.length.greaterThan(0);
  });

  it('stat Version should change when content changes', async () => {
    const s3 = await f();

    await s3.write('version-change/f.txt', 'first content');
    const first = await s3.stat('version-change/f.txt');

    await s3.write('version-change/f.txt', 'second different content');
    const second = await s3.stat('version-change/f.txt');

    expect(first.Version).to.not.eq(second.Version);
  });

  it("treats '/x' and 'x' as one key", async () => {
    const s3 = await f();

    await s3.write('/norm/a.txt', 'normalised');

    expect(await s3.exists('norm/a.txt')).to.be.true;
    expect(await s3.read('norm//a.txt', 'utf-8')).to.eq('normalised');
    expect(await s3.list('/norm')).to.deep.equal(['norm/a.txt']);

    await s3.rm('norm/a.txt');
    expect(await s3.exists('/norm/a.txt')).to.be.false;
  });

  it('zips objects onto the s3 temp fs when no destination fs is given', async () => {
    const s3 = await f();

    await s3.write('zip-src/a.txt', 'zipped');
    const result = await s3.zip(['zip-src/a.txt']);

    expect(result.fs.Name).to.eq('fs-temp-s3');
    await result.unlink();
  });
});

describe('fs s3 exclusive upload', function () {
  afterEach(() => {
    sinon.restore();
  });

  it('sends IfNoneMatch and maps the precondition failure to ResourceDuplicated', async () => {
    const client = new S3Client({ region: 'us-west-1', credentials: { accessKeyId: 'test', secretAccessKey: 'test' } });
    const sent: PutObjectCommand[] = [];
    sinon.stub(client, 'send').callsFake(async (command: unknown) => {
      sent.push(command as PutObjectCommand);
      throw new S3ServiceException({ name: 'PreconditionFailed', $fault: 'client', $metadata: { httpStatusCode: 412 } });
    });
    sinon.stub(fs.prototype as unknown as { doHash(path: string, algo?: string): Promise<string> }, 'doHash').resolves('h');

    const s3 = newProvider({ name: 's3-exclusive', bucket: 'b' });
    Object.defineProperty(s3, 'S3', { value: client });
    Object.defineProperty(s3, 'Logger', { value: { warn: () => undefined } });

    await expect(s3.upload(dir('files/sample.mjml'), '/taken.mjml', { exclusive: true })).to.be.rejectedWith(ResourceDuplicated);
    expect(sent[0].input).to.include({ Key: 'taken.mjml', IfNoneMatch: '*' });
  });
});
