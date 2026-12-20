import 'mocha';
import { expect } from 'chai';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { IOFail } from '@spinajs/exceptions';

import './common.js';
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

  const provider = (name: string, bucket = 'files') => fakeProvider(s3, sandbox, name, bucket);
  const writeNewer = () => (s3.afterRead = () => s3.put('files', 'a.txt', Buffer.from('newer version')));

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

  it('still moves an unchanged source', async () => {
    await provider('files').move('a.txt', 'a.txt', provider('archive', 'archive'));

    expect(s3.keys('files')).to.deep.equal([]);
    expect(s3.content('archive', 'a.txt')).to.equal('first version');
  });
});
