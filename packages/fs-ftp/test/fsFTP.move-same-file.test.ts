import 'mocha';
import { expect } from 'chai';
import { mkdtempSync, readFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join, posix } from 'path';
import { Writable } from 'stream';
import { finished } from 'stream/promises';
import { FileInfo, FileType } from 'basic-ftp';
import { checkOptions } from '@spinajs/configuration';
import { IOFail } from '@spinajs/exceptions';
import { fs, fsNative, fsWrapper } from '@spinajs/fs';

import './common.js';
import { fsFTP, IFtpConfig } from '../src/index.js';

const quiet = new Proxy({}, { get: (_t, key) => (key === 'then' ? undefined : () => undefined) });

/** The files of one FTP server. */
class FtpServer {
  public readonly files = new Map<string, Buffer>();
  /** What LIST shows as the date of a file, default the epoch. */
  public readonly modified = new Map<string, Date>();
  public readonly dirs = new Set<string>(['/']);
  /** A server without MLSD answers LIST, whose dates basic-ftp keeps only raw, to the minute. */
  public listOnly = false;
  public readonly commands: string[] = [];
}

/** One login on an FtpServer, with its own working directory; answers the basic-ftp calls fsFTP makes. */
class FakeFtp {
  private cwd = '/';

  constructor(private readonly server: FtpServer) {}

  public pwd() {
    return Promise.resolve(this.cwd);
  }

  public cd(p: string) {
    const target = this.abs(p);
    if (!this.server.dirs.has(target)) return Promise.reject(new Error(`550 ${target}: No such directory`));
    this.cwd = target;
    return Promise.resolve();
  }

  public ensureDir(p: string) {
    this.cwd = this.abs(p);
    for (let at = this.cwd; at !== '/'; at = posix.dirname(at)) this.server.dirs.add(at);
    return Promise.resolve();
  }

  public list() {
    const entries = [...this.server.files.entries()]
      .filter(([key]) => posix.dirname(key) === this.cwd)
      .map(([key, body]) => {
        const info = new FileInfo(posix.basename(key));
        const modified = this.server.modified.get(key) ?? new Date(0);
        info.type = FileType.File;
        info.size = body.length;
        info.rawModifiedAt = this.server.listOnly ? modified.toISOString().slice(0, 16) : modified.toISOString();
        info.modifiedAt = this.server.listOnly ? undefined : modified;
        return info;
      });
    return Promise.resolve(entries);
  }

  public async downloadTo(destination: Writable, name: string) {
    this.server.commands.push(`RETR ${this.abs(name)}`);
    const body = this.server.files.get(this.abs(name));
    destination.end(body);
    await finished(destination);
    if (!body) throw new Error('550 No such file');
  }

  public uploadFrom(source: string, name: string) {
    this.server.commands.push(`STOR ${this.abs(name)}`);
    this.server.files.set(this.abs(name), readFileSync(source));
    return Promise.resolve();
  }

  public remove(name: string) {
    this.server.commands.push(`DELE ${this.abs(name)}`);
    this.server.files.delete(this.abs(name));
    return Promise.resolve();
  }

  public rename(from: string, to: string) {
    this.server.commands.push(`RNFR ${this.abs(from)} RNTO ${this.abs(to)}`);
    const body = this.server.files.get(this.abs(from));
    if (!body) return Promise.reject(new Error('550 No such file'));
    this.server.files.delete(this.abs(from));
    this.server.files.set(this.abs(to), body);
    return Promise.resolve();
  }

  private abs(p: string) {
    return posix.resolve(this.cwd, p);
  }
}

/** Keeps the paths it is given, as fsReadOnly and fsTemp do. */
class PassThroughFs extends fsWrapper {
  constructor(backend: fs) {
    super({ name: 'wrapped', provider: 'backend', service: 'PassThroughFs' });
    this.Provider = backend;
  }
}

describe('fsFTP – copy and move onto the same file', () => {
  let sandbox: string;
  let server: FtpServer;

  beforeEach(() => {
    sandbox = mkdtempSync(join(tmpdir(), 'spinajs-fs-ftp-same-'));
    server = new FtpServer();
    server.files.set('/a.txt', Buffer.from('only copy'));
  });
  afterEach(() => rmSync(sandbox, { recursive: true, force: true }));

  function provider(name: string, options: { host?: string; port?: number; user?: string; on?: FtpServer } = {}): fsFTP {
    const temp = new fsNative({ name: 'temp', basePath: sandbox });
    Object.defineProperty(temp, 'Logger', { value: quiet });
    const p = new fsFTP(checkOptions(fsFTP, { name, host: options.host ?? 'ftp.example.test', port: options.port, user: options.user ?? 'u', password: 'p' } as IFtpConfig));
    Object.defineProperty(p, 'Logger', { value: quiet });
    Object.defineProperty(p, 'TempFs', { value: temp });
    Object.defineProperty(p, 'FtpClient', { value: new FakeFtp(options.on ?? server) });
    return p;
  }

  it('refuses move(a, a, itself) and keeps the file', async () => {
    const ftp = provider('one');

    await expect(ftp.move('a.txt', 'a.txt', ftp)).to.be.rejectedWith(IOFail, 'same file');

    expect(server.files.get('/a.txt')?.toString()).to.equal('only copy');
    expect(server.commands).to.deep.equal([]);
  });

  it('refuses a move onto the same path through a second provider of the account', async () => {
    await expect(provider('one').move('a.txt', 'a.txt', provider('two', { host: 'FTP.example.test' }))).to.be.rejectedWith(IOFail, 'same file');

    expect(server.files.get('/a.txt')?.toString()).to.equal('only copy');
    expect(server.commands).to.deep.equal([]);
  });

  it('refuses a move onto the same path when only one entry names the default port', async () => {
    await expect(provider('one').move('a.txt', 'a.txt', provider('two', { port: 21 }))).to.be.rejectedWith(IOFail, 'same file');

    expect(server.files.get('/a.txt')?.toString()).to.equal('only copy');
  });

  it('refuses a move onto the same file through another account that shares the root', async () => {
    await expect(provider('one').move('a.txt', 'a.txt', provider('two', { user: 'other' }))).to.be.rejectedWith(IOFail, 'same file');

    expect(server.files.get('/a.txt')?.toString()).to.equal('only copy');
  });

  it('refuses a move onto the same file through a wrapper', async () => {
    await expect(provider('one').move('a.txt', 'a.txt', new PassThroughFs(provider('two')))).to.be.rejectedWith(IOFail, 'same file');

    expect(server.files.get('/a.txt')?.toString()).to.equal('only copy');
  });

  it('refuses copy(a, a) within the provider', async () => {
    await expect(provider('one').copy('a.txt', 'a.txt')).to.be.rejectedWith(IOFail, 'same file');
    expect(server.commands).to.deep.equal([]);
  });

  it('still moves to the same path on another server', async () => {
    const other = new FtpServer();

    await provider('one').move('a.txt', 'a.txt', provider('two', { host: 'backup.example.test', on: other }));

    expect([...server.files.keys()]).to.deep.equal([]);
    expect(other.files.get('/a.txt')?.toString()).to.equal('only copy');
  });

  it('still moves to another path through a second provider of the account', async () => {
    await provider('one').move('a.txt', 'b.txt', provider('two'));

    expect([...server.files.keys()]).to.deep.equal(['/b.txt']);
  });

  it('refuses the same file through another account on a server that only answers LIST', async () => {
    server.listOnly = true;

    await expect(provider('one').move('a.txt', 'a.txt', provider('two', { user: 'other' }))).to.be.rejectedWith(IOFail, 'same file');

    expect(server.files.get('/a.txt')?.toString()).to.equal('only copy');
  });

  it('still moves onto a file of the same size and another minute through another account on a server that only answers LIST', async () => {
    server.listOnly = true;
    server.dirs.add('/archive');
    server.files.set('/archive/a.txt', Buffer.from('other one'));
    server.modified.set('/archive/a.txt', new Date('2026-01-01T00:00:00Z'));

    await provider('one').move('a.txt', 'archive/a.txt', provider('two', { user: 'other' }));

    expect(server.files.get('/archive/a.txt')?.toString()).to.equal('only copy');
  });

  it('still moves onto a file of the same size and another date through another account', async () => {
    server.dirs.add('/archive');
    server.files.set('/archive/a.txt', Buffer.from('other one'));
    server.modified.set('/archive/a.txt', new Date('2026-01-01T00:00:00Z'));

    await provider('one').move('a.txt', 'archive/a.txt', provider('two', { user: 'other' }));

    expect([...server.files.keys()]).to.deep.equal(['/archive/a.txt']);
    expect(server.files.get('/archive/a.txt')?.toString()).to.equal('only copy');
  });
});
