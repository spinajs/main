import 'mocha';
import { expect } from 'chai';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { IOFail } from '@spinajs/exceptions';

import './common.js';
import { IS3Config } from './../src/index.js';
import { FakeS3, fakeProvider } from './fake-s3.js';

describe('fs s3 move of a source written during the transfer (no server)', function () {
  this.timeout(5000);

  let sandbox: string;
  let s3: FakeS3;

  beforeEach(() => {
    sandbox = mkdtempSync(join(tmpdir(), 'spinajs-fs-s3-changed-'));
    s3 = new FakeS3();
    s3.put('files', 'a.txt', Buffer.from('first version'));
  });
  afterEach(() => rmSync(sandbox, { recursive: true, force: true }));

  const provider = (name: string, bucket = 'files', options: Partial<IS3Config> = {}) => fakeProvider(s3, sandbox, name, bucket, options);
  const writeNewer = () => (s3.afterRead = () => s3.put('files', 'a.txt', Buffer.from('newer version')));
  const failure = (call: Promise<void>) => call.then(
    () => expect.fail('the call resolved'),
    (err: unknown) => err,
  );

  it('with conditionalDelete: true deletes on the ETag read before the copy', async () => {
    const etag = s3.buckets.get('files')?.get('a.txt')?.etag;
    writeNewer();

    await expect(provider('files', 'files', { conditionalDelete: true }).move('a.txt', 'b.txt')).to.be.rejectedWith(IOFail, 'changed');

    expect(s3.deleteConditions).to.deep.equal([etag]);
    expect(s3.content('files', 'a.txt')).to.equal('newer version');
  });

  it('with conditionalDelete: false deletes the source unconditionally and reads no ETag, as before', async () => {
    writeNewer();

    await provider('files', 'files', { conditionalDelete: false }).move('a.txt', 'b.txt');

    expect(s3.deleteConditions).to.deep.equal([undefined]);
    expect(s3.sent).to.not.include('HeadObjectCommand');
    expect(s3.keys('files')).to.deep.equal(['b.txt']);
  });

  for (const conditionalDelete of [true, false]) {
    it(`rejects a move and a rename of a missing key with the NoSuchKey error of the copy (conditionalDelete: ${conditionalDelete})`, async () => {
      const files = provider('files', 'files', { conditionalDelete });
      const errors = [
        await failure(files.move('missing.txt', 'b.txt')),
        await failure(files.rename('missing.txt', 'b.txt')),
        await failure(files.move('missing.txt', 'b.txt', provider('archive', 'archive'))),
      ];

      for (const err of errors) {
        expect(err).to.not.be.instanceOf(IOFail);
        expect(err).to.include({ name: 'NoSuchKey', message: 'NoSuchKey' });
      }
      expect(s3.deleteConditions).to.deep.equal([]);
    });
  }

  it('keeps both objects when the source changes while it is moved to another bucket', async () => {
    writeNewer();

    await expect(provider('files').move('a.txt', 'a.txt', provider('archive', 'archive'))).to.be.rejectedWith(IOFail, 'changed');

    expect(s3.content('files', 'a.txt')).to.equal('newer version');
    expect(s3.content('archive', 'a.txt')).to.equal('first version');
  });

  it('keeps both objects when the source changes while it is moved within the bucket', async () => {
    writeNewer();

    await expect(provider('files').move('a.txt', 'b.txt')).to.be.rejectedWith(IOFail, 'changed');

    expect(s3.content('files', 'a.txt')).to.equal('newer version');
    expect(s3.content('files', 'b.txt')).to.equal('first version');
  });

  it('keeps both objects when the source changes during a rename', async () => {
    writeNewer();

    await expect(provider('files').rename('a.txt', 'b.txt')).to.be.rejectedWith(IOFail, 'changed');

    expect(s3.content('files', 'a.txt')).to.equal('newer version');
  });

  it('still moves when the source is removed by someone else after the copy', async () => {
    s3.afterRead = () => s3.buckets.get('files')?.delete('a.txt');

    await provider('files').move('a.txt', 'b.txt');

    expect(s3.keys('files')).to.deep.equal(['b.txt']);
  });

  it('wraps the error of a store that refuses the conditional delete in IOFail, keeping the source', async () => {
    s3.refusesConditionalDelete = true;

    await expect(provider('files').move('a.txt', 'b.txt')).to.be.rejectedWith(IOFail, 'conditionalDelete: false');

    expect(s3.content('files', 'a.txt')).to.equal('first version');
    expect(s3.content('files', 'b.txt')).to.equal('first version');
  });

  it('still moves an unchanged source', async () => {
    await provider('files').move('a.txt', 'a.txt', provider('archive', 'archive'));

    expect(s3.keys('files')).to.deep.equal([]);
    expect(s3.content('archive', 'a.txt')).to.equal('first version');
  });
});
