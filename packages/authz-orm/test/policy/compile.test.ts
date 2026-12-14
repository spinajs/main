import * as chai from 'chai';
import 'mocha';
import { StaticModel, testHost } from '@spinajs/authz-testing';
import { IRFragmentSource, compilePolicy, policyHash } from '@spinajs/authz-ir';
import type { IRFragment, PolicyService } from '@spinajs/authz-ir';
import { DI } from '@spinajs/di';

import { AccessResource, Owner, compileDomainPolicy, ormToIR } from '../../src/index.js';
import { TestDb } from '../support/db.js';

const expect = chai.expect;

describe('compileDomainPolicy', function () {
  this.timeout(60000);
  let db: TestDb;
  before(async () => {
    db = await TestDb.open();
    await db.define({ name: 'Memo', columns: { author_id: 'TEXT' }, decorate: (c, p) => (AccessResource('memo')(c), Owner()(p, 'author_id')) });
  });
  after(async () => {
    testHost.config().unset(['authz', 'combine']);
    await testHost.resetRoot();
    await db?.close();
  });

  it('adds the ORM relations and the domain combine, and lists models without toIR as opaque', async () => {
    testHost.config().set(['authz', 'combine'], { default: { algorithm: 'permit-overrides' } });
    const service: PolicyService = { models: () => [new StaticModel({ name: 'sm', votes: {} })] };
    const p = await compileDomainPolicy('root', service);
    expect(p.ir.types.memo.relations.owner.source).to.deep.include({ kind: 'column', column: 'author_id' });
    expect(p.ir.combine.default.algorithm).to.equal('permit-overrides');
    expect(p.ir.opaque).to.deep.include({ kind: 'model', name: 'sm' });
    expect(p.hash).to.equal(policyHash(p.ir));
  });

  it('sorts the ORM fragments by model name, so registration order does not change the hash', async () => {
    await db.define({ name: 'Note', columns: { author_id: 'TEXT' }, decorate: (c, p) => (AccessResource('note')(c), Owner()(p, 'author_id')) });
    const combine = { default: { algorithm: 'permit-overrides' } };
    testHost.config().set(['authz', 'combine'], combine);
    const service: PolicyService = { models: () => [] };
    const a = await compileDomainPolicy('root', service);
    const fragments = ormToIR();
    const b = await compilePolicy(service, { combine, extra: [...fragments].reverse(), stored: 'opaque' });
    const c = await compilePolicy(service, { combine, extra: [...fragments].sort((x, y) => (x.model < y.model ? -1 : 1)), stored: 'opaque' });
    expect(a.hash).to.equal(c.hash);
    expect(b.hash).to.equal(c.hash);
  });

  it('keeps the definition of a registered source over an @AccessResource class on the same relation, as adapter models sort first', async () => {
    class MemoOwner extends IRFragmentSource {
      fragment(): IRFragment {
        return { model: 'adapter:memo', types: { memo: { relations: { owner: { allowed: ['user'], source: { kind: 'tuples', store: 'memo-owners' } } }, permissions: {} } } };
      }
    }
    DI.register(MemoOwner).as(IRFragmentSource);
    try {
      const p = await compileDomainPolicy('root', { models: () => [] });
      expect(p.ir.types.memo.relations.owner.source).to.deep.equal({ kind: 'tuples', store: 'memo-owners' });
      expect(p.conflicts.map((c) => c.path)).to.deep.equal(['types.memo.relations.owner']);
    } finally {
      DI.unregister(IRFragmentSource, MemoOwner);
      DI.uncache(Array.ofType(IRFragmentSource));
    }
  });

  it("records authz.principals.companions: 'refuse' in the principal section, and nothing while companions are allowed", async () => {
    const service: PolicyService = { models: () => [] };
    const allowed = await compileDomainPolicy('root', service);
    expect(allowed.ir.principal).to.not.have.property('companions');
    testHost.config().set(['authz', 'principals', 'companions'], 'refuse');
    try {
      const refused = await compileDomainPolicy('root', service);
      expect(refused.ir.principal.companions).to.equal('refuse');
      expect(refused.hash).to.not.equal(allowed.hash);
    } finally {
      testHost.config().unset(['authz', 'principals', 'companions']);
    }
  });

  it('records the companions setting a booted root enforces, which a later configuration change does not reach', async () => {
    const service: PolicyService = { models: () => [] };
    testHost.config().set(['authz', 'principals', 'companions'], 'refuse');
    try {
      await (await testHost.domains()).service('root');
    } finally {
      testHost.config().unset(['authz', 'principals', 'companions']);
    }
    try {
      expect((await compileDomainPolicy('root', service)).ir.principal.companions).to.equal('refuse');
    } finally {
      await testHost.resetRoot();
    }
    expect((await compileDomainPolicy('root', service)).ir.principal).to.not.have.property('companions');
  });

  it('compiles the fixture domain within a loose time bound', async () => {
    const service: PolicyService = { models: () => [new StaticModel({ name: 'sm', votes: {} })] };
    const t = performance.now();
    await compileDomainPolicy('root', service);
    const ms = performance.now() - t;
    expect(ms).to.be.below(500);
  });
});

describe('compileDomainPolicy: fragments of the registered IRFragmentSources', function () {
  this.timeout(60000);
  const service: PolicyService = { models: () => [] };
  const chain = (model: string, via: string): IRFragment => ({ model, types: { shelf: { relations: { parent: { allowed: ['$global'], source: { kind: 'ancestor', via } } }, permissions: {} } } });

  /** A scope chain no model and no `@AccessResource` class declares, as a resource adapter registers one. */
  class ShelfChain extends IRFragmentSource {
    fragment(): IRFragment {
      return chain('adapter:shelf', 'shelf');
    }
  }

  /** The same relation defined otherwise: the merge keeps the first fragment's definition and reports the other. */
  class RivalChain extends IRFragmentSource {
    fragment(): IRFragment {
      return chain('adapter:rival', 'rival');
    }
  }

  /** Another source under ShelfChain's model name, defining the relation otherwise. */
  class TwinChain extends IRFragmentSource {
    fragment(): IRFragment {
      return chain('adapter:shelf', 'twin');
    }
  }

  const register = (...sources: ReadonlyArray<typeof ShelfChain | typeof RivalChain | typeof TwinChain>): void => {
    for (const s of sources) DI.register(s).as(IRFragmentSource);
  };
  const forget = (): void => {
    DI.unregister(IRFragmentSource, ShelfChain);
    DI.unregister(IRFragmentSource, RivalChain);
    DI.unregister(IRFragmentSource, TwinChain);
    DI.uncache(Array.ofType(IRFragmentSource));
  };

  afterEach(forget);

  it('merges the fragment of every registered source into the hashed policy, read at each compile', async () => {
    const without = await compileDomainPolicy('root', service);
    register(ShelfChain);
    const withChain = await compileDomainPolicy('root', service);
    expect(withChain.ir.types.shelf.relations.parent.source).to.deep.equal({ kind: 'ancestor', via: 'shelf' });
    expect(withChain.hash).to.not.equal(without.hash);
    forget();
    expect(Object.keys((await compileDomainPolicy('root', service)).ir.types)).to.not.include('shelf');
  });

  it('orders the sources by model name, so registration order does not change the hash', async () => {
    register(RivalChain, ShelfChain);
    const a = await compileDomainPolicy('root', service);
    forget();
    register(ShelfChain, RivalChain);
    const b = await compileDomainPolicy('root', service);
    expect(a.conflicts.map((c) => c.path)).to.deep.equal(['types.shelf.relations.parent']);
    expect(a.ir.types.shelf.relations.parent.source).to.deep.equal({ kind: 'ancestor', via: 'rival' });
    expect(b.hash).to.equal(a.hash);
  });

  it('orders two sources of one model by their content, so registration order does not change the hash', async () => {
    register(TwinChain, ShelfChain);
    const a = await compileDomainPolicy('root', service);
    forget();
    register(ShelfChain, TwinChain);
    const b = await compileDomainPolicy('root', service);
    expect(b.ir.types.shelf.relations.parent.source).to.deep.equal(a.ir.types.shelf.relations.parent.source);
    expect(b.hash).to.equal(a.hash);
  });
});
