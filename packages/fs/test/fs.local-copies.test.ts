/* eslint-disable security/detect-non-literal-fs-filename */
import 'mocha';
import { expect } from 'chai';
import sinon from 'sinon';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { fsNative, withLocalCopies } from '../src/index.js';
import type { IFsLocalOptions } from '../src/index.js';

/** Copies a file into `temp` on download, as the remote providers do. */
class RemoteFs extends fsNative<IFsLocalOptions> {
  constructor(
    options: IFsLocalOptions,
    private readonly temp: fsNative<IFsLocalOptions>,
  ) {
    super(options);
  }

  protected async doDownload(path: string): Promise<string> {
    const local = this.temp.tmppath();
    await this.temp.write(local, await this.read(path));
    return local;
  }
}

describe('withLocalCopies', () => {
  let sandbox: string;
  let remote: RemoteFs;
  let temp: fsNative<IFsLocalOptions>;

  const failure = (work: Promise<unknown>) =>
    work.then(
      () => undefined,
      (err: unknown) => err,
    );

  beforeEach(async () => {
    sandbox = await mkdtemp(join(tmpdir(), 'fs-local-copies-'));
    const root = new fsNative({ name: 'root', basePath: sandbox });
    await root.mkdir('remote');
    await root.mkdir('temp');
    temp = new fsNative({ name: 'temp', basePath: join(sandbox, 'temp') });
    remote = new RemoteFs({ name: 'remote', basePath: join(sandbox, 'remote') }, temp);
    await remote.write('a.txt', 'first');
    await remote.write('b.txt', 'second');
  });

  afterEach(async () => {
    await rm(sandbox, { recursive: true, force: true });
  });

  it('hands over the copies in the order of the paths, then deletes them', async () => {
    const content = await withLocalCopies(remote, temp, ['b.txt', 'a.txt'], (locals) => Promise.all(locals.map((local) => temp.read(local, 'utf-8'))));

    expect(content).to.deep.equal(['second', 'first']);
    expect(await readdir(join(sandbox, 'temp'))).to.deep.equal([]);
    expect(await readdir(join(sandbox, 'remote'))).to.have.members(['a.txt', 'b.txt']);
  });

  it('deletes the copies when the work fails', async () => {
    const broken = new Error('broken');

    expect(await failure(withLocalCopies(remote, temp, ['a.txt', 'b.txt'], () => Promise.reject(broken)))).to.equal(broken);
    expect(await readdir(join(sandbox, 'temp'))).to.deep.equal([]);
  });

  it('deletes the copies it has when a later download fails, and does not start the work', async () => {
    let started = false;
    const err = await failure(
      withLocalCopies(remote, temp, ['a.txt', 'missing.txt'], () => {
        started = true;
        return Promise.resolve();
      }),
    );

    expect(err).to.be.instanceOf(Error);
    expect(started).to.equal(false);
    expect(await readdir(join(sandbox, 'temp'))).to.deep.equal([]);
  });

  it('keeps the result, or the error of the work, when a copy cannot be deleted', async () => {
    const broken = new Error('broken');
    sinon.stub(temp, 'rm').rejects(new Error('locked'));

    expect(await withLocalCopies(remote, temp, ['a.txt'], () => Promise.resolve('done'))).to.equal('done');
    expect(await failure(withLocalCopies(remote, temp, ['a.txt'], () => Promise.reject(broken)))).to.equal(broken);
  });
});
