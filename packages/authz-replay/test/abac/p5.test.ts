import 'mocha';
import { expect } from 'chai';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const PKG_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

// A fresh process: this one imported the /abac subpath already, and a registration is for the whole process.
const REGISTRATION = `
import { HistoryChangeReader } from '@spinajs/replay-orm';
import '@spinajs/authz-abac';
import '@spinajs/authz-replay';
async function answer() {
  try {
    await new HistoryChangeReader().coveredSince('authz_policy');
    return 'read';
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}
const without = await answer();
await import('@spinajs/authz-replay/abac');
console.log(JSON.stringify({ without, with: await answer() }));
process.exit(0);
`;

describe('@spinajs/authz-replay/abac: P5 for authz_policy', function () {
  this.timeout(60_000);

  it('leaves authz_policy untracked until the subpath is imported, so no capture reads for a policy write', () => {
    expect(existsSync(join(PKG_ROOT, 'lib', 'abac', 'index.js'))).to.equal(true);
    // The call blocks this process, so mocha's own timeout cannot end it: the child is killed after 45 s instead.
    const stdout = execFileSync(process.execPath, ['--input-type=module', '-e', REGISTRATION], { cwd: PKG_ROOT, encoding: 'utf8', timeout: 45_000, env: { ...process.env, NODE_DISABLE_COMPILE_CACHE: '1' } });
    const answer: unknown = JSON.parse(stdout.trim().split('\n').at(-1) ?? 'null');
    expect(answer).to.deep.equal({
      without: 'replay-orm: no model is registered for replay under the entity authz_policy; register it with registerReplayState',
      with: 'replay-orm: PolicyRecord has no ORM connection yet (is the ORM booted?)',
    });
  });
});
