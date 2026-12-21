import 'mocha';
import { expect } from 'chai';
import { mkdtempSync, readdirSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { pipeline } from 'stream/promises';
import { Readable, Writable } from 'stream';
import { fsNative } from '@spinajs/fs';

import './common.js';
import { fsFTP } from '../src/index.js';

const quiet = new Proxy({}, { get: (_t, key) => (key === 'then' ? undefined : () => undefined) });

/** The commands download() sends; `transfer` stands for RETR and ends the stream as basic-ftp does. */
class FakeFtp {
  public missingDir = false;

  constructor(private readonly transfer: (destination: Writable) => Promise<void>) {}

  public pwd() {
    return Promise.resolve('/');
  }

  public cd() {
    return this.missingDir ? Promise.reject(new Error('550 No such directory')) : Promise.resolve();
  }

  public async downloadTo(destination: Writable) {
    try {
      await this.transfer(destination);
    } finally {
      destination.end();
    }
  }
}

describe('fsFTP – failed downloads', () => {
  let sandbox: string;
  beforeEach(() => {
    sandbox = mkdtempSync(join(tmpdir(), 'spinajs-fs-ftp-'));
  });
  afterEach(() => rmSync(sandbox, { recursive: true, force: true }));

  function provider(ftp: FakeFtp): fsFTP {
    const temp = new fsNative({ name: 'temp', basePath: sandbox });
    Object.defineProperty(temp, 'Logger', { value: quiet });
    const p = new fsFTP({ name: 'ftp-unit', host: 'localhost', port: 21, user: 'u', password: 'p', logVerbose: false });
    Object.defineProperty(p, 'Logger', { value: quiet });
    Object.defineProperty(p, 'TempFs', { value: temp });
    Object.defineProperty(p, 'FtpClient', { value: ftp });
    return p;
  }

  const leftovers = async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
    return readdirSync(sandbox);
  };

  it('leaves no temp file when the folder does not exist', async () => {
    const ftp = new FakeFtp(() => Promise.resolve());
    ftp.missingDir = true;

    await expect(provider(ftp).download('nope/a.txt')).to.be.rejectedWith('550 No such directory');
    expect(await leftovers()).to.deep.equal([]);
  });

  it('leaves no temp file when the server refuses the file', async () => {
    const ftp = new FakeFtp(() => Promise.reject(new Error('550 No such file')));

    await expect(provider(ftp).download('a.txt')).to.be.rejectedWith('550 No such file');
    expect(await leftovers()).to.deep.equal([]);
  });

  it('leaves no partial file when the transfer breaks off', async () => {
    const ftp = new FakeFtp((destination) =>
      pipeline(
        Readable.from(
          (async function* () {
            yield Buffer.from('partial');
            await new Promise((resolve) => setTimeout(resolve, 20));
            throw new Error('connection reset');
          })(),
        ),
        destination,
      ),
    );

    await expect(provider(ftp).download('a.txt')).to.be.rejectedWith('connection reset');
    expect(await leftovers()).to.deep.equal([]);
  });
});
