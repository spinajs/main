import 'mocha';
import { expect } from 'chai';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { IOFail } from '@spinajs/exceptions';
import { fs, fsWrapper } from '@spinajs/fs';

import './common.js';
import { FakeS3, fakeProvider } from './fake-s3.js';

/** Keeps the paths it is given, as fsReadOnly and fsTemp do. */
class PassThroughFs extends fsWrapper {
  constructor(backend: fs) {
    super({ name: 'wrapped', provider: 'backend', service: 'PassThroughFs' });
    this.Provider = backend;
  }
}

describe('fs s3 copy and move onto the same object (no server)', function () {
  this.timeout(5000);

  let sandbox: string;
  let s3: FakeS3;

  beforeEach(() => {
    sandbox = mkdtempSync(join(tmpdir(), 'spinajs-fs-s3-same-'));
    s3 = new FakeS3();
    s3.put('files', 'a.txt', Buffer.from('only copy'));
  });
  afterEach(() => rmSync(sandbox, { recursive: true, force: true }));

  const provider = (name: string, bucket = 'files') => fakeProvider(s3, sandbox, name, bucket);
  const content = (bucket: string, key: string) => s3.content(bucket, key);

  it('refuses move(a, a, itself) and keeps the object', async () => {
    const files = provider('files');

    await expect(files.move('a.txt', 'a.txt', files)).to.be.rejectedWith(IOFail, 'same object');
    expect(content('files', 'a.txt')).to.equal('only copy');
  });

  it('refuses a move onto the same key through a second provider on the bucket', async () => {
    await expect(provider('files').move('a.txt', 'a.txt', provider('archive'))).to.be.rejectedWith(IOFail, 'same object');
    expect(content('files', 'a.txt')).to.equal('only copy');
    expect(s3.sent).to.not.include('GetObjectCommand');
  });

  it('refuses a move onto the same object through a wrapper', async () => {
    await expect(provider('files').move('a.txt', 'a.txt', new PassThroughFs(provider('archive')))).to.be.rejectedWith(IOFail, 'same object');
    expect(content('files', 'a.txt')).to.equal('only copy');
  });

  it('refuses a copy onto the same object through a second provider', async () => {
    await expect(provider('files').copy('a.txt', 'a.txt', provider('archive'))).to.be.rejectedWith(IOFail, 'same object');
    expect(s3.sent).to.not.include('PutObjectCommand');
  });

  it('refuses move(a, a) on one provider when the store accepts a copy onto itself', async () => {
    s3.acceptsSelfCopy = true;

    await expect(provider('files').move('a.txt', 'a.txt')).to.be.rejectedWith(IOFail, 'onto itself');
    await expect(provider('files').rename('a.txt', 'a.txt')).to.be.rejectedWith(IOFail, 'onto itself');
    expect(content('files', 'a.txt')).to.equal('only copy');
  });

  it('still moves to another key when the destination fs is the provider itself', async () => {
    const files = provider('files');

    await files.move('a.txt', 'b.txt', files);

    expect(s3.keys('files')).to.deep.equal(['b.txt']);
  });

  it('still moves to the same key of another bucket', async () => {
    await provider('files').move('a.txt', 'a.txt', provider('archive', 'archive'));

    expect(s3.keys('files')).to.deep.equal([]);
    expect(content('archive', 'a.txt')).to.equal('only copy');
  });

  it('still moves through a wrapper onto another object', async () => {
    s3.put('files', 'b.txt', Buffer.from('older'));

    await provider('files').move('a.txt', 'b.txt', new PassThroughFs(provider('archive')));

    expect(s3.keys('files')).to.deep.equal(['b.txt']);
    expect(content('files', 'b.txt')).to.equal('only copy');
  });

  it('rejects a move of a missing key through a wrapper with the NoSuchKey error of the download', async () => {
    s3.put('files', 'b.txt', Buffer.from('older'));

    const err = await provider('files')
      .move('missing.txt', 'b.txt', new PassThroughFs(provider('archive')))
      .then(() => expect.fail('the move resolved'), (e: unknown) => e);

    expect(err).to.not.be.instanceOf(IOFail);
    expect(err).to.include({ name: 'NoSuchKey', message: 'NoSuchKey' });
    expect(content('files', 'b.txt')).to.equal('older');
  });
});
