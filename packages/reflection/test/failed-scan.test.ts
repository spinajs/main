import { Configuration } from '@spinajs/configuration-common';
import { DI } from '@spinajs/di';
import { expect } from 'chai';
import 'mocha';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ListFromFiles, ReflectionException, ResolveFromFiles } from './../src/index.js';

let dir: string;

class FailedScanCfg {
  public get(path: string) {
    return path === 'system.dirs.broken' ? [dir] : undefined;
  }
}

const listing = (scan = ListFromFiles) => {
  const target = { found: undefined as unknown as Promise<unknown[]> };
  scan('/**/*.js', 'system.dirs.broken')(target, 'found');
  return target;
};

const failure = (p: Promise<unknown>) =>
  p.then(
    () => undefined,
    (err: Error) => err,
  );

describe('a scan that fails', () => {
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'spinajs-failed-scan-'));
    DI.clearCache();
    DI.register(FailedScanCfg).as(Configuration);
  });

  afterEach(() => {
    DI.unregister(FailedScanCfg);
    DI.clearCache();
    rmSync(dir, { recursive: true, force: true });
  });

  it('names the file that could not be loaded and keeps its error', async () => {
    writeFileSync(join(dir, 'broken.js'), "throw new Error('no such setting');");
    await DI.resolve(Configuration);

    const error = await failure(listing().found);

    expect(error).to.be.instanceOf(ReflectionException);
    expect(error?.message).to.match(/broken\.js.*no such setting/);
    expect((error?.cause as Error).message).to.equal('no such setting');
  });

  it('resolves no class when another file cannot be loaded', async () => {
    writeFileSync(join(dir, 'a.js'), `exports.Started = class Started { constructor() { exports.count = (exports.count ?? 0) + 1; } };`);
    writeFileSync(join(dir, 'b.js'), "throw new Error('no such setting');");
    await DI.resolve(Configuration);

    expect(await failure(listing(ResolveFromFiles).found)).to.be.instanceOf(ReflectionException);

    const { count } = (await DI.__spinajs_require__(join(dir, 'a.js'))) as { count?: number };
    expect(count).to.equal(undefined);
  });

  it('scans again on the next read', async () => {
    const target = listing();
    expect((await failure(target.found))?.message).to.match(/Configuration is not resolved/);

    await DI.resolve(Configuration);

    expect(await target.found).to.eql([]);
  });
});
