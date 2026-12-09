import * as chai from 'chai';
import 'mocha';
import { PermissionRegistryImpl } from '@spinajs/authz';
import type { AuthzCommand, IRCompileContext, PendingCommands } from '@spinajs/authz';
import { fakeModelInitContext } from '@spinajs/authz-testing';

import { AbacModel, ConfigPolicyStore, MemoryPolicyStore } from '../src/index.js';

const expect = chai.expect;
const O1 = { type: 'org', id: 'o1' };
const everyone = { intersection: [] };

/** A writable store whose reads would join an open ORM transaction. */
class InTransactionStore extends MemoryPolicyStore {
  inside = false;
  override inTransaction(): boolean {
    return this.inside;
  }
}

/** `all` for everyone, and two denies scoped at org:o1: `freeze` in the writable store, `pinned` in the config. */
async function scoped(): Promise<{ m: AbacModel; registry: PermissionRegistryImpl }> {
  const registry = new PermissionRegistryImpl();
  registry.register([{ name: 'doc:read', types: ['doc'], list: true }], 'test');
  registry.freeze();
  const writable = new MemoryPolicyStore([
    { id: 'all', effect: 'permit', permissions: ['doc:read'], source: 'memory' },
    { id: 'freeze', effect: 'deny', permissions: ['doc:read'], scope: O1, source: 'memory' },
  ]);
  const config = new ConfigPolicyStore([{ id: 'pinned', effect: 'deny', permissions: ['doc:read'], scope: O1, source: 'config' }]);
  const m = new AbacModel({ stores: [writable, config] });
  await m.init(fakeModelInitContext({ permissions: registry }));
  return { m, registry };
}

/** One stored policy: services may read docs. */
async function model(store = new MemoryPolicyStore([{ id: 'ops', effect: 'permit', permissions: ['doc:read'], principalTypes: ['service'], source: 'memory' }])): Promise<{ m: AbacModel; registry: PermissionRegistryImpl; store: MemoryPolicyStore }> {
  const registry = new PermissionRegistryImpl();
  registry.register([{ name: 'doc:read', types: ['doc'], list: true }], 'test');
  registry.freeze();
  const m = new AbacModel({ stores: [store] });
  await m.init(fakeModelInitContext({ permissions: registry }));
  return { m, registry, store };
}

/** A pending batch that records what the model says about each command. */
function pendingOf(commands: readonly AuthzCommand[]): PendingCommands & { readonly seen: string[] } {
  const seen: string[] = [];
  return { commands, seen, applied: (c) => void seen.push(`applied ${c.kind}`), unchecked: (c, what) => void seen.push(`unchecked ${c.kind}: ${what}`) };
}

const ctx = (registry: PermissionRegistryImpl, pending?: PendingCommands): IRCompileContext => ({ config: <T>(_path: string, dflt?: T): T => dflt as T, permissions: registry, stored: 'include', ...(pending === undefined ? {} : { pending }) });
const put: AuthzCommand = { kind: 'policy.put', policy: { id: 'all', effect: 'permit', permissions: ['doc:read'] } };
const forget: AuthzCommand = { kind: 'scope.forget', scope: { type: 'doc', id: 'd1' } };

describe('AbacModel.toIR with pending commands', () => {
  it('compiles a pending policy.put as if it were stored, and says it applied it', async () => {
    const { m, registry } = await model();
    const pending = pendingOf([put]);
    const before = m.toIR(ctx(registry));
    const after = m.toIR(ctx(registry, pending));
    expect(before.types?.doc.permissions).to.deep.equal({ abac_permit_doc_read: { caveat: 'abac_ops', of: { intersection: [] } } });
    expect(after.types?.doc.permissions).to.deep.equal({ abac_permit_doc_read: { union: [{ caveat: 'abac_ops', of: { intersection: [] } }, { intersection: [] }] } });
    expect(pending.seen).to.deep.equal(['applied policy.put']);
  });

  it('drops a policy a pending policy.delete removes, applies a scope.forget that finds nothing, and leaves other kinds alone', async () => {
    const { m, registry } = await model();
    const pending = pendingOf([{ kind: 'policy.delete', id: 'ops' }, forget, { kind: 'scope.setAttributes', scope: { type: 'doc', id: 'd1' }, patch: { tier: 'gold' } }]);
    expect(m.toIR(ctx(registry, pending)).types).to.deep.equal({});
    expect(pending.seen).to.deep.equal(['applied policy.delete', 'applied scope.forget']);
  });

  it('drops the stored policies at the node of a pending scope.forget, keeps a config policy there, and says what was not checked', async () => {
    const { m, registry } = await scoped();
    const pending = pendingOf([{ kind: 'scope.forget', scope: O1 }]);
    const term = (id: string) => ({ intersection: [everyone, { opaque: `abac scope of policy ${id}` }] });
    expect(m.toIR(ctx(registry)).types?.doc.permissions.abac_deny_doc_read).to.deep.equal({ union: [term('freeze'), term('pinned')] });
    expect(m.toIR(ctx(registry, pending)).types?.doc.permissions.abac_deny_doc_read).to.deep.equal(term('pinned'));
    expect(pending.seen).to.deep.equal(['applied scope.forget', 'unchecked scope.forget: policy scope and expiry']);
  });

  it('a pending scope.forget also drops a policy an earlier command of the batch put at the node', async () => {
    const { m, registry } = await model();
    const pending = pendingOf([{ kind: 'policy.put', policy: { id: 'late', effect: 'deny', permissions: ['doc:read'], scope: O1 } }, { kind: 'scope.forget', scope: O1 }]);
    expect(m.toIR(ctx(registry, pending))).to.deep.equal(m.toIR(ctx(registry)));
    expect(pending.seen).to.deep.equal(['applied policy.put', 'unchecked policy.put: policy scope and expiry', 'applied scope.forget', 'unchecked scope.forget: policy scope and expiry']);
  });

  it('a pending policy.put that changes only the scope leaves the same terms, and says the scope was not checked', async () => {
    const { m, registry } = await scoped();
    const pending = pendingOf([{ kind: 'policy.put', policy: { id: 'freeze', effect: 'deny', permissions: ['doc:read'], scope: { type: 'org', id: 'o2' } } }]);
    const term = (id: string) => ({ intersection: [everyone, { opaque: `abac scope of policy ${id}` }] });
    // The same two terms as before the put; a replaced policy is compiled last.
    expect(m.toIR(ctx(registry, pending)).types?.doc.permissions.abac_deny_doc_read).to.deep.equal({ union: [term('pinned'), term('freeze')] });
    expect(pending.seen).to.deep.equal(['applied policy.put', 'unchecked policy.put: policy scope and expiry']);
  });

  it('a pending policy.put that sets an expiry says the expiry was not checked', async () => {
    const { m, registry } = await model();
    const pending = pendingOf([{ kind: 'policy.put', policy: { id: 'ops', effect: 'permit', permissions: ['doc:read'], principalTypes: ['service'], expiresAt: new Date('2099-01-01T00:00:00.000Z') } }]);
    expect(m.toIR(ctx(registry, pending)).types?.doc.permissions.abac_permit_doc_read).to.deep.equal({ intersection: [{ caveat: 'abac_ops', of: everyone }, { opaque: 'abac expiry of policy ops' }] });
    expect(pending.seen).to.deep.equal(['applied policy.put', 'unchecked policy.put: policy scope and expiry']);
  });

  it('refuses pending commands where stored policy is a placeholder', async () => {
    const { m, registry } = await model();
    expect(() => m.toIR({ ...ctx(registry, pendingOf([put])), stored: 'opaque' })).to.throw("pending commands need stored: 'include'");
  });

  it('refresh() re-reads the stores', async () => {
    const { m, registry, store } = await model();
    store.put({ id: 'late', effect: 'permit', permissions: ['doc:read'], source: 'memory' });
    expect(m.toIR(ctx(registry)).types?.doc.permissions.abac_permit_doc_read).to.deep.equal({ caveat: 'abac_ops', of: { intersection: [] } });
    await m.refresh();
    expect(Object.keys(m.toIR(ctx(registry)).caveats ?? {})).to.deep.equal(['abac_ops']);
    expect(m.toIR(ctx(registry)).types?.doc.permissions.abac_permit_doc_read).to.deep.equal({ union: [{ caveat: 'abac_ops', of: { intersection: [] } }, { intersection: [] }] });
  });

  it('refresh() inside an ORM transaction rejects and keeps what was loaded', async () => {
    const store = new InTransactionStore([{ id: 'ops', effect: 'permit', permissions: ['doc:read'], principalTypes: ['service'], source: 'memory' }]);
    const { m, registry } = await model(store);
    store.put({ id: 'late', effect: 'permit', permissions: ['doc:read'], source: 'memory' });
    store.inside = true;
    let error: unknown;
    try {
      await m.refresh();
    } catch (e) {
      error = e;
    }
    expect(error).to.be.instanceOf(Error).with.property('message').that.matches(/refresh\(\) inside an ORM transaction/);
    store.inside = false;
    expect(m.toIR(ctx(registry)).types?.doc.permissions.abac_permit_doc_read).to.deep.equal({ caveat: 'abac_ops', of: { intersection: [] } });
  });
});
