import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect } from 'chai';
import { importIfInstalled } from '../src/index.js';

const PKG_ROOT = fileURLToPath(new URL('..', import.meta.url));

describe('importIfInstalled', () => {
  const failing = (e: { code?: string; message: string }) => () => Promise.reject(Object.assign(new Error(e.message), e));

  it('answers undefined for a package that is not installed, in plain node', function () {
    // ts-node's loader drops the error code, so the real error is checked against the built package outside it.
    this.timeout(60000);
    const env: NodeJS.ProcessEnv = { ...process.env };
    delete env.NODE_OPTIONS;
    const body = `const { importIfInstalled } = await import('./lib/optional-import.js'); console.log(String(await importIfInstalled('@spinajs/no-such-package', () => import('@spinajs/no-such-package'))));`;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', body], { cwd: PKG_ROOT, encoding: 'utf8', env });
    expect(r.status, r.stderr).to.equal(0);
    expect(r.stdout.trim()).to.equal('undefined');
  });

  it('answers undefined only when the named package itself is missing (ESM and CJS errors)', async () => {
    expect(await importIfInstalled('@x/y', failing({ code: 'ERR_MODULE_NOT_FOUND', message: "Cannot find package '@x/y' imported from /app/a.js" }))).to.equal(undefined);
    expect(await importIfInstalled('@x/y', failing({ code: 'MODULE_NOT_FOUND', message: "Cannot find module '@x/y'\nRequire stack:\n- /app/a.js" }))).to.equal(undefined);
  });

  it('rethrows a missing dependency of the package and any other error', async () => {
    const cases = [
      failing({ code: 'ERR_MODULE_NOT_FOUND', message: "Cannot find package 'dep' imported from /app/node_modules/@x/y/index.js" }),
      failing({ code: 'MODULE_NOT_FOUND', message: "Cannot find module 'dep'\nRequire stack:\n- /app/node_modules/@x/y/index.js" }),
      failing({ code: 'ERR_MODULE_NOT_FOUND', message: "Cannot find package '@x/y-extra' imported from /app/a.js" }),
      failing({ message: 'boom at load' }),
    ];
    for (const load of cases) {
      const err = await importIfInstalled('@x/y', load).then(() => null, (e: Error) => e);
      expect(err).to.be.instanceOf(Error);
    }
  });

  it('answers the module when it loads', async () => {
    const mod = { ok: true };
    expect(await importIfInstalled('@x/y', () => Promise.resolve(mod))).to.equal(mod);
  });
});
