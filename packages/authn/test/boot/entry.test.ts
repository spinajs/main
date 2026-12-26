import * as chai from 'chai';
import 'mocha';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import * as root from '../../src/index.js';
import * as boot from '../../src/service/boot/index.js';

const expect = chai.expect;
const PACKAGE_JSON = join(resolve(dirname(fileURLToPath(import.meta.url)), '..', '..'), 'package.json');

// The configuration has no files and no bootstrapper runs, so the value can only come from the schema.
const FREE_LOGINS_AFTER_IMPORT = `
import { DI } from '@spinajs/di';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
await import('@spinajs/authn');
class NoFiles extends FrameworkConfiguration {
  loadSources() { this.Sources = []; }
}
DI.register(NoFiles).as(Configuration);
console.log(JSON.stringify((await DI.resolve(Configuration)).get('authn.throttle.login.account.free') ?? null));
`;

describe('the @spinajs/authn root entry', () => {
  it('gives authn.* its defaults when it is the only package imported', function () {
    this.timeout(30000);
    const stdout = execFileSync(process.execPath, ['--input-type=module', '-e', FREE_LOGINS_AFTER_IMPORT], { encoding: 'utf8' });
    expect(JSON.parse(stdout.trim().split('\n').at(-1) ?? 'null')).to.eq(5);
  });
});

describe('the @spinajs/authn/boot entry', () => {
  it('holds the boot checks and helpers', () => {
    expect(Object.keys(boot)).to.include.members(['checkAuthnConfig', 'checkAuthnSecrets', 'authnSecretFindings', 'secretStoringSteps', 'safeMessage', 'authnAppEnv', 'authnEnvFellBack', 'AUTHN_ENV_FALLBACK_WARNING', 'AUTHN_PUBLIC_COOKIE_SECRET']);
  });

  it('is not re-exported from the root entry, which keeps the schema bootstrapper', () => {
    expect(Object.keys(root).filter((name) => name in boot)).to.deep.eq([]);
    expect(root).to.have.property('AuthnConfigBootstrapper');
  });

  it('is a package subpath', () => {
    const exports = (JSON.parse(readFileSync(PACKAGE_JSON, 'utf8')) as { exports: Record<string, Record<string, string>> }).exports;
    expect(exports['./boot']).to.deep.eq({ types: './lib/service/boot/index.d.ts', import: './lib/service/boot/index.js' });
  });
});
