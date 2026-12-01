import 'mocha';
import { expect } from 'chai';
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DI } from '@spinajs/di';
import { InvalidOperation } from '@spinajs/exceptions';
import { Log } from '@spinajs/log-common';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';

import { SilentLog } from './common.js';
import { FsMiddleware, ReadOnlyFsGuard, fsService, getFs } from '../src/index.js';
import type { fs } from '../src/index.js';

const root = join(tmpdir(), `spinajs-fs-read-only-${process.pid}`);

async function rejection(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (err) {
    return err;
  }
  throw new Error('expected a rejection');
}

function boot(providers: Array<Record<string, unknown>>): Promise<TestApp> {
  return createTestApp({
    config: { fs: { defaultProvider: 'raw', providers } },
    register: (container) => container.register(SilentLog).as(Log),
    resolve: [fsService],
  });
}

const WRITES: Record<string, (f: fs) => Promise<unknown>> = {
  write: (f) => f.write('new.txt', 'x'),
  append: (f) => f.append('a.txt', 'x'),
  upload: (f) => f.upload(join(root, 'local.txt'), 'up.txt'),
  writeStream: (f) => f.writeStream('ws.txt'),
  mkdir: (f) => f.mkdir('dir'),
  rm: (f) => f.rm('a.txt'),
  rename: (f) => f.rename('a.txt', 'b.txt'),
  move: (f) => f.move('a.txt', 'moved.txt'),
  moveOut: (f) => f.move('a.txt', 'moved.txt', getFs('other')),
  copyWithin: (f) => f.copy('a.txt', 'copy.txt'),
  zipHere: (f) => f.zip('a.txt'),
  zipIntoItself: (f) => f.zip('a.txt', f, 'x.zip'),
  unzipHere: (f) => f.unzip('a.zip'),
};

async function withoutGuard(run: () => Promise<unknown>): Promise<unknown> {
  DI.unregister(ReadOnlyFsGuard);
  DI.uncache(Array.ofType(FsMiddleware));
  try {
    return await run();
  } finally {
    DI.register(ReadOnlyFsGuard).as(FsMiddleware);
    DI.uncache(Array.ofType(FsMiddleware));
  }
}

describe('fsReadOnly', function () {
  this.timeout(15000);
  let app: TestApp | undefined;

  const providers = [
    { service: 'fsNative', name: 'raw', basePath: join(root, 'raw') },
    { service: 'fsReadOnly', name: 'ro', provider: 'raw' },
    { service: 'fsNative', name: 'other', basePath: join(root, 'other') },
  ];

  beforeEach(async () => {
    mkdirSync(join(root, 'raw'), { recursive: true });
    mkdirSync(join(root, 'other'), { recursive: true });
    app = await boot(providers);
  });

  afterEach(async () => {
    await app?.dispose();
    app = undefined;
    rmSync(root, { recursive: true, force: true });
  });

  it('reads through to the backend and reports ReadOnly', async () => {
    await getFs('raw').write('a.txt', 'one');
    const ro = getFs('ro');
    expect(await ro.read('a.txt', 'utf-8')).to.equal('one');
    expect(await ro.list('')).to.deep.equal(['a.txt']);
    expect((await ro.stat('a.txt')).IsFile).to.equal(true);
    expect([ro.ReadOnly, getFs('raw').ReadOnly]).to.deep.equal([true, false]);
  });

  for (const guarded of [true, false]) {
    for (const [name, run] of Object.entries(WRITES)) {
      it(`refuses ${name} and leaves the backend as it was${guarded ? '' : ', also without the guard'}`, async () => {
        await getFs('raw').write('a.txt', 'one');
        await getFs('raw').zip('a.txt', getFs('raw'), 'a.zip');
        writeFileSync(join(root, 'local.txt'), 'local');
        const before = readdirSync(join(root, 'raw')).sort();
        const call = () => run(getFs('ro'));

        const err = await rejection(guarded ? call : () => withoutGuard(call));

        expect(err).to.be.instanceOf(InvalidOperation);
        expect((err as Error).message).to.match(/^fs ro is read-only: \w+ refused$/);
        expect(readdirSync(join(root, 'raw')).sort()).to.deep.equal(before);
        expect(readFileSync(join(root, 'raw', 'a.txt'), 'utf-8')).to.equal('one');
      });
    }
  }

  it('copies, zips and unzips out to another provider', async () => {
    await getFs('raw').write('a.txt', 'one');
    await getFs('raw').zip('a.txt', getFs('raw'), 'a.zip');
    await getFs('ro').copy('a.txt', 'a.txt', getFs('other'));
    await getFs('ro').zip('a.txt', getFs('other'), 'a.zip');
    await getFs('ro').unzip('a.zip', 'out', getFs('other'));
    expect((await getFs('other').list('')).sort()).to.deep.equal(['a.txt', 'a.zip', 'out']);
    expect(readFileSync(join(root, 'other', 'out', 'a.txt'), 'utf-8')).to.equal('one');
  });

  it('refuses another provider that copies, moves, zips or unzips into it, before any IO', async () => {
    await getFs('other').write('b.txt', 'two');
    await getFs('other').zip('b.txt', getFs('other'), 'b.zip');
    const ro = getFs('ro');
    const cases: Array<[string, () => Promise<unknown>]> = [
      ['copy', () => getFs('other').copy('b.txt', 'b.txt', ro)],
      ['move', () => getFs('other').move('b.txt', 'b.txt', ro)],
      ['zip', () => getFs('other').zip('b.txt', ro, 'b.zip')],
      ['unzip', () => getFs('other').unzip('b.zip', 'out', ro)],
    ];

    for (const [action, run] of cases) {
      const err = await rejection(run);
      expect(err).to.be.instanceOf(InvalidOperation);
      expect((err as Error).message).to.equal(`fs ro is read-only: ${action} refused`);
    }
    expect(readdirSync(join(root, 'raw'))).to.deep.equal([]);
    expect(await getFs('other').exists('b.txt')).to.equal(true);
  });

  it('leaves the backend writable by its own name after a refusal', async () => {
    expect(await rejection(() => getFs('ro').write('a.txt', 'x'))).to.be.instanceOf(InvalidOperation);

    await getFs('raw').write('a.txt', 'one');

    expect(await getFs('ro').read('a.txt', 'utf-8')).to.equal('one');
  });
});
