import 'mocha';
import chai, { expect } from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { DI } from '@spinajs/di';
import { FileInfoService, fs, getFs } from '@spinajs/fs';
import { InvalidArgument, IOFail } from '@spinajs/exceptions';
import sinon from 'sinon';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DOWNLOAD_HOST } from './support/fake-graph.js';
import { PROBE_ENTRY, useFakeGraph } from './support/boot.js';
import { fsOneDriveProbe } from './support/probe.js';

chai.use(chaiAsPromised);

const od = () => DI.resolve<fs>('__file_provider__', ['onedrive']);

async function text(stream: NodeJS.ReadableStream): Promise<string> {
  let out = '';
  for await (const chunk of stream) out += chunk.toString();
  return out;
}

describe('fsOneDrive read operations', function () {
  this.timeout(15000);
  const graph = useFakeGraph();

  it('exists is true for a file and a folder, false for a missing path', async () => {
    graph().addFile('docs/a.txt', 'x');
    const drive = await od();
    expect(await drive.exists('docs/a.txt')).to.be.true;
    expect(await drive.exists('docs')).to.be.true;
    expect(await drive.exists('missing.txt')).to.be.false;
  });

  it('dirExists and isDir answer for folders only', async () => {
    graph().addFile('docs/a.txt', 'x');
    const drive = await od();
    expect(await drive.dirExists('docs')).to.be.true;
    expect(await drive.isDir('docs/a.txt')).to.be.false;
    expect(await drive.dirExists('missing')).to.be.false;
  });

  it('stat maps the driveItem', async () => {
    graph().addFile('a.txt', 'hello');
    const stat = await (await od()).stat('a.txt');
    expect(stat).to.include({ IsFile: true, IsDirectory: false, Size: 5, AccessTime: undefined });
    expect(stat.Version).to.match(/^"c:/);
    expect(stat.ModifiedTime?.isValid).to.be.true;
  });

  it('stat of a missing path rejects with IOFail', async () => {
    await expect((await od()).stat('missing.txt')).to.be.rejectedWith(IOFail);
  });

  it('list returns child names across pages', async () => {
    graph().pageSize = 2;
    for (const n of ['a', 'b', 'c', 'd', 'e']) graph().addFile(`dir/${n}.txt`, n);
    graph().addFile('dir/sub/deep.txt', 'x');
    expect((await (await od()).list('dir')).sort()).to.deep.equal(['a.txt', 'b.txt', 'c.txt', 'd.txt', 'e.txt', 'sub']);
  });

  it('hasEntries is true for a folder with children only', async () => {
    graph().addFile('full/a.txt', 'x');
    graph().addFolder('empty');
    const drive = await od();
    expect(await drive.hasEntries('full')).to.be.true;
    expect(await drive.hasEntries('empty')).to.be.false;
    expect(await drive.hasEntries('missing')).to.be.false;
  });

  it('read returns a Buffer, or a string with an encoding', async () => {
    graph().addFile('Invoice #12.pdf', 'pdf-bytes');
    const drive = await od();
    expect(Buffer.isBuffer(await drive.read('Invoice #12.pdf'))).to.be.true;
    expect(await drive.read('Invoice #12.pdf', 'utf-8')).to.equal('pdf-bytes');
  });

  it('read follows the download redirect without the token', async () => {
    graph().addFile('a.txt', 'x');
    await (await od()).read('a.txt');
    const download = graph().requests.find((r) => r.url.host === DOWNLOAD_HOST);
    expect(download?.headers.get('Authorization')).to.be.null;
  });

  it('read of a missing file rejects with IOFail', async () => {
    await expect((await od()).read('missing.txt')).to.be.rejectedWith(IOFail);
  });

  it('an operation on a provider without a drive rejects with InvalidArgument', async () => {
    const noDrive = await DI.resolve(fsOneDriveProbe, [{ ...PROBE_ENTRY, name: 'probe-read-no-drive', drive: '' }]);
    for (const call of [() => noDrive.exists('a.txt'), () => noDrive.list(''), () => noDrive.read('a.txt'), () => noDrive.download('a.txt')]) {
      await expect(call()).to.be.rejectedWith(InvalidArgument);
    }
  });

  it('readStream streams the content', async () => {
    graph().addFile('a.txt', 'streamed');
    expect(await text(await (await od()).readStream('a.txt', 'utf-8'))).to.equal('streamed');
  });

  it('download writes a local copy into fs-temp', async () => {
    graph().addFile('report.csv', 'a,b');
    const local = await (await od()).download('report.csv');
    try {
      expect(readFileSync(local, 'utf-8')).to.equal('a,b');
      expect(local.endsWith('.csv')).to.be.true;
    } finally {
      await getFs('fs-temp').rm(local);
    }
    expect(existsSync(local)).to.be.false;
  });

  it('download rejects and closes the content when the temp file cannot be opened', async () => {
    graph().addFile('report.csv', 'a,b');
    sinon.stub(getFs('fs-temp'), 'writeStream').rejects(new IOFail('no room in fs-temp'));
    await expect((await od()).download('report.csv')).to.be.rejectedWith(IOFail, 'no room in fs-temp');
    expect(graph().cancelledDownloads).to.deep.equal([graph().items.get('report.csv')?.id]);
  });

  it('hash streams the content through the hasher', async () => {
    graph().addFile('a.txt', 'hash me');
    const expected = createHash('sha256').update('hash me').digest('hex');
    expect(await (await od()).hash('a.txt', 'sha256')).to.equal(expected);
  });

  it('metadata reads the file info of a local copy and removes the copy', async () => {
    graph().addFile('photo.jpg', 'jpeg-bytes');
    const inspected: { path: string; content: string }[] = [];
    // exiftool is not installed everywhere, so the analyzer itself is replaced.
    sinon.stub(DI.resolve(FileInfoService), 'getInfo').callsFake((path) => {
      inspected.push({ path, content: readFileSync(path, 'utf-8') });
      return Promise.resolve({ FileSize: 10, MimeType: 'image/jpeg' });
    });

    expect(await (await od()).metadata('photo.jpg')).to.deep.equal({ FileSize: 10, MimeType: 'image/jpeg' });
    expect(inspected).to.have.length(1);
    expect(inspected[0].content).to.equal('jpeg-bytes');
    expect(inspected[0].path.endsWith('.jpg')).to.be.true;
    expect(existsSync(inspected[0].path)).to.be.false;
  });

  it('metadata removes the local copy when the analyzer fails', async () => {
    graph().addFile('photo.jpg', 'jpeg-bytes');
    let inspected = '';
    sinon.stub(DI.resolve(FileInfoService), 'getInfo').callsFake((path) => {
      inspected = path;
      return Promise.reject(new IOFail('analyzer failed'));
    });

    await expect((await od()).metadata('photo.jpg')).to.be.rejectedWith(IOFail, 'analyzer failed');
    expect(inspected).to.not.equal('');
    expect(existsSync(inspected)).to.be.false;
  });

  it('metadata returns its result also when the local copy cannot be deleted', async () => {
    graph().addFile('photo.jpg', 'jpeg-bytes');
    sinon.stub(DI.resolve(FileInfoService), 'getInfo').resolves({ FileSize: 10 });
    sinon.stub(getFs('fs-temp'), 'rm').rejects(new IOFail('locked'));

    expect(await (await od()).metadata('photo.jpg')).to.deep.equal({ FileSize: 10 });
  });

  it('zip stores each source under its path or the given name', async () => {
    graph().addFile('a.txt', 'first');
    graph().addFile('b.txt', 'second');
    const zip = await (await od()).zip(['a.txt', ['b.txt', 'renamed.txt']]);
    const temp = getFs('fs-temp');
    const dir = await temp.unzip(zip.asFilePath());
    try {
      expect(readFileSync(join(dir, 'a.txt'), 'utf-8')).to.equal('first');
      expect(readFileSync(join(dir, 'renamed.txt'), 'utf-8')).to.equal('second');
    } finally {
      await zip.unlink();
      await temp.rm(dir);
    }
  });

  it('zip downloads the sources and archives them in fs-temp', async () => {
    graph().addFile('a.txt', 'x');
    const zip = await (await od()).zip(['a.txt']);
    expect(zip.fs.Name).to.equal('fs-temp');
    await zip.unlink();
  });

  it('unzip downloads the archive and extracts it into fs-temp', async () => {
    graph().addFile('a.txt', 'zipped');
    const drive = await od();
    const zip = await drive.zip(['a.txt']);
    graph().addFile('a.zip', readFileSync(zip.asFilePath()));
    await zip.unlink();

    const dir = await drive.unzip('a.zip');
    try {
      expect(readFileSync(join(dir, 'a.txt'), 'utf-8')).to.equal('zipped');
    } finally {
      await getFs('fs-temp').rm(dir);
    }
  });
});
