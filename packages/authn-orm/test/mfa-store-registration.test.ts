import { expect } from 'chai';
import 'mocha';

import { spawnSync } from 'node:child_process';

const OWN = "class OwnStore extends MfaSecretStore {} DI.register(OwnStore).as(MfaSecretStore);";
const SQL = "await import('@spinajs/authn-orm');";

/** The store that a process resolves after it ran `steps`; a registration happens once per process. */
function registered(...steps: string[]): string {
  const body = `import { DI } from '@spinajs/di'; import { MfaSecretStore } from '@spinajs/authn/contracts'; ${steps.join(' ')} console.log('store=' + DI.getRegisteredTypes(MfaSecretStore).at(-1).name);`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', body], { encoding: 'utf8', env: { ...process.env, NODE_OPTIONS: '' } });
  expect(r.status, r.stderr).to.eq(0);
  return /store=(\w+)/.exec(r.stdout)![1];
}

describe('which MfaSecretStore an application gets', function () {
  this.timeout(60000);

  it('keeps its own store, registered before the import of @spinajs/authn-orm', () => {
    expect(registered(OWN, SQL)).to.eq('OwnStore');
  });

  it('takes its own store, registered after the import', () => {
    expect(registered(SQL, OWN)).to.eq('OwnStore');
  });

  it('gets DbMfaStore when it registers none', () => {
    expect(registered(SQL)).to.eq('DbMfaStore');
  });
});
