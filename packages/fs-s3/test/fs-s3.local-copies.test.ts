import 'mocha';
import { expect } from 'chai';
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import sinon from 'sinon';
import { fs, fsNative } from '@spinajs/fs';

import './common.js';
import { fsS3 } from './../src/index.js';
import { quiet } from './backends.js';
import { FakeS3, fakeProvider } from './fake-s3.js';

describe('fs s3 work on local copies (no server)', function () {
  this.timeout(5000);

  let sandbox: string;
  let s3: FakeS3;
  let files: fsS3;
  let temp: fs;
  let out: fs;

  beforeEach(() => {
    sandbox = mkdtempSync(join(tmpdir(), 'spinajs-fs-s3-copies-'));
    mkdirSync(join(sandbox, 'temp'));
    mkdirSync(join(sandbox, 'out'));
    s3 = new FakeS3();
    s3.put('files', 'a.txt', Buffer.from('first'));
    s3.put('files', 'dir/b.txt', Buffer.from('second'));
    files = fakeProvider(s3, join(sandbox, 'temp'), 'files');
    temp = (files as unknown as { TempFs: fs }).TempFs;
    out = new fsNative({ name: 'out', basePath: join(sandbox, 'out') });
    Object.defineProperty(out, 'Logger', { value: quiet });
  });

  afterEach(() => rmSync(sandbox, { recursive: true, force: true }));

  const leftInTemp = () => readdirSync(join(sandbox, 'temp'));

  it('appends to an object', async () => {
    await files.append('a.txt', ' and more');

    expect(s3.content('files', 'a.txt')).to.equal('first and more');
    expect(leftInTemp()).to.deep.equal([]);
  });

  it('zips objects under their keys or the given names, and unzips them', async () => {
    await files.zip(['a.txt', ['dir/b.txt', 'renamed.txt']], out, 'all.zip');
    expect(leftInTemp()).to.deep.equal([]);

    await files.upload(out.resolvePath('all.zip'), 'all.zip');
    await files.unzip('all.zip', 'extracted', out);

    expect(await out.read('extracted/a.txt', 'utf-8')).to.equal('first');
    expect(await out.read('extracted/renamed.txt', 'utf-8')).to.equal('second');
    expect(leftInTemp()).to.deep.equal([]);
  });

  it('copies to another provider also when the temp file cannot be deleted', async () => {
    sinon.stub(temp, 'rm').rejects(new Error('locked'));

    await files.copy('a.txt', 'copied.txt', out);

    expect(await out.read('copied.txt', 'utf-8')).to.equal('first');
  });
});
