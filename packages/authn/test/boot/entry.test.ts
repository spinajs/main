import * as chai from 'chai';
import 'mocha';
import { execFileSync } from 'node:child_process';

const expect = chai.expect;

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
