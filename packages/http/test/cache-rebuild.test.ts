import 'mocha';
import { expect } from 'chai';
import { ClassInfo } from '@spinajs/di';
import { DefaultControllerCache } from '../src/cache.js';
import type { BaseController } from '../src/base-controller.js';

const noopLog = {
  trace: () => {},
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
  fatal: () => {},
  security: () => {},
  success: () => {},
};

interface IFakeFsCall {
  op: string;
  args: unknown[];
}

function makeCache(existing: boolean, entries: string[] = ['0.0.1_deadbeef', 'doc_0.0.1_deadbeef']) {
  const calls: IFakeFsCall[] = [];
  const cache = new DefaultControllerCache();

  Object.defineProperty(cache, 'Log', { value: noopLog });
  Object.defineProperty(cache, 'Hasher', { value: { hash: async () => 'deadbeef', hashData: async () => 'deadbeef' } });
  Object.defineProperty(cache, 'CacheFS', {
    value: {
      exists: async (...args: unknown[]) => {
        calls.push({ op: 'exists', args });
        return existing;
      },
      write: async (...args: unknown[]) => {
        calls.push({ op: 'write', args });
      },
      read: async () => Buffer.from('{}'),
      list: async () => entries,
      dirExists: async () => true,
      rm: async (...args: unknown[]) => {
        calls.push({ op: 'rm', args });
      },
      resolvePath: () => '',
    },
  });

  return { cache, calls };
}

/** Stands in for the class name hash in entry names. */
const NAME = '0123456789abcdef';

/** The version prefix the instance keys under, read back off a generated key. */
async function versionOf(cache: DefaultControllerCache, calls: IFakeFsCall[]) {
  await cache.getCache(controllerInfo());
  const key = calls.filter((c) => c.op === 'write').map((w) => w.args[0] as string)[0];

  return key.replace(/_deadbeef_[0-9a-f]{16}$/, '');
}

function controllerInfo(): ClassInfo<BaseController> {
  // Real on-disk source so extractAll has something to parse; class name does
  // not need to match — extraction then yields empty maps, which is fine for
  // exercising the write logic.
  return Object.assign(new ClassInfo<BaseController>(), {
    name: 'SomeController',
    file: new URL('./cache-rebuild.test.ts', import.meta.url).pathname.replace(/^\/(\w:)/, '$1'),
  });
}

describe('DefaultControllerCache keying', function () {
  // The first parse of a real source file is slow on a cold start.
  this.timeout(10000);

  it('does not regenerate when the entry already exists', async () => {
    const { cache, calls } = makeCache(true);
    await cache.getCache(controllerInfo());

    expect(calls.filter((c) => c.op === 'write')).to.have.lengthOf(0);
  });

  it('generates both entries when they are missing', async () => {
    const { cache, calls } = makeCache(false);
    await cache.getCache(controllerInfo());

    expect(calls.filter((c) => c.op === 'write')).to.have.lengthOf(2);
  });

  it('prefixes every key with the package version, so a new package build misses old entries', async () => {
    // The extractor's own code lives in this package, so its version is what says "the way we read
    // controllers may have changed". Without the prefix, adding `classTags` support left every
    // entry under its old key and the new extractor was handed the document written before it -
    // tags missing, nothing ever re-parsing.
    const { cache, calls } = makeCache(false);
    await cache.getCache(controllerInfo());

    const keys = calls.filter((c) => c.op === 'write').map((w) => w.args[0] as string);
    const paramKey = keys.find((k) => !k.startsWith('doc_'));

    // A real version, not the `unknown` fallback - the package must expose ./package.json for the
    // lookup to resolve, and the source hash is carried untouched alongside it, then the class name hash.
    expect(paramKey).to.match(/^\d+\.\d+\.\d+[^_]*_deadbeef_[0-9a-f]{16}$/);
    expect(keys).to.include(`doc_${paramKey}`);
  });

  it('clear() removes every entry whatever version wrote it, and nothing else', async () => {
    // Entries without a class name hash were written before it became part of the key.
    const ours = [`0.0.1_deadbeef_${NAME}`, `doc_0.0.1_deadbeef_${NAME}`, '9.9.9_cafe_fedcba9876543210', '0.0.1_deadbeef', 'doc_0.0.1_deadbeef'];
    const { cache, calls } = makeCache(true, [...ours, 'notes.txt', 'subdir', 'some_dir.bak', 'tmp_1_old', '0.0.1_deadbeef_SomeController']);
    await cache.clear();

    const removed = calls.filter((c) => c.op === 'rm').map((c) => c.args[0]);
    expect(removed).to.deep.equal(ours);
  });

  it('drops entries left by other versions on startup, keeping its own', async () => {
    // Upgrading the package would otherwise leave a full set of entries behind for every version
    // ever installed, none of which anything looks up again.
    const probe = makeCache(false);
    const version = await versionOf(probe.cache, probe.calls);

    const mine = [`${version}_deadbeef_${NAME}`, `doc_${version}_deadbeef_${NAME}`];
    const theirs = [`0.0.1_deadbeef_${NAME}`, `doc_0.0.1_deadbeef_${NAME}`, '0.0.1_deadbeef', 'doc_0.0.1_deadbeef'];
    const foreign = ['notes.txt', 'subdir'];
    const { cache, calls } = makeCache(true, [...mine, ...theirs, ...foreign]);

    await (cache as unknown as { dropStaleEntries(): Promise<void> }).dropStaleEntries();

    // Only other versions' entries: this version's are still wanted, and the rest is not ours.
    const removed = calls.filter((c) => c.op === 'rm').map((c) => c.args[0]);
    expect(removed).to.deep.equal(theirs);
  });
});
