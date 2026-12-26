import 'mocha';
import { expect } from 'chai';
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import sinon from 'sinon';
import { fs, fsNative } from '@spinajs/fs';

import './common.js';
import { fsFTP } from '../src/index.js';
import { FtpServer } from './support/ftp-server.js';
import { connect } from './support/provider.js';

describe('fsFTP – work on local copies', () => {
  let sandbox: string;
  let server: FtpServer;
  let ftp: fsFTP;
  let temp: fs;
  let out: fs;

  beforeEach(async () => {
    sandbox = mkdtempSync(join(tmpdir(), 'spinajs-fs-ftp-copies-'));
    mkdirSync(join(sandbox, 'temp'));
    mkdirSync(join(sandbox, 'out'));
    server = await new FtpServer().start();
    server.files.set('/a.txt', Buffer.from('first'));
    server.files.set('/b.txt', Buffer.from('second'));
    ftp = await connect(server, join(sandbox, 'temp'));
    temp = (ftp as unknown as { TempFs: fs }).TempFs;
    out = new fsNative({ name: 'out', basePath: join(sandbox, 'out') });
    Object.defineProperty(out, 'Logger', { value: { trace: () => undefined, warn: () => undefined } });
  });

  afterEach(async () => {
    sinon.restore();
    await ftp.dispose();
    await server.stop();
    rmSync(sandbox, { recursive: true, force: true });
  });

  const leftInTemp = () => readdirSync(join(sandbox, 'temp'));

  it('zips files under their paths or the given names, and unzips them', async () => {
    await ftp.zip(['a.txt', ['b.txt', 'renamed.txt']], out, 'all.zip');
    await ftp.upload(out.resolvePath('all.zip'), 'all.zip');
    await ftp.unzip('all.zip', 'extracted', out);

    expect(await out.read('extracted/a.txt', 'utf-8')).to.equal('first');
    expect(await out.read('extracted/renamed.txt', 'utf-8')).to.equal('second');
    expect(leftInTemp()).to.deep.equal([]);
  });

  it('copies on the server', async () => {
    await ftp.copy('a.txt', 'copy.txt');

    expect(server.files.get('/copy.txt')?.toString()).to.equal('first');
    expect(leftInTemp()).to.deep.equal([]);
  });

  it('keeps the source of a move to another provider when the upload fails', async () => {
    sinon.stub(out, 'upload').rejects(new Error('disk full'));

    await expect(ftp.move('a.txt', 'moved.txt', out)).to.be.rejectedWith('disk full');
    expect(server.files.has('/a.txt')).to.equal(true);
    expect(leftInTemp()).to.deep.equal([]);
  });

  it('finishes a move to another provider when the temp file cannot be deleted', async () => {
    sinon.stub(temp, 'rm').rejects(new Error('locked'));

    await ftp.move('a.txt', 'moved.txt', out);

    expect(await out.read('moved.txt', 'utf-8')).to.equal('first');
    expect(server.files.has('/a.txt')).to.equal(false);
  });
});
