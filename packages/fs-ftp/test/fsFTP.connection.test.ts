import 'mocha';
import { expect } from 'chai';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { finished } from 'stream/promises';
import { text } from 'stream/consumers';
import type { Readable } from 'stream';
import { Client } from 'basic-ftp';
import sinon from 'sinon';
import { InvalidOperation, IOFail, ResourceDuplicated } from '@spinajs/exceptions';
import { fsNative } from '@spinajs/fs';

import './common.js';
import { fsFTP } from '../src/index.js';
import { FtpServer } from './support/ftp-server.js';
import { connect } from './support/provider.js';

describe('fsFTP – connection', () => {
  // all of it fits into the socket and stream buffers, but a stream of it stays unfinished while nobody reads
  const unread = Buffer.alloc(20000, 'x');

  let sandbox: string;
  let server: FtpServer;
  let ftp: fsFTP;

  beforeEach(async () => {
    sandbox = mkdtempSync(join(tmpdir(), 'spinajs-fs-ftp-connection-'));
    server = await new FtpServer().start();
    server.files.set('/a.txt', Buffer.from('content'));
    server.files.set('/unread.bin', unread);
    ftp = await connect(server, sandbox);
  });
  afterEach(async () => {
    sinon.restore();
    await ftp.dispose();
    await server.stop();
    rmSync(sandbox, { recursive: true, force: true });
  });

  const dropped = async () => {
    server.drop();
    await new Promise((resolve) => setTimeout(resolve, 50));
  };

  const waitFor = async (done: () => boolean) => {
    while (!done()) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  };

  it('runs concurrent calls one after another on one connection', async () => {
    const names = ['1', '2', '3', '4', '5'];

    await Promise.all(names.map((n) => ftp.write(`out/${n}.txt`, n)));
    const read = await Promise.all(names.map((n) => ftp.read(`out/${n}.txt`, 'utf-8')));

    expect(read).to.deep.equal(names);
    expect(await Promise.all([ftp.exists('a.txt'), ftp.list('out'), ftp.isDir('out'), ftp.rm('a.txt')])).to.deep.equal([true, ['1.txt', '2.txt', '3.txt', '4.txt', '5.txt'], true, undefined]);
    expect(server.connections).to.equal(1);
  });

  it('a failing call does not stop the calls behind it', async () => {
    const [missing, read] = await Promise.allSettled([ftp.read('missing.txt'), ftp.read('a.txt', 'utf-8')]);

    expect(missing.status).to.equal('rejected');
    expect(read).to.deep.equal({ status: 'fulfilled', value: 'content' });
  });

  it('lets one of two concurrent exclusive uploads win', async () => {
    const local = join(sandbox, 'local.txt');
    writeFileSync(local, 'local');

    const results = await Promise.allSettled([ftp.upload(local, 'sub/lock', { exclusive: true }), ftp.upload(local, 'sub/lock', { exclusive: true })]);

    expect(results.map((r) => r.status)).to.deep.equal(['fulfilled', 'rejected']);
    expect((results[1] as PromiseRejectedResult).reason).to.be.instanceOf(ResourceDuplicated);
    expect([...server.dirs]).to.deep.equal(['/', '/sub']);
  });

  it('answers while a read stream is open and unread', async () => {
    const stream = await ftp.readStream('unread.bin', 'utf-8');

    await ftp.write('b.txt', 'b');
    expect(await ftp.read('b.txt', 'utf-8')).to.equal('b');

    expect(await text(stream)).to.equal(unread.toString());
    expect(server.connections).to.equal(1);
  });

  it('rejects readStream for a missing file and a missing folder', async () => {
    await expect(ftp.readStream('missing.txt')).to.be.rejectedWith('550');
    await expect(ftp.readStream('missing/a.txt')).to.be.rejectedWith('550');

    expect(readdirSync(sandbox)).to.deep.equal([]);
  });

  const endings: Record<string, (stream: Readable) => unknown> = {
    'was read': (stream) => stream.resume(),
    'was destroyed unread': (stream) => stream.destroy(),
    failed: (stream) => stream.destroy(new Error('reader failed')),
  };
  for (const [how, end] of Object.entries(endings)) {
    it(`removes the temp file after the read stream ${how}`, async () => {
      const stream = (await ftp.readStream('unread.bin')) as Readable;
      expect(readdirSync(sandbox)).to.have.length(1);

      end(stream);
      await finished(stream).catch(() => undefined);
      await waitFor(() => readdirSync(sandbox).length === 0);
    });
  }

  it('removes the temp file when it cannot be read', async () => {
    sinon.stub(fsNative.prototype, 'readStream').rejects(new Error('no read'));

    await expect(ftp.readStream('a.txt')).to.be.rejectedWith('no read');
    expect(readdirSync(sandbox)).to.deep.equal([]);
  });

  it('connects again after the server dropped the connection', async () => {
    await dropped();

    expect(await Promise.all([ftp.exists('a.txt'), ftp.read('a.txt', 'utf-8')])).to.deep.equal([true, 'content']);
    expect(server.connections).to.equal(2);
  });

  it('exists and dirExists reject while the server is down, and work when it is back', async () => {
    const { port } = server;
    await dropped();
    await server.stop();

    await expect(ftp.exists('a.txt')).to.be.rejectedWith(IOFail, 'Cannot connect to ftp server');
    await expect(ftp.dirExists('sub')).to.be.rejectedWith(IOFail);

    await server.start(port);
    expect(await ftp.exists('a.txt')).to.equal(true);
  });

  it('connects again after a refused login', async () => {
    const login = sinon.stub(Client.prototype, 'login').rejects(new Error('530 Too many users'));
    await dropped();

    await expect(ftp.read('a.txt')).to.be.rejectedWith(IOFail, '530');
    login.restore();

    expect(await ftp.read('a.txt', 'utf-8')).to.equal('content');
  });

  it('opens no connection after dispose', async () => {
    const waiting = [ftp.read('unread.bin'), ftp.read('a.txt')];
    await ftp.dispose();

    for (const call of [...waiting, ftp.exists('a.txt')]) {
      await expect(call).to.be.rejected;
    }
    await expect(ftp.read('a.txt')).to.be.rejectedWith(InvalidOperation, 'disposed');
    expect(server.connections).to.equal(1);
  });
});
