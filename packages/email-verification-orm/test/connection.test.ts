import { expect } from 'chai';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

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
console.log(JSON.stringify((await DI.resolve(Configuration)).get('emailVerification.orm.connection') ?? null));
`;

describe('email-verification-orm connection', () => {
  it('has the schema default when only the file that reads it is loaded', function () {
    this.timeout(30000);
    const file = join(PKG_ROOT, 'lib', 'connection.js');
    const stdout = execFileSync(process.execPath, ['--input-type=module', '-e', VALUE_AFTER_IMPORT, file], { cwd: PKG_ROOT, encoding: 'utf8' });
    expect(JSON.parse(stdout.trim().split('\n').at(-1) ?? 'null')).to.equal('email-verification-connection');
  });
});
