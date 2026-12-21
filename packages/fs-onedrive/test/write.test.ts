import 'mocha';
import chai, { expect } from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { DI } from '@spinajs/di';
import { fs, getFs } from '@spinajs/fs';
import { InvalidArgument, IOFail, ResourceDuplicated } from '@spinajs/exceptions';
import { fileSource } from '../src/upload-session.js';
import { PROBE_ENTRY, SANDBOX, useFakeGraph } from './support/boot.js';
import { RecordedRequest, UPLOAD_HOST } from './support/fake-graph.js';
import { fsOneDriveProbe } from './support/probe.js';

chai.use(chaiAsPromised);

const od = () => DI.resolve<fs>('__file_provider__', ['onedrive']);
/** As `onedrive`, without the waits between retries. */
const fast = () => DI.resolve<fs>('__file_provider__', ['fast']);
const FRAGMENT = 327680;

/** Accepts the upload session request that starts at `offset`. */
const fragmentAt = (offset: number) => (r: RecordedRequest) =>
  r.url.host === UPLOAD_HOST && r.method === 'PUT' && (r.headers.get('Content-Range') ?? '').startsWith(`bytes ${offset}-`);

/** Two full fragments and 10 bytes, each part with its own content. */
const threeParts = () => Buffer.concat([Buffer.alloc(FRAGMENT, 1), Buffer.alloc(FRAGMENT, 2), Buffer.alloc(10, 3)]);

function localFile(name: string, size: number): string {
  const path = join(SANDBOX, name);
  writeFileSync(path, Buffer.alloc(size, 7));
  return path;
}

async function waitFor(done: () => boolean): Promise<void> {
  for (let i = 0; !done(); i++) {
    if (i === 100) throw new Error('the condition did not come true in 2 s');
    await delay(20);
  }
}

describe('fsOneDrive write operations', function () {
  this.timeout(15000);
  const graph = useFakeGraph();

  it('write stores a small file with one PUT and creates parent folders', async () => {
    await (await od()).write('a/b/c.txt', 'hello');
    expect(graph().content('a/b/c.txt')).to.equal('hello');
    expect(graph().items.get('a/b')?.folder).to.be.true;
    expect(graph().sessionUploads()).to.have.length(0);
  });

  it('write encodes strings with the given encoding', async () => {
    await (await od()).write('a.txt', '68656c6c6f', 'hex');
    expect(graph().content('a.txt')).to.equal('hello');
  });

  it('write overwrites an existing file', async () => {
    graph().addFile('a.txt', 'old');
    await (await od()).write('a.txt', 'new');
    expect(graph().content('a.txt')).to.equal('new');
  });

  it('write above simpleUploadLimit uses an upload session in 320 KiB fragments', async () => {
    await (await od()).write('big.bin', Buffer.alloc(FRAGMENT * 2 + 10, 1));
    expect(graph().items.get('big.bin')?.content.length).to.equal(FRAGMENT * 2 + 10);
    const ranges = graph().sessionUploads().map((r) => r.headers.get('Content-Range'));
    expect(ranges).to.deep.equal([
      `bytes 0-${FRAGMENT - 1}/${FRAGMENT * 2 + 10}`,
      `bytes ${FRAGMENT}-${FRAGMENT * 2 - 1}/${FRAGMENT * 2 + 10}`,
      `bytes ${FRAGMENT * 2}-${FRAGMENT * 2 + 9}/${FRAGMENT * 2 + 10}`,
    ]);
  });

  it('upload fragments carry no bearer token', async () => {
    await (await od()).upload(localFile('big.bin', FRAGMENT + 1), 'big.bin');
    expect(graph().sessionUploads().every((r) => r.headers.get('Authorization') === null)).to.be.true;
  });

  it('upload stores a local file under the destination name', async () => {
    await (await od()).upload(localFile('src.txt', 10), 'docs/dest.txt');
    expect(graph().items.get('docs/dest.txt')?.content.length).to.equal(10);
  });

  it('exclusive upload refuses an existing file with ResourceDuplicated, even when small', async () => {
    graph().addFile('taken.txt', 'keep');
    await expect((await od()).upload(localFile('small.txt', 5), 'taken.txt', { exclusive: true })).to.be.rejectedWith(ResourceDuplicated);
    expect(graph().content('taken.txt')).to.equal('keep');
  });

  it('a failed fragment cancels the upload session', async () => {
    graph().failNext((r) => r.url.host === 'upload.fake.test' && r.method === 'PUT', 400, 'invalidRequest');
    await expect((await od()).upload(localFile('big.bin', FRAGMENT + 1), 'big.bin')).to.be.rejectedWith(IOFail);
    expect(graph().cancelledSessions).to.have.length(1);
  });

  it('a fragment Graph answers with 503 is sent again', async () => {
    graph().failNext((r) => r.url.host === 'upload.fake.test' && r.method === 'PUT', 503, 'serviceNotAvailable');
    await (await od()).write('big.bin', Buffer.alloc(FRAGMENT + 1, 1));
    expect(graph().items.get('big.bin')?.content.length).to.equal(FRAGMENT + 1);
    expect(graph().cancelledSessions).to.have.length(0);
  });

  it('upload of a directory rejects with IOFail and stores nothing', async () => {
    const dir = join(SANDBOX, 'upload-me');
    mkdirSync(dir);
    try {
      await expect((await od()).upload(dir, 'upload-me')).to.be.rejectedWith(IOFail);
      expect(graph().items.has('upload-me')).to.be.false;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a local directory moved to OneDrive stays on the disk when the upload is refused', async () => {
    const dir = join(SANDBOX, 'move-me');
    mkdirSync(dir);
    writeFileSync(join(dir, 'a.txt'), 'x');
    try {
      await expect(getFs('fs-sandbox').move('move-me', 'move-me', await od())).to.be.rejectedWith(IOFail);
      expect(existsSync(join(dir, 'a.txt'))).to.be.true;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('goes on after the fragment whose answer was lost', async () => {
    graph().loseNextAnswer(fragmentAt(0));
    await (await fast()).write('big.bin', threeParts());
    expect(graph().items.get('big.bin')?.content.equals(threeParts())).to.be.true;
    expect(graph().cancelledSessions).to.have.length(0);
  });

  it('accepts a file whose last answer was lost, because the item holds what was sent', async () => {
    graph().loseNextAnswer(fragmentAt(FRAGMENT * 2));
    await (await fast()).write('big.bin', threeParts());
    expect(graph().items.get('big.bin')?.content.equals(threeParts())).to.be.true;
  });

  it('rejects when the session is gone and the item holds other bytes of the same size', async () => {
    graph().addFile('big.bin', Buffer.alloc(FRAGMENT * 2 + 10, 9));
    graph().failNext(fragmentAt(FRAGMENT * 2), 503, 'serviceNotAvailable');
    graph().failNext(fragmentAt(FRAGMENT * 2), 404, 'itemNotFound');
    await expect((await fast()).write('big.bin', threeParts())).to.be.rejectedWith(IOFail);
  });

  it('a 202 for the last fragment does not count as stored', async () => {
    graph().failNext(fragmentAt(FRAGMENT * 2), 202, 'accepted');
    await expect((await od()).write('big.bin', threeParts())).to.be.rejectedWith(IOFail);
    expect(graph().items.has('big.bin')).to.be.false;
  });

  it('a large write onto a folder rejects with IOFail', async () => {
    graph().addFolder('big.bin');
    await expect((await od()).write('big.bin', Buffer.alloc(FRAGMENT + 1, 1))).to.be.rejectedWith(IOFail);
    expect(graph().items.get('big.bin')?.folder).to.be.true;
  });

  it('upload stores an empty file with one PUT', async () => {
    await (await od()).upload(localFile('empty.txt', 0), 'empty.txt');
    expect(graph().items.get('empty.txt')?.content.length).to.equal(0);
    expect(graph().sessionUploads()).to.have.length(0);
  });

  it('a writeStream destroyed before its end stores nothing and removes the staged file', async () => {
    const before = readdirSync(SANDBOX);
    const stream = await (await od()).writeStream('partial.txt');
    stream.write('half');
    await waitFor(() => readdirSync(SANDBOX).length > before.length);
    stream.destroy();
    await waitFor(() => readdirSync(SANDBOX).length === before.length);
    expect(graph().items.has('partial.txt')).to.be.false;
  });

  it('writeStream stages the body and emits close once the item is stored', async () => {
    const stream = await (await od()).writeStream('streamed.txt', Readable.from(['he', 'llo']));
    await once(stream, 'close');
    expect(graph().content('streamed.txt')).to.equal('hello');
  });

  it('exclusive writeStream emits ResourceDuplicated for an existing file', async () => {
    graph().addFile('taken.txt', 'keep');
    const stream = await (await od()).writeStream('taken.txt', Readable.from(['x']), { exclusive: true });
    const [err] = await once(stream, 'error');
    expect(err).to.be.instanceOf(ResourceDuplicated);
  });

  it('writeStream fails and stores nothing when its source fails', async () => {
    const source = new Readable({ read: () => undefined });
    const stream = await (await od()).writeStream('partial.txt', source);
    const failed = once(stream, 'error');
    source.push('half');
    source.destroy(new Error('connection lost'));
    const [err] = await failed;
    expect(err).to.have.property('message', 'connection lost');
    expect(graph().items.has('partial.txt')).to.be.false;
  });

  it('writeStream fails and stores nothing when its source closes before its end', async () => {
    const before = readdirSync(SANDBOX);
    const source = new PassThrough();
    const stream = await (await od()).writeStream('partial.txt', source);
    const failed = once(stream, 'error');
    source.write('half');
    source.destroy();
    const [err] = await failed;
    expect((err as NodeJS.ErrnoException).code).to.equal('ERR_STREAM_PREMATURE_CLOSE');
    await waitFor(() => readdirSync(SANDBOX).every((name) => before.includes(name)));
    expect(graph().items.has('partial.txt')).to.be.false;
  });

  it('writeStream fails with an IOFail when its source emits an error that is not an Error', async () => {
    const source = new PassThrough();
    const stream = await (await od()).writeStream('partial.txt', source);
    const failed = once(stream, 'error');
    source.emit('error', 'disk gone');
    const [err] = await failed;
    expect(err).to.be.instanceOf(IOFail);
    expect(graph().items.has('partial.txt')).to.be.false;
  });

  it('a local file that got shorter during the upload rejects with IOFail', async () => {
    const handle = await open(localFile('short.bin', 10), 'r');
    try {
      await expect(fileSource(handle, 20).read(0, 20)).to.be.rejectedWith(IOFail);
    } finally {
      await handle.close();
    }
  });

  it('refuses upload sizes Graph does not accept when the provider is created', async () => {
    for (const sizes of [{ uploadFragmentSize: 1000 }, { uploadFragmentSize: 60 * 1024 * 1024 }, { simpleUploadLimit: 250_000_001 }]) {
      const entry = { ...PROBE_ENTRY, ...sizes, name: `probe-${JSON.stringify(sizes)}` };
      await expect(DI.resolve(fsOneDriveProbe, [entry])).to.be.rejectedWith(InvalidArgument);
    }
  });

  it('append adds to an existing file', async () => {
    graph().addFile('log.txt', 'a');
    const eTag = graph().eTag('log.txt');
    await (await od()).append('log.txt', 'b');
    expect(graph().content('log.txt')).to.equal('ab');
    const session = graph().requests.find((r) => r.url.pathname.endsWith('/createUploadSession'));
    expect(session?.headers.get('If-Match')).to.equal(eTag);
  });

  it('append writes once when the last answer was lost', async () => {
    graph().addFile('log.txt', 'a');
    graph().loseNextAnswer(fragmentAt(0));
    await (await fast()).append('log.txt', 'b');
    expect(graph().content('log.txt')).to.equal('ab');
  });

  it('two appends that create the same file keep both lines', async () => {
    const drive = await od();
    await Promise.all([drive.append('log.txt', 'one;'), drive.append('log.txt', 'two;')]);
    expect(graph().content('log.txt')?.split(';').sort()).to.deep.equal(['', 'one', 'two']);
  });

  it('append of nothing leaves an existing file alone and creates a missing one', async () => {
    graph().addFile('empty.txt', '');
    const eTag = graph().eTag('empty.txt');
    const drive = await od();
    await drive.append('empty.txt', '');
    expect(graph().eTag('empty.txt')).to.equal(eTag);
    await drive.append('new.txt', '');
    expect(graph().content('new.txt')).to.equal('');
  });

  it('append creates a missing file', async () => {
    await (await od()).append('new.txt', 'a');
    expect(graph().content('new.txt')).to.equal('a');
  });

  it('append fails instead of overwriting a concurrent change', async () => {
    graph().addFile('log.txt', 'a');
    graph().failNext((r) => r.url.pathname.endsWith('/createUploadSession'), 412, 'resourceModified');
    await expect((await od()).append('log.txt', 'b')).to.be.rejectedWith(IOFail);
    expect(graph().content('log.txt')).to.equal('a');
  });

  it('mkdir creates every missing folder and accepts an existing one', async () => {
    graph().addFolder('a');
    await (await od()).mkdir('a/b/c');
    expect(graph().items.get('a/b/c')?.folder).to.be.true;
    await (await od()).mkdir('a/b/c');
  });

  it('mkdir refuses a file in the way with IOFail', async () => {
    graph().addFile('a/file', 'x');
    await expect((await od()).mkdir('a/file/sub')).to.be.rejectedWith(IOFail);
  });
});
