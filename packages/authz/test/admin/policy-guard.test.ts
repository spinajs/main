import * as chai from 'chai';
import 'mocha';
import { userPrincipal } from '@spinajs/authz-testing';
import { AuthzAdminFailure, AuthzConfigError, AuthzWriteHandler, GLOBAL, PolicyWriteGuard, PolicyWriteRefused } from '@spinajs/authz';
import type { AdminContext, AuthzAdminError, AuthzCommand, AuthzCommandResult, AuthzEvent, Permission, PolicyWriteNote, PolicyWriteVerdict, ResourceRef } from '@spinajs/authz';
import { adminConfig, adminDomain, installHost, instance, rejection, resetHost, uninstallHost } from './support.js';
import type { AdminDomain } from './support.js';

const expect = chai.expect;
const alice = userPrincipal('alice');
const mallory = userPrincipal('mallory');

class PolicyHandler extends AuthzWriteHandler {
  readonly kinds = ['policy.put', 'rule.put'] as const;
  applied = 0;
  async validate(): Promise<void> {}
  permission(): { permission: Permission; resource: ResourceRef } {
    return { permission: 'app:settings.manage', resource: { type: 'project', id: 'p1' } };
  }
  async apply(): Promise<{ affected: number; tags: readonly string[]; events: readonly AuthzEvent[] }> {
    this.applied++;
    return { affected: 1, tags: ['policy:changed'], events: [] };
  }
}

/** Judges batches that hold a policy, refuses one whose id starts with "bad", and reports rule writes as not checked. */
class RecordingWriteGuard extends PolicyWriteGuard {
  readonly batches: string[][] = [];
  /** Runs once the guard has pinned; a test commits another batch here. */
  afterPin: (() => Promise<void>) | undefined;

  async checkBatch(commands: readonly AuthzCommand[], _ctx: AdminContext, pin: () => Promise<void>): Promise<PolicyWriteVerdict> {
    this.batches.push(commands.map((c) => c.kind));
    const notes: PolicyWriteNote[] = commands.flatMap((c, index) => (c.kind === 'rule.put' ? [{ index, text: 'not checked: rule writes' }] : []));
    const policies = commands.flatMap((c, index) => (c.kind === 'policy.put' ? [{ index, id: c.policy.id }] : []));
    if (policies.length === 0) return { judged: false, notes };
    await pin();
    await this.afterPin?.();
    const bad = policies.find((p) => p.id.startsWith('bad'));
    if (bad !== undefined) throw new PolicyWriteRefused(bad.index, 'AZV001', 'never(public, doc:read) violated: principal user:u1 gets doc:read allow on doc:d1', undefined, { assertion: 'never(public, doc:read)', counterexample: { principal: { type: 'user', id: 'u1' } } });
    return { judged: true, notes: [...notes, { text: 'not decided before or after this write: isolated(org)' }] };
  }
}

/** Claims a verdict without pinning the version it judged. */
class UnpinnedGuard extends PolicyWriteGuard {
  async checkBatch(): Promise<PolicyWriteVerdict> {
    return { judged: true, notes: [] };
  }
}

/** Judges nothing and leaves one note on the batch. */
class NotingGuard extends PolicyWriteGuard {
  asked = 0;
  async checkBatch(): Promise<PolicyWriteVerdict> {
    this.asked++;
    return { judged: false, notes: [{ text: 'first guard: nothing to say' }] };
  }
}

/** Pins twice for one batch, as two guards of one domain would. */
class TwicePinningGuard extends PolicyWriteGuard {
  async checkBatch(_commands: readonly AuthzCommand[], _ctx: AdminContext, pin: () => Promise<void>): Promise<PolicyWriteVerdict> {
    await pin();
    await pin();
    return { judged: true, notes: [] };
  }
}

const putPolicy = (id: string): AuthzCommand => ({ kind: 'policy.put', policy: { id, effect: 'permit', permissions: ['doc:read'] } });
const putRule = (id: string): AuthzCommand => ({ kind: 'rule.put', rule: { id, kind: 'cap', scope: GLOBAL } });

function failed(r: AuthzCommandResult): AuthzAdminError {
  if (r.ok) throw new Error(`expected a failed result, got ${JSON.stringify(r)}`);
  return r.error;
}

async function domain(guard: PolicyWriteGuard, handler = new PolicyHandler()): Promise<AdminDomain> {
  return adminDomain('test', {
    register(c) {
      c.register(instance(handler)).as(AuthzWriteHandler);
      c.register(instance(guard)).as(PolicyWriteGuard);
    },
  });
}

describe('PolicyWriteGuard', function () {
  this.timeout(10000);
  before(async () => installHost());
  after(async () => uninstallHost());
  beforeEach(async () => {
    await resetHost();
    adminConfig();
  });

  it('sees the whole batch once, and its notes land on the results they are about', async () => {
    const guard = new RecordingWriteGuard();
    const d = await domain(guard);
    expect(await d.admin.execute(alice, [putPolicy('a'), putRule('r')])).to.deep.equal([
      { ok: true, kind: 'policy.put', affected: 1, notes: ['not decided before or after this write: isolated(org)'] },
      { ok: true, kind: 'rule.put', affected: 1, notes: ['not checked: rule writes'] },
    ]);
    expect(guard.batches).to.deep.equal([['policy.put', 'rule.put']]);
  });

  it('is not asked about a batch the actor may not write', async () => {
    const guard = new RecordingWriteGuard();
    const d = await domain(guard);
    expect(failed((await d.admin.execute(mallory, [putPolicy('bad1')]))[0]).code).to.equal('forbidden');
    expect(guard.batches).to.deep.equal([]);
  });

  it('a refusal fails the batch at the named command with its detail, and applies nothing', async () => {
    const handler = new PolicyHandler();
    const d = await domain(new RecordingWriteGuard(), handler);
    const out = await d.admin.execute(alice, [putPolicy('ok'), putPolicy('bad1')]);
    expect(out[0]).to.deep.equal({ ok: true, kind: 'policy.put', affected: 0 });
    expect(failed(out[1])).to.deep.equal({
      code: 'AZV001',
      message: 'never(public, doc:read) violated: principal user:u1 gets doc:read allow on doc:d1',
      detail: { assertion: 'never(public, doc:read)', counterexample: { principal: { type: 'user', id: 'u1' } } },
    });
    expect(handler.applied).to.equal(0);
    expect(d.bus.published).to.deep.equal([]);
    expect(d.backend.version('test')).to.equal(0);
  });

  it('a sugar method throws the refusal as a plain AuthzAdminFailure: the guard error and its detail never leave the batch', async () => {
    const d = await domain(new RecordingWriteGuard());
    const e = await rejection(d.admin.putPolicy(alice, { id: 'bad1', effect: 'permit', permissions: ['doc:read'] }));
    expect(e).to.be.instanceOf(AuthzAdminFailure).and.not.instanceOf(PolicyWriteRefused);
    expect(e).to.include({ code: 'AZV001', message: 'never(public, doc:read) violated: principal user:u1 gets doc:read allow on doc:d1' });
    expect(e).to.not.have.property('detail');
  });

  it('a batch judged on a version that changed before its transaction fails with conflict', async () => {
    const guard = new RecordingWriteGuard();
    const handler = new PolicyHandler();
    const d = await domain(guard, handler);
    guard.afterPin = () => d.backend.transaction('test', async (tx) => void (await d.backend.bumpVersion('test', tx)));
    const out = await d.admin.execute(alice, [putPolicy('a')]);
    expect(failed(out[0]).code).to.equal('conflict');
    expect(handler.applied).to.equal(0);
    expect(d.bus.published).to.deep.equal([]);
    expect(d.backend.version('test')).to.equal(1);
    guard.afterPin = undefined;
    expect((await d.admin.execute(alice, [putPolicy('a')]))[0].ok).to.equal(true);
    expect(handler.applied).to.equal(1);
    expect(d.backend.version('test')).to.equal(2);
  });

  it('a batch that commits while the models refresh fails the judged batch with conflict', async () => {
    const handler = new PolicyHandler();
    const d = await domain(new RecordingWriteGuard(), handler);
    let once = true;
    Object.assign(d.model, {
      refresh: async () => {
        if (!once) return;
        once = false;
        expect((await d.admin.execute(alice, [putRule('during-refresh')]))[0].ok).to.equal(true);
      },
    });
    expect(failed((await d.admin.execute(alice, [putPolicy('a')]))[0]).code).to.equal('conflict');
    expect(handler.applied).to.equal(1);
    expect(d.backend.version('test')).to.equal(1);
  });

  it('asks every registered guard: the notes of all land on the results, and a later guard can refuse', async () => {
    const first = new NotingGuard();
    const d = await adminDomain('test', {
      register(c) {
        c.register(instance(new PolicyHandler())).as(AuthzWriteHandler);
        c.register(instance(first)).as(PolicyWriteGuard);
        c.register(instance(new RecordingWriteGuard())).as(PolicyWriteGuard);
      },
    });
    expect(await d.admin.execute(alice, [putPolicy('a')])).to.deep.equal([{ ok: true, kind: 'policy.put', affected: 1, notes: ['first guard: nothing to say', 'not decided before or after this write: isolated(org)'] }]);
    expect(failed((await d.admin.execute(alice, [putPolicy('bad1')]))[0]).code).to.equal('AZV001');
    expect(first.asked).to.equal(2);
  });

  it('pin() makes every model re-read its stores, once per batch, and only for a batch a guard judges', async () => {
    const d = await domain(new RecordingWriteGuard());
    let refreshed = 0;
    Object.assign(d.model, { refresh: async () => void refreshed++ });
    await d.admin.execute(alice, [putRule('r')]);
    expect(refreshed).to.equal(0);
    await d.admin.execute(alice, [putPolicy('a'), putPolicy('b')]);
    expect(refreshed).to.equal(1);
  });

  it('a second pin() of the same batch reads nothing again', async () => {
    const d = await domain(new TwicePinningGuard());
    let refreshed = 0;
    Object.assign(d.model, { refresh: async () => void refreshed++ });
    expect((await d.admin.execute(alice, [putPolicy('a')]))[0].ok).to.equal(true);
    expect(refreshed).to.equal(1);
  });

  it('a guard that judged without pinning is a configuration error', async () => {
    const d = await domain(new UnpinnedGuard());
    expect(await rejection(d.admin.execute(alice, [putPolicy('a')]))).to.be.instanceOf(AuthzConfigError);
  });

  it('a domain without a guard runs as before', async () => {
    const d = await adminDomain('test', { register: (c) => c.register(PolicyHandler).as(AuthzWriteHandler) });
    expect(await d.admin.execute(alice, [putPolicy('bad1')])).to.deep.equal([{ ok: true, kind: 'policy.put', affected: 1 }]);
  });
});
