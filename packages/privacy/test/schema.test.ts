import { expect } from 'chai';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import 'mocha';
import { configurationViolations, createTestApp } from '@spinajs/testing';

import { PRIVACY_CONFIGURATION_SCHEMA } from '../src/index.js';

const PKG_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

// The configuration has no files, so the value can only come from the schema.
const VALUE_AFTER_IMPORT = `
import { DI } from '@spinajs/di';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { pathToFileURL } from 'node:url';
await import(pathToFileURL(process.argv[1]).href);
class NoFiles extends FrameworkConfiguration {
  loadSources() { this.Sources = []; }
}
DI.register(NoFiles).as(Configuration);
console.log(JSON.stringify((await DI.resolve(Configuration)).get(process.argv[2]) ?? null));
`;

const SCHEMAS = [PRIVACY_CONFIGURATION_SCHEMA];
const violations = (privacy: unknown) => configurationViolations({ schemas: SCHEMAS, config: { privacy } });

describe('privacy configuration', function () {
  this.timeout(20000);

  it('takes its defaults from the schema', async () => {
    const app = await createTestApp({ schemas: SCHEMAS, config: {}, scope: 'child', bootstrap: false });
    const defaults = app.config.get('privacy');
    await app.dispose();
    expect(defaults).to.deep.eq({ audit: { keep: [], reads: false }, retention: { batch: 500 }, erase: { chunk: 500 } });
  });

  for (const [name, key] of [
    ['service', 'privacy.erase.chunk'],
    ['retention', 'privacy.retention.batch'],
  ] as const) {
    it(`has the default of ${key} when only the file that reads it is loaded`, () => {
      const file = join(PKG_ROOT, 'lib', `${name}.js`);
      const stdout = execFileSync(process.execPath, ['--input-type=module', '-e', VALUE_AFTER_IMPORT, file, key], { cwd: PKG_ROOT, encoding: 'utf8' });
      expect(JSON.parse(stdout.trim().split('\n').at(-1) ?? 'null')).to.equal(500);
    });
  }

  it('takes every documented key', async () => {
    expect(await violations({ audit: { keep: ['security'], reads: true }, retention: { batch: 200 }, erase: { chunk: 100 } })).to.deep.eq([]);
  });

  it('names a misspelt key instead of dropping it', async () => {
    expect(await violations({ audit: { kept: ['security'] } })).to.include('privacy.audit.kept');
    expect(await violations({ erasure: { chunk: 100 } })).to.include('privacy.erasure');
  });

  it('names a batch or chunk below one and a kept trail that is not a name', async () => {
    expect(await violations({ retention: { batch: 0 } })).to.include('privacy.retention.batch');
    expect(await violations({ erase: { chunk: 1.5 } })).to.include('privacy.erase.chunk');
    expect(await violations({ audit: { keep: [''] } })).to.include('privacy.audit.keep.0');
  });
});
