import 'mocha';
import { expect } from 'chai';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { WriteStream } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import { finished } from 'node:stream/promises';

import type { Archiver } from 'archiver';
import { CodedHttpException, IOFail } from '@spinajs/exceptions';
import type { TestApp } from '@spinajs/testing';

import { fsApp } from './common.js';
import { fsNative, fsWrapper } from '../src/index.js';
import type { fs, IFsLocalOptions, IWriteStreamOptions } from '../src/index.js';

const REFUSED = new Error('remote refused');

/** A provider whose upload streams come from the test, as fsS3 hands out a PassThrough; rm() only records. */
class RemoteFs extends fsWrapper {
  public readonly removed: string[] = [];

  constructor(
    backend: fs,
    private readonly open: () => PassThrough,
  ) {
    super({ name: 'remote', service: 'RemoteFs' });
    this.Provider = backend;
  }

  protected override doWriteStream(): Promise<PassThrough> {
    return Promise.resolve(this.open());
  }

  protected override doRm(path: string): Promise<void> {
    this.removed.push(path);
    return Promise.resolve();
  }
}

/** The upload fails once `after` bytes went through. */
function failingUpload(after: number): PassThrough {
  const pass = new PassThrough({ emitClose: false, autoDestroy: false });
  let seen = 0;
  pass.on('data', (chunk: Buffer) => {
    seen += chunk.length;
    if (seen > after) pass.destroy(REFUSED);
  });
  return pass;
}

/** The whole body arrives, then the store answers: `error`, or 'close' for a stored object. */
function settlingUpload(error?: Error): PassThrough {
  const pass = new PassThrough({ emitClose: false, autoDestroy: false });
  pass.resume();
  pass.once('end', () =>
    setTimeout(() => {
      pass.destroy(error);
      if (!error) pass.emit('close');
    }, 20),
  );
  return pass;
}

/** Keeps the archive a zip() fills. */
class SourceFs extends fsNative<IFsLocalOptions> {
  public archive!: Archiver;
  public fill?: (archive: Archiver) => void;

  protected override async addZipEntries(archive: Archiver, paths: (string | string[])[]): Promise<void> {
    this.archive = archive;
    await super.addZipEntries(archive, paths);
    this.fill?.(archive);
  }
}

/** A local disk that runs full after the first chunk. */
class FullDiskFs extends fsNative<IFsLocalOptions> {
  public stream!: WriteStream;

  protected override async doWriteStream(path: string, source: NodeJS.ReadableStream | undefined, options: IWriteStreamOptions): Promise<WriteStream> {
    const stream = (this.stream = await super.doWriteStream(path, source, options));
    const write = stream._write.bind(stream);
    // Fails the write itself, as ENOSPC does: 'drain' never comes when the disk keeps up with the archiver.
    stream._write = (chunk, encoding, callback) => (stream.bytesWritten === 0 ? write(chunk, encoding, callback) : callback(new Error('disk full')));
    stream._writev = undefined;
    return stream;
  }
}

async function rejection(promise: Promise<unknown>): Promise<IOFail> {
  const err: unknown = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  if (!(err instanceof IOFail)) expect.fail(`expected an IOFail, got ${String(err)}`);
  return err;
}

describe('fs zip destination', function () {
  this.timeout(15000);

  let app: TestApp;
  let sandbox: string;
  let root: fsNative<IFsLocalOptions>;
  let source: SourceFs;

  const local = <T extends fsNative<IFsLocalOptions>>(type: new (options: IFsLocalOptions) => T) => new type({ name: 'zip-destination', basePath: sandbox });

  before(async () => {
    app = await fsApp();
    sandbox = join(tmpdir(), `spinajs-fs-zip-${randomUUID()}`);
    root = local(fsNative);
    await root.resolve();
    await root.write('big.bin', randomBytes(4 * 1024 * 1024));
    await root.write('small.txt', 'small');
  });

  beforeEach(() => {
    source = local(SourceFs);
  });

  afterEach(async () => {
    expect((await root.list('/')).filter((name) => name.endsWith('.zip')), 'a failed zip leaves no archive behind').to.deep.equal([]);
  });

  after(async () => {
    await root.rm('/');
    await app.dispose();
  });

  it('rejects with the error of an upload that fails halfway, and closes the archive', async () => {
    const remote = new RemoteFs(root, () => failingUpload(100_000));

    const err = await rejection(source.zip(['big.bin', 'small.txt'], remote, 'a.zip'));

    expect(err.message).to.contain('a.zip');
    expect(err.inner).to.equal(REFUSED);
    // the archive ends only after the entry it was reading was read to its end, which closes that file
    await finished(source.archive);
  });

  it('rejects with the error of an upload that fails after the last byte', async () => {
    const remote = new RemoteFs(root, () => settlingUpload(REFUSED));

    expect((await rejection(source.zip('small.txt', remote, 'a.zip'))).inner).to.equal(REFUSED);
  });

  it('passes an IOFail of the destination through', async () => {
    const refused = new IOFail('Cannot write stream to a.zip');
    const remote = new RemoteFs(root, () => settlingUpload(refused));

    expect(await rejection(source.zip('small.txt', remote, 'a.zip'))).to.equal(refused);
  });

  it('passes an exception the destination means for the caller through, as copy and move do', async () => {
    const refused = new CodedHttpException(409, 'access_required');
    const remote = new RemoteFs(root, () => settlingUpload(refused));

    const err: unknown = await source.zip('small.txt', remote, 'a.zip').catch((e: unknown) => e);

    expect(err).to.equal(refused);
  });

  it('does not remove the key of a failed upload: the store may still hold the previous archive', async () => {
    const remote = new RemoteFs(root, () => failingUpload(0));

    await rejection(source.zip('small.txt', remote, 'a.zip'));

    expect(remote.removed).to.deep.equal([]);
  });

  it('resolves once the store confirmed the upload', async () => {
    let upload!: PassThrough;
    const remote = new RemoteFs(root, () => (upload = settlingUpload()));

    const result = await source.zip('small.txt', remote, 'a.zip');

    expect(result.fs).to.equal(remote);
    expect(upload.destroyed).to.be.true;
  });

  it('removes the partial archive when the local disk fails', async () => {
    const disk = local(FullDiskFs);

    const err = await rejection(source.zip('big.bin', disk, 'partial.zip'));

    expect((err.inner as Error).message).to.equal('disk full');
    expect(disk.stream.closed).to.be.true;
    expect(await root.exists('partial.zip')).to.be.false;
  });

  it('rejects when the destination folder does not exist', async () => {
    const err = await rejection(source.zip('small.txt', root, 'missing/a.zip'));

    expect((err.inner as NodeJS.ErrnoException).code).to.equal('ENOENT');
  });

  it('keeps a folder that stands where the archive should go', async () => {
    await root.mkdir('taken');
    await root.write('taken/keep.txt', 'keep');

    await rejection(source.zip('small.txt', root, 'taken'));

    expect(await root.read('taken/keep.txt', 'utf8')).to.equal('keep');
  });

  it('closes and removes the archive when a source fails', async () => {
    const broken = new Readable({ read: () => undefined });
    source.fill = (archive) => {
      archive.append(broken, { name: 'broken.bin' });
      setTimeout(() => broken.destroy(new Error('cannot read')), 20);
    };

    const err = await rejection(source.zip('small.txt', root, 'source.zip'));

    expect(err.message).to.equal('Archiving error');
    expect(await root.exists('source.zip')).to.be.false;
  });

  it('rejects when the entries cannot be added', async () => {
    source.fill = () => {
      throw new Error('no entries');
    };

    expect(((await rejection(source.zip('small.txt', root, 'entries.zip'))).inner as Error).message).to.equal('no entries');
    expect(await root.exists('entries.zip')).to.be.false;
  });

  it('still writes a readable archive', async () => {
    const result = await source.zip(['big.bin', ['small.txt', 'in/small.txt']], root, 'ok/../good');
    await once(result.asStream().resume(), 'close');
    await root.unzip('good', 'out', root);

    expect(await root.read('out/in/small.txt', 'utf8')).to.equal('small');
    expect((await root.read('out/big.bin')).length).to.equal(4 * 1024 * 1024);
  });

  it('stores the content of a directory under the entry name of its tuple', async () => {
    await root.mkdir('invoices/2026');
    await root.write('invoices/index.txt', 'index');
    await root.write('invoices/2026/1.txt', 'first');

    await source.zip([['invoices', 'export/invoices'], 'small.txt'], root, 'named');
    await root.unzip('named', 'named-out', root);

    expect(await root.read('named-out/export/invoices/index.txt', 'utf8')).to.equal('index');
    expect(await root.read('named-out/export/invoices/2026/1.txt', 'utf8')).to.equal('first');
    expect(await root.list('named-out')).to.have.members(['export', 'small.txt']);
  });
});
