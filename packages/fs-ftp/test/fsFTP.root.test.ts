import 'mocha';
import { expect } from 'chai';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { IOFail } from '@spinajs/exceptions';

import './common.js';
import { fsFTP } from '../src/index.js';
import { FtpServer } from './support/ftp-server.js';
import { connect } from './support/provider.js';

describe('fsFTP – root and missing folders', () => {
  let sandbox: string;
  let server: FtpServer;
  let ftp: fsFTP;

  beforeEach(async () => {
    sandbox = mkdtempSync(join(tmpdir(), 'spinajs-fs-ftp-root-'));
    server = await new FtpServer().start();
    ftp = await connect(server, sandbox);
  });
  afterEach(async () => {
    await ftp.dispose();
    await server.stop();
    rmSync(sandbox, { recursive: true, force: true });
  });

  for (const root of ['/', '']) {
    it(`knows the root ${JSON.stringify(root)} as a directory`, async () => {
      expect(await ftp.dirExists(root)).to.equal(true);
      expect(await ftp.isDir(root)).to.equal(true);
      expect(await ftp.exists(root)).to.equal(false);

      expect(await ftp.hasEntries(root)).to.equal(false);
      server.files.set('/a.txt', Buffer.from('a'));
      expect(await ftp.hasEntries(root)).to.equal(true);
    });
  }

  it('answers for a path whose folder does not exist', async () => {
    expect(await ftp.isDir('missing/sub')).to.equal(false);
    expect(await ftp.dirExists('missing/sub')).to.equal(false);
    expect(await ftp.hasEntries('missing/sub')).to.equal(false);
  });

  it('stat rejects with IOFail for a missing file, a missing folder and the root', async () => {
    for (const path of ['missing.txt', 'missing/a.txt', '/']) {
      await expect(ftp.stat(path), path).to.be.rejectedWith(IOFail, 'Cannot stat');
    }
    expect(await ftp.exists('missing.txt')).to.equal(false);
  });

  it('rm of a path whose folder does not exist leaves the file of that name in the root', async () => {
    server.files.set('/a.txt', Buffer.from('a'));

    await expect(ftp.rm('missing/a.txt')).to.be.rejectedWith('550');

    expect(server.files.has('/a.txt')).to.equal(true);
  });

  it('rm removes a file and a folder with its content', async () => {
    ['/sub', '/sub/deep'].forEach((dir) => server.dirs.add(dir));
    ['/sub/a.txt', '/sub/deep/b.txt', '/keep.txt'].forEach((file) => server.files.set(file, Buffer.from('x')));

    await ftp.rm('sub/a.txt');
    expect([...server.files.keys()]).to.deep.equal(['/sub/deep/b.txt', '/keep.txt']);

    await ftp.rm('sub');
    expect([...server.files.keys()]).to.deep.equal(['/keep.txt']);
    expect([...server.dirs]).to.deep.equal(['/']);
  });
});
