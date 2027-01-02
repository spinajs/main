import { expect } from 'chai';
import 'mocha';

import { spawnSync } from 'node:child_process';

const SQL = "await import('@spinajs/authn-orm');";

/** The store that a process resolves for `contract` after it ran `steps`; a registration happens once per process. */
function registered(contract: string, ...steps: string[]): string {
  const body = `import { DI } from '@spinajs/di'; import { ${contract} } from '@spinajs/authn/contracts'; ${steps.join(' ')} console.log('store=' + DI.getRegisteredTypes(${contract}).at(-1).name);`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', body], { encoding: 'utf8', env: { ...process.env, NODE_OPTIONS: '' } });
  expect(r.status, r.stderr).to.eq(0);
  return /store=(\w+)/.exec(r.stdout)![1];
}

for (const [contract, sqlStore] of [
  ['MfaSecretStore', 'DbMfaStore'],
  ['RecoveryCodeStore', 'DbRecoveryCodeStore'],
]) {
  const own = `class OwnStore extends ${contract} {} DI.register(OwnStore).as(${contract});`;

  describe(`which ${contract} an application gets`, function () {
    this.timeout(60000);

    it('keeps its own store, registered before the import of @spinajs/authn-orm', () => {
      expect(registered(contract, own, SQL)).to.eq('OwnStore');
    });

    it('takes its own store, registered after the import', () => {
      expect(registered(contract, SQL, own)).to.eq('OwnStore');
    });

    it(`gets ${sqlStore} when it registers none`, () => {
      expect(registered(contract, SQL)).to.eq(sqlStore);
    });
  });
}
