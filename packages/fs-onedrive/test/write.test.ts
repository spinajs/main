import 'mocha';
import chai, { expect } from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { readdirSync, writeFileSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { DI } from '@spinajs/di';
import { fs } from '@spinajs/fs';
import { InvalidArgument, IOFail, ResourceDuplicated } from '@spinajs/exceptions';
import { fileSource } from '../src/upload-session.js';
import { PROBE_ENTRY, SANDBOX, useFakeGraph } from './support/boot.js';
import { fsOneDriveProbe } from './support/probe.js';

chai.use(chaiAsPromised);

const od = () => DI.resolve<fs>('__file_provider__', ['onedrive']);
const FRAGMENT = 327680;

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
    await (await od()).append('log.txt', 'b');
    expect(graph().content('log.txt')).to.equal('ab');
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
