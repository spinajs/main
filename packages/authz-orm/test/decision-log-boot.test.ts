import { expect } from 'chai';
import 'mocha';

import { freshProcess } from './support/fresh-process.js';

const ID = '0192f0c4-7a10-7c3e-9b2a-1f2e3d4c5b6a';

describe('authz-orm DbDecisionLog in a process that has not resolved the Orm', function () {
  this.timeout(120_000);

  it('writes the first batch', async () => {
    const record = { id: ID, at: '2026-11-04T10:00:00.000Z', domain: 'root', principal: 'user:alice', permission: 'doc:read', resource: { type: 'doc', id: 'd1' }, allowed: false, cached: false, policyHash: 'unknown', modelVersions: {}, inputsHash: 'a'.repeat(64) };
    const result = await freshProcess({
      migrate: true,
      imports: ["import { DbDecisionLog, readDecisionRecord } from '@spinajs/authz-orm/audit';"],
      body: [
        '  const log = await DI.resolve(DbDecisionLog);',
        `  await log.write([${JSON.stringify(record)}]);`,
        '  await DI.resolve(Orm);',
        `  result.logged = (await readDecisionRecord('${ID}'))?.record.resource;`,
      ],
    });
    expect(result).to.deep.equal({ logged: { type: 'doc', id: 'd1' } });
  });
});
