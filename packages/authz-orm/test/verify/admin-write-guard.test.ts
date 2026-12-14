import * as chai from 'chai';
import 'mocha';
import { fileURLToPath } from 'node:url';
import { AuthzConfigError, PolicyWriteRefused } from '@spinajs/authz';
import type { AdminContext, AuthzCommand, IRCompileContext } from '@spinajs/authz';
import type { IRFragment } from '@spinajs/authz-ir';
import { StaticModel, testHost } from '@spinajs/authz-testing';

import { AssertionWriteGuard } from '../../src/index.js';
import type { GuardVerifier } from '../../src/index.js';

const expect = chai.expect;
const assertions = fileURLToPath(new URL('./fixtures/empty.assertions.js', import.meta.url));

type Outcome = Awaited<ReturnType<GuardVerifier['judgePolicyChange']>>;
const PASS: Outcome = { preexisting: [], undecided: [] };

/**
 * A model whose policy the scope commands stand in for: a pending `scope.forget` is applied and, unless it names
 * the scope `same`, opens `doc:read` to everyone; a pending `scope.setAttributes` is policy it cannot compile.
 */
class ScopePolicyModel extends StaticModel {
  compiled = 0;

  constructor() {
    super({ name: 'scopes', votes: {} });
  }

  toIR(ctx: IRCompileContext): IRFragment {
    this.compiled++;
    let open = false;
    for (const c of ctx.pending?.commands ?? []) {
      if (c.kind === 'scope.setAttributes') ctx.pending?.unchecked(c, 'attribute writes');
      if (c.kind !== 'scope.forget') continue;
      ctx.pending?.applied(c);
      open = c.scope.id !== 'same';
    }
    return { model: this.name, types: { doc: { relations: {}, permissions: { readers: open ? { intersection: [] } : { priority: [] } } } }, permissions: { 'doc:read': { type: 'doc', permit: 'readers', source: { origin: 'test' } } } };
  }
}

/** The guard with a stand-in for `@spinajs/authz-verify` that answers `outcome`. */
class StubbedGuard extends AssertionWriteGuard {
  readonly judged: { before: unknown; after: unknown; options: unknown }[] = [];

  constructor(private readonly outcome: Outcome = PASS) {
    super();
  }

  protected override verifier(): Promise<GuardVerifier> {
    return Promise.resolve({
      judgePolicyChange: async (before, after, _set, options) => {
        this.judged.push({ before, after, options });
        return this.outcome;
      },
    });
  }
}

const forget = (id: string): AuthzCommand => ({ kind: 'scope.forget', scope: { type: 'doc', id } });
const attributes: AuthzCommand = { kind: 'scope.setAttributes', scope: { type: 'doc', id: 'd1' }, patch: { tier: 'gold' } };

async function rejected(p: Promise<unknown>): Promise<unknown> {
  return p.then(
    () => undefined,
    (e: unknown) => e,
  );
}

describe('AssertionWriteGuard', function () {
  this.timeout(30000);

  let model: ScopePolicyModel;
  let ctx: AdminContext;
  let pins: number;
  const pin = async (): Promise<void> => void pins++;
  const setting = (key: string, value: unknown): void => testHost.config().set(['authz', 'verify', key], value);

  before(async () => {
    await testHost.installHost();
  });
  after(async () => {
    await testHost.uninstallHost();
  });
  beforeEach(async () => {
    await testHost.resetHost();
    testHost.config().set(['authz', 'domains', 'guarded'], { permissions: { 'doc:read': { types: ['doc'] } }, cache: { maxEntries: 0 } });
    const domains = await testHost.domains();
    model = new ScopePolicyModel();
    testHost.activate(domains.create('guarded', 'root'), 'guarded', model);
    ctx = { domain: 'guarded', now: new Date('2026-11-16T00:00:00.000Z'), authz: await domains.service('guarded') };
    pins = 0;
    setting('guardAdminWrites', true);
    setting('assertions', assertions);
  });

  it('does nothing while authz.verify.guardAdminWrites is off, its default', async () => {
    testHost.config().unset(['authz', 'verify', 'guardAdminWrites']);
    const compiledAtBoot = model.compiled;
    const guard = new StubbedGuard();
    expect(await guard.checkBatch([forget('d1')], ctx, pin)).to.deep.equal({ judged: false, notes: [] });
    expect([model.compiled - compiledAtBoot, pins, guard.judged.length]).to.deep.equal([0, 0, 0]);
  });

  it('a batch no model applies costs one compile: no pin, no verifier, and the notes of what was not checked', async () => {
    const compiledAtBoot = model.compiled;
    const guard = new StubbedGuard();
    expect(await guard.checkBatch([attributes], ctx, pin)).to.deep.equal({ judged: false, notes: [{ index: 0, text: 'not checked: attribute writes' }] });
    expect([model.compiled - compiledAtBoot, pins, guard.judged.length]).to.deep.equal([1, 0, 0]);
  });

  it('a batch that changes no policy needs no verdict, and still commits only on the version it was read at', async () => {
    const guard = new StubbedGuard();
    expect(await guard.checkBatch([forget('same')], ctx, pin)).to.deep.equal({ judged: true, notes: [] });
    expect([pins, guard.judged.length]).to.deep.equal([1, 0]);
  });

  it('judges the policy before and after a batch that changes it, with the configured options', async () => {
    setting('bound', 2);
    setting('timeoutMs', 500);
    const guard = new StubbedGuard({ preexisting: ['implies(a, b)'], undecided: [{ assertion: 'isolated(org)', was: 'unknown' }, { assertion: 'never(public, doc:read)', was: 'holds' }] });
    expect(await guard.checkBatch([attributes, forget('d1')], ctx, pin)).to.deep.equal({
      judged: true,
      notes: [
        { index: 0, text: 'not checked: attribute writes' },
        { text: 'already violated before this write: implies(a, b)' },
        { text: 'not decided before or after this write: isolated(org)' },
        { text: "not decided after this write (authz.verify.onUndecided is 'allow'): never(public, doc:read)" },
      ],
    });
    expect(pins).to.equal(1);
    expect(guard.judged).to.have.length(1);
    expect(guard.judged[0].options).to.deep.equal({ k: 2, onUndecided: 'reject', timeoutMs: 500 });
    expect(JSON.stringify(guard.judged[0].before)).to.contain('"priority":[]');
    expect(JSON.stringify(guard.judged[0].after)).to.contain('"intersection":[]');
  });

  it('a refusal names the first command a model applied and carries the assertion and the counterexample', async () => {
    const counterexample = { principal: { type: 'user', id: 'u1' }, resource: { type: 'doc', id: 'd1' }, tuples: [] };
    const guard = new StubbedGuard({ ...PASS, refusal: { code: 'AZV001', assertion: 'never(public, doc:read)', message: 'never(public, doc:read) violated: principal user:u1 gets doc:read allow on doc:d1', counterexample } });
    const refusal = await rejected(guard.checkBatch([attributes, forget('d1')], ctx, pin));
    expect(refusal).to.be.instanceOf(PolicyWriteRefused);
    expect(refusal).to.deep.include({ index: 1, code: 'AZV001', message: 'never(public, doc:read) violated: principal user:u1 gets doc:read allow on doc:d1' });
    expect(refusal).to.have.property('detail').that.deep.equals({ assertion: 'never(public, doc:read)', counterexample });
  });

  it('a refusal for an assertion no longer decided keeps its code', async () => {
    const guard = new StubbedGuard({ ...PASS, refusal: { code: 'AZV005', assertion: 'never(public, doc:read)', message: 'never(public, doc:read) is not decided after this write' } });
    const refusal = await rejected(guard.checkBatch([forget('d1')], ctx, pin));
    expect(refusal).to.be.instanceOf(PolicyWriteRefused);
    expect(refusal).to.deep.include({ index: 0, code: 'AZV005' });
    expect(refusal).to.have.property('detail').that.deep.equals({ assertion: 'never(public, doc:read)' });
  });

  it('a refusal names the command a model applied on the probe when the compile after pin() applies none', async () => {
    let probes = 0;
    // The model applies a command on the first compile under `pending` only.
    const toIR = model.toIR.bind(model);
    model.toIR = (irCtx: IRCompileContext) => (irCtx.pending !== undefined && probes++ > 0 ? toIR({ ...irCtx, pending: { ...irCtx.pending, applied: () => undefined } }) : toIR(irCtx));
    const guard = new StubbedGuard({ ...PASS, refusal: { code: 'AZV001', assertion: 'never(public, doc:read)', message: 'violated' } });
    const refusal = await rejected(guard.checkBatch([attributes, forget('d1')], ctx, pin));
    expect(refusal).to.be.instanceOf(PolicyWriteRefused);
    expect(refusal).to.deep.include({ index: 1, code: 'AZV001' });
  });

  it('a missing @spinajs/authz-verify is a configuration error, not a pass', async () => {
    class MissingPeerGuard extends AssertionWriteGuard {
      protected override readonly verifyModule = '@spinajs/authz-verify-not-installed';
    }
    const failure = await rejected(new MissingPeerGuard().checkBatch([forget('d1')], ctx, pin));
    expect(failure).to.be.instanceOf(AuthzConfigError);
    expect(failure).to.have.property('message').that.equals('authz.verify.guardAdminWrites is on: install @spinajs/authz-verify');
  });

  it('a missing assertions module is a configuration error, not a pass', async () => {
    setting('assertions', 'no-such-file.js');
    const failure = await rejected(new StubbedGuard().checkBatch([forget('d1')], ctx, pin));
    expect(failure).to.be.instanceOf(AuthzConfigError);
    expect(failure).to.have.property('message').that.contains('authz.verify.assertions');
  });
});
