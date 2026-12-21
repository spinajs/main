import 'mocha';
import { once } from 'node:events';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import { expect } from 'chai';
import sinon from 'sinon';
import { DI } from '@spinajs/di';
import { FileInfoService, getFs } from '@spinajs/fs';
import { as, drive, SANDBOX, useWorld } from './support/boot.js';

describe('fsUserOneDrive: operations', function () {
  this.timeout(15000);
  const world = useWorld();
  const LONG = 'more than the sixteen bytes one PUT takes';

  /** Runs `op` as Alice and checks that it used her token, for `scope` only. */
  const check = async <T>(scope: string, op: () => Promise<T>): Promise<T> => {
    const result = await as('alice', op);
    expect([...new Set(world.tokens.asked)]).to.deep.equal([`alice:${scope}`]);
    expect(world.tenant.callers()).to.deep.equal(['alice']);
    expect(world.bob.requests).to.deep.equal([]);
    return result;
  };

  describe('reading asks for Files.Read', () => {
    beforeEach(() => {
      world.alice.addFile('dir/a.txt', LONG);
      world.alice.addFile('dir/b.txt', 'b');
    });

    const reads = <T>(op: () => Promise<T>) => check('Files.Read', op);

    it('exists', async () => expect(await reads(() => drive().exists('dir/a.txt'))).to.equal(true));
    it('dirExists', async () => expect(await reads(() => drive().dirExists('dir'))).to.equal(true));
    it('isDir', async () => expect(await reads(() => drive().isDir('dir/a.txt'))).to.equal(false));
    it('hasEntries', async () => expect(await reads(() => drive().hasEntries('dir'))).to.equal(true));
    it('stat', async () => expect((await reads(() => drive().stat('dir/a.txt'))).Size).to.equal(LONG.length));
    it('list', async () => expect(await reads(() => drive().list('dir'))).to.deep.equal(['a.txt', 'b.txt']));
    it('read', async () => expect(await reads(() => drive().read('dir/a.txt', 'utf8'))).to.equal(LONG));
    it('readStream', async () => expect(await text(await reads(() => drive().readStream('dir/a.txt')))).to.equal(LONG));
    it('hash', async () => expect(await reads(() => drive().hash('dir/b.txt', 'md5'))).to.equal('92eb5ffee6ae2fec3ad71c777531578f'));

    it('download', async () => {
      const local = await reads(() => drive().download('dir/a.txt'));
      expect(readFileSync(local, 'utf8')).to.equal(LONG);
      await getFs('fs-temp').rm(local);
    });

    it('metadata', async () => {
      // exiftool is not installed everywhere, so the analyzer itself is replaced.
      sinon.stub(DI.resolve(FileInfoService), 'getInfo').resolves({ FileSize: 7 });
      expect(await reads(() => drive().metadata('dir/a.txt'))).to.deep.equal({ FileSize: 7 });
    });

    it('zip and unzip through fs-temp', async () => {
      const zip = await reads(() => drive().zip(['dir/b.txt']));
      world.alice.addFile('b.zip', readFileSync(zip.asFilePath()));
      await zip.unlink();
      const dir = await reads(() => drive().unzip('b.zip'));
      expect(existsSync(dir)).to.equal(true);
      await getFs('fs-temp').rm(dir);
    });
  });

  describe('changing asks for Files.ReadWrite', () => {
    const writes = <T>(op: () => Promise<T>) => check('Files.ReadWrite', op);

    it('write, in one PUT and through an upload session', async () => {
      await writes(() => drive().write('small.txt', 'x'));
      await writes(() => drive().write('large.txt', LONG));
      expect([world.alice.content('small.txt'), world.alice.content('large.txt')]).to.deep.equal(['x', LONG]);
      expect(world.alice.sessionUploads()).to.have.length(1);
    });

    it('upload', async () => {
      writeFileSync(join(SANDBOX, 'local.txt'), LONG);
      await writes(() => drive().upload(join(SANDBOX, 'local.txt'), 'up.txt'));
      expect(world.alice.content('up.txt')).to.equal(LONG);
    });

    it('writeStream', async () => {
      await writes(async () => {
        const stream = await drive().writeStream('s.txt');
        stream.end(LONG);
        await once(stream, 'close');
      });
      expect(world.alice.content('s.txt')).to.equal(LONG);
    });

    it('append', async () => {
      world.alice.addFile('log.txt', 'one');
      await writes(() => drive().append('log.txt', ' two'));
      expect(world.alice.content('log.txt')).to.equal('one two');
    });

    it('mkdir', async () => {
      await writes(() => drive().mkdir('a/b'));
      expect(world.alice.items.get('a/b')?.folder).to.equal(true);
    });

    it('rm', async () => {
      world.alice.addFile('old.txt', 'x');
      await writes(() => drive().rm('old.txt'));
      expect(world.alice.items.has('old.txt')).to.equal(false);
    });

    it('copy', async () => {
      world.alice.addFile('a.txt', 'x');
      await writes(() => drive().copy('a.txt', 'dir/b.txt'));
      expect(world.alice.content('dir/b.txt')).to.equal('x');
    });

    for (const op of ['move', 'rename'] as const) {
      it(op, async () => {
        world.alice.addFile('a.txt', 'x');
        await writes(() => drive()[op]('a.txt', 'dir/b.txt'));
        expect([world.alice.content('a.txt'), world.alice.content('dir/b.txt')]).to.deep.equal([undefined, 'x']);
      });
    }
  });

  it('reports ScopedPaths, also through a wrapper', () => {
    expect([drive().ScopedPaths, getFs('wrapped').ScopedPaths, getFs('app-drive').ScopedPaths]).to.deep.equal([true, true, false]);
  });
});
