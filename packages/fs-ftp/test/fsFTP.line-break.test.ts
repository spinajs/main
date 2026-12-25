import 'mocha';
import { expect } from 'chai';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { InvalidArgument } from '@spinajs/exceptions';

import './common.js';
import { fsFTP } from '../src/index.js';
import { FtpServer } from './support/ftp-server.js';
import { connect } from './support/provider.js';

describe('fsFTP – line break in a path', () => {
  let sandbox: string;
  let server: FtpServer;
  let ftp: fsFTP;

  beforeEach(async () => {
    sandbox = mkdtempSync(join(tmpdir(), 'spinajs-fs-ftp-line-'));
    server = await new FtpServer().start();
    server.files.set('/a.txt', Buffer.from('content'));
    ftp = await connect(server, sandbox);
  });
  afterEach(async () => {
    await ftp.dispose();
    await server.stop();
    rmSync(sandbox, { recursive: true, force: true });
  });

  const calls: Record<string, (path: string) => Promise<unknown>> = {
    read: (path) => ftp.read(path),
    write: (path) => ftp.write(path, 'x'),
    exists: (path) => ftp.exists(path),
    list: (path) => ftp.list(path),
    mkdir: (path) => ftp.mkdir(path),
    rm: (path) => ftp.rm(path),
    'rename to': (path) => ftp.rename('a.txt', path),
  };

  for (const [name, call] of Object.entries(calls)) {
    it(`${name} refuses the path and the connection stays usable`, async () => {
      const sent = server.commands.length;

      for (const path of ['bad\nname.txt', 'bad\rfolder/a.txt']) {
        await expect(call(path)).to.be.rejectedWith(InvalidArgument, 'line break');
      }
      expect(server.commands).to.have.length(sent);

      expect(await ftp.read('a.txt', 'utf-8')).to.equal('content');
    });
  }

  it('upload refuses a local name with a line break only when it becomes the remote name', async () => {
    const local = join(sandbox, 'local.txt');
    writeFileSync(local, 'local');

    await expect(ftp.upload('/any/bad\nname.txt')).to.be.rejectedWith(InvalidArgument, 'line break');
    await ftp.upload(local, 'b.txt');

    expect(server.files.get('/b.txt')?.toString()).to.equal('local');
  });
});
