import * as chai from 'chai';
import 'mocha';

import { Authorizer } from '../../src/engine/authorizer.js';
import type { AuthorizerOptions } from '../../src/engine/authorizer.js';
import type { AuthzLog } from '../../src/host/log.js';
import type { CheckInput } from '../../src/index.js';
import { FakeAdapter, FakeRow, RecordingAudit, RecordingLog, StaticModel, fakeClock, permit, principal, registryOf } from './fakes.js';
import type { StaticModelOptions } from './fakes.js';

const expect = chai.expect;

const REG = registryOf([{ name: 'doc:read', types: ['doc'] }]);
const alice = principal('user', 'alice');
const input: CheckInput = { principal: alice, permission: 'doc:read', resource: { type: 'doc', id: 'd1' } };

class UnversionedModel extends StaticModel {
  version(): string {
    throw new Error('version store down');
  }
}

class BrokenLog implements Pick<AuthzLog, 'error' | 'warn' | 'debug'> {
  error(): void {
    throw new Error('log sink down');
  }

  warn(): void {
    throw new Error('log sink down');
  }

  debug(): void {
    throw new Error('log sink down');
  }
}

const make = (log: AuthorizerOptions['log'], models: StaticModelOptions[]): Authorizer =>
  new Authorizer({
    domain: 'root',
    models: models.map((options, i) => new UnversionedModel(`m${i}`, options)),
    registry: REG,
    adapters: [new FakeAdapter(['doc'], { rows: [new FakeRow('doc', 'd1')] })],
    clock: fakeClock().clock,
    log,
    audit: new RecordingAudit(),
  });

describe('Authorizer: a logger that throws', () => {
  const cases: [string, StaticModelOptions[], 'warn' | 'error'][] = [
    ["a model's version() throws (logged at warn)", [{ vote: permit() }], 'warn'],
    ['a model throws from evaluate (logged at error)', [{ vote: permit() }, { throws: new Error('model down') }], 'error'],
  ];

  for (const [name, models, level] of cases) {
    it(`does not change the decision when ${name}`, async () => {
      const working = new RecordingLog();
      const expected = await make(working, models).check(input);
      expect(working.at(level)).to.not.be.empty;

      const actual = await make(new BrokenLog(), models).check(input);
      expect(actual).to.deep.equal(expected);
    });
  }
});
