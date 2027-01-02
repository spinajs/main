import * as chai from 'chai';
import 'mocha';
import { fileURLToPath } from 'node:url';
import type * as Verify from '@spinajs/authz-verify';
import { PolicyWriteGuard } from '@spinajs/authz';
import type { AdminContext, AuthzCommand, AuthzCommandResult, PolicyWriteVerdict } from '@spinajs/authz';
import { AssertionWriteGuard } from '@spinajs/authz-orm';
import type { GuardVerifier } from '@spinajs/authz-orm';
import { testHost, userPrincipal } from '@spinajs/authz-testing';

import { O1, P1, abacDomain, config, installHost, ok, policy, put, resetHost, snapshot, stored, uninstallHost } from './support.js';

const expect = chai.expect;
const alice = userPrincipal('alice');
const assertions = fileURLToPath(new URL('./fixtures/closed-read.assertions.js', import.meta.url));

// Stops compiling when the interface authz-orm declares for itself no longer fits the package.
const conforms = (m: typeof Verify): GuardVerifier => m;

/** The guard with a hook that runs once, right after the batch is pinned: a test commits another batch there. */
class InterleavedGuard extends AssertionWriteGuard {
  afterPin: (() => Promise<void>) | undefined;

  override checkBatch(commands: readonly AuthzCommand[], ctx: AdminContext, pin: () => Promise<void>): Promise<PolicyWriteVerdict> {
    return super.checkBatch(commands, ctx, async () => {
      await pin();
      const run = this.afterPin;
      this.afterPin = undefined;
      await run?.();
    });
  }
}

function failed(r: AuthzCommandResult) {
  if (r.ok) throw new Error(`expected a failed result, got ${JSON.stringify(r)}`);
  return r.error;
}

describe('authz-abac: policy writes under the assertion guard', function () {
  this.timeout(60000);

  before(async () => {
    await installHost();
  });
  after(async () => {
    // A base verdict of the scope.forget test asks for the solver; its threads would keep the process alive.
    const { releaseSolver } = await import('@spinajs/authz-verify');
    await releaseSolver();
    await uninstallHost();
  });
  beforeEach(async () => {
    await resetHost();
    config().set(['authz', 'verify'], { guardAdminWrites: true, assertions });
  });

  it('declares an interface that fits @spinajs/authz-verify', async () => {
    expect(conforms(await import('@spinajs/authz-verify'))).to.have.property('judgePolicyChange');
  });

  it('refuses a policy.put that lets everyone read, with the counterexample, and stores nothing', async () => {
    const d = await abacDomain();
    const [result] = await d.admin.execute(alice, [put(policy('open'))]);
    const error = failed(result);
    expect(error.code).to.equal('AZV001');
    expect(error.message).to.contain('never(public, file:read) violated');
    expect(error.detail).to.deep.include({ assertion: 'never(public, file:read)' });
    expect(error.detail).to.have.nested.property('counterexample.principal.type', 'user');
    expect(await d.store.load()).to.deep.equal([]);
  });

  // With the store empty, file:read is bound by no policy, so never(public, file:read) is unknown (AZV006) before and
  // after a permit of file:edit: the write passes with a note.
  it('lets a policy.put through that keeps the assertion, and stores it', async () => {
    const d = await abacDomain();
    const [result] = await d.admin.execute(alice, [put(policy('editors', { permissions: ['file:edit'] }))]);
    expect(result).to.deep.include({ ok: true, kind: 'policy.put', notes: ['not decided before or after this write: never(public, file:read)'] });
    expect((await d.store.load()).map((p) => p.id)).to.deep.equal(['editors']);
  });

  it('refuses to widen a policy whose id gives the caveat name of another one', async () => {
    const root = { attr: 'principal.id', eq: 'root' };
    const nobody = { all: [root, { attr: 'principal.id', eq: 'admin' }] };
    const d = await abacDomain('test', { policies: [stored('x-1', { permissions: ['file:edit'], principalTypes: ['service'] }), stored('x_1', { when: nobody })] });
    const [result] = await d.admin.execute(alice, [put(policy('x_1', { when: root }))]);
    expect(failed(result).code).to.equal('AZV001');
    expect((await snapshot(d.store)).x_1.when).to.deep.equal(nobody);
  });

  it('a batch that writes a policy back unchanged does not commit over a batch that changed it in between', async () => {
    const guard = new InterleavedGuard();
    const d = await abacDomain('test', { register: (c) => c.register(testHost.instance(guard)).as(PolicyWriteGuard) });
    const unchanged = put(policy('x', { permissions: ['file:edit'] }));
    expect((await d.admin.execute(alice, [unchanged]))[0].ok).to.equal(true);

    // Batch A writes x back as it is. Between its pin and its transaction, batch B changes x and adds y.
    guard.afterPin = async () => {
      const b = await d.admin.execute(alice, [put(policy('x', { permissions: ['file:edit'], reason: 'tightened' })), put(policy('y', { permissions: ['file:edit'] }))]);
      expect(b.map((r) => r.ok)).to.deep.equal([true, true]);
    };
    const [raced] = await d.admin.execute(alice, [unchanged]);
    expect(failed(raced).code).to.equal('conflict');
    const kept = await snapshot(d.store);
    expect([Object.keys(kept).sort(), kept.x.reason]).to.deep.equal([['x', 'y'], 'tightened']);

    // Sent again, A is read against what B left and commits on that version.
    expect((await d.admin.execute(alice, [unchanged]))[0].ok).to.equal(true);
  });

  it('judges a scope.forget by the policies it deletes: forgetting the node of the deny that closes file:read is refused', async () => {
    const d = await abacDomain('test', { policies: [stored('open'), stored('freeze', { effect: 'deny', scope: O1 })] });
    const [result] = await d.admin.execute(alice, [{ kind: 'scope.forget', scope: O1 }]);
    const error = failed(result);
    expect(error.code).to.equal('AZV001');
    expect(error.message).to.contain('never(public, file:read) violated');
    expect(Object.keys(await snapshot(d.store)).sort()).to.deep.equal(['freeze', 'open']);
  });

  it('a policy.put that changes only the scope of a policy is committed with a note: the IR does not show the change', async () => {
    const d = await abacDomain('test', { policies: [stored('edits', { permissions: ['file:edit'], scope: P1 })] });
    const [result] = ok(await d.admin.execute(alice, [put(policy('edits', { permissions: ['file:edit'], scope: O1 }))]));
    expect(result.notes).to.deep.equal(['not checked: policy scope and expiry']);
    expect((await snapshot(d.store)).edits.scope).to.deep.equal(O1);
  });

  it('runs as before with the flag off', async () => {
    config().set(['authz', 'verify'], { guardAdminWrites: false });
    const d = await abacDomain();
    expect((await d.admin.execute(alice, [put(policy('open'))]))[0].ok).to.equal(true);
  });
});
