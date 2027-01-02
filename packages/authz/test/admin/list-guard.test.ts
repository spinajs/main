import * as chai from 'chai';
import 'mocha';
import { userPrincipal } from '@spinajs/authz-testing';

import { ActionHook } from '@spinajs/hooks';
import type { FailedContext } from '@spinajs/hooks';
import { AuthzAdminFailure, AuthzConfigError, AuthzWriteHandler, GLOBAL, ListSupportGuard } from '@spinajs/authz';
import type { AdminContext, AuthzCommand, AuthzEvent, Permission, ResourceRef } from '@spinajs/authz';
import { adminConfig, adminDomain, installHost, instance, rejection, resetHost, uninstallHost } from './support.js';
import type { AdminDomain } from './support.js';
import { PatchCommand, hookedAdminDomain } from '../hooks/support.js';

const expect = chai.expect;

const alice = userPrincipal('alice');

class PolicyRuleHandler extends AuthzWriteHandler {
  readonly kinds = ['policy.put', 'rule.put'] as const;

  async validate(): Promise<void> {}

  permission(): { permission: Permission; resource: ResourceRef } {
    return { permission: 'app:settings.manage', resource: { type: 'project', id: 'p1' } };
  }

  async apply(_c: AuthzCommand): Promise<{ affected: number; tags: readonly string[]; events: readonly AuthzEvent[] }> {
    return { affected: 1, tags: ['policy:changed'], events: [] };
  }
}

/** Refuses ids starting with "bad"; `error`, when set, is thrown instead. */
class RecordingGuard extends ListSupportGuard {
  readonly seen: string[] = [];
  error: unknown;

  async checkCommand(c: AuthzCommand, _ctx: AdminContext): Promise<void> {
    this.seen.push(c.kind);
    if (this.error !== undefined) throw this.error;
    const id = c.kind === 'policy.put' ? c.policy.id : c.kind === 'rule.put' ? c.rule.id : '';
    if (id.startsWith('bad')) throw new Error(`${c.kind} ${id} reads resource.status, so doc:read is not list-filterable`);
  }
}

const putPolicy = (id: string): AuthzCommand => ({ kind: 'policy.put', policy: { id, effect: 'permit', permissions: ['doc:read'] } });
const putRule = (id: string): AuthzCommand => ({ kind: 'rule.put', rule: { id, kind: 'cap', scope: GLOBAL } });
const errorOf = (r: unknown) => (r as { error: { code: string; message: string; field?: string } }).error;

async function domain(guard?: RecordingGuard): Promise<AdminDomain> {
  return adminDomain('test', {
    register(c) {
      c.register(PolicyRuleHandler).as(AuthzWriteHandler);
      if (guard) c.register(instance(guard)).as(ListSupportGuard);
    },
  });
}

/** `domain`, with `hooks` on authz.admin.command run by a Hooks runner of the domain's own. */
async function hookedDomain(guard: RecordingGuard, hooks: readonly ActionHook[]): Promise<AdminDomain> {
  return hookedAdminDomain(hooks, {
    register(c) {
      c.register(PolicyRuleHandler).as(AuthzWriteHandler);
      c.register(instance(guard)).as(ListSupportGuard);
    },
  });
}

/** Replaces the command after every other hook. */
class LastWord extends PatchCommand {
  readonly order: number = Number.MAX_SAFE_INTEGER;
}

describe('the list-support check', function () {
  this.timeout(10000);

  before(async () => {
    await installHost();
  });

  after(async () => {
    await uninstallHost();
  });

  beforeEach(async () => {
    await resetHost();
    adminConfig();
  });

  it('judges the command the hooks leave: a good policy a hook makes bad is refused not_list_filterable', async () => {
    const guard = new RecordingGuard();
    const d = await hookedDomain(guard, [new PatchCommand((c: { policy: object }) => ({ ...c, policy: { ...c.policy, id: 'bad-late' } }))]);
    const out = await d.admin.execute(alice, [putPolicy('good')]);
    expect(errorOf(out[0])).to.deep.include({ code: 'not_list_filterable', field: 'policy' });
    expect(guard.seen).to.deep.equal(['policy.put']);
  });

  it('judges a command the last hook replaced, once', async () => {
    const guard = new RecordingGuard();
    const d = await hookedDomain(guard, [new LastWord((c: { policy: object }) => ({ ...c, policy: { ...c.policy, id: 'bad-last' } }))]);
    const out = await d.admin.execute(alice, [putPolicy('good')]);
    expect(errorOf(out[0])).to.deep.include({ code: 'not_list_filterable', field: 'policy' });
    expect(guard.seen).to.deep.equal(['policy.put']);
  });

  it('judges a date the last hook edited in place, and applies the command it judged', async () => {
    const edited = Date.parse('2027-06-01T00:00:00.000Z');
    const expiryOf = (c: AuthzCommand): number | undefined => (c.kind === 'rule.put' && c.rule.expiresAt instanceof Date ? c.rule.expiresAt.getTime() : undefined);
    const judged: [AuthzCommand, number | undefined][] = [];
    const applied: [AuthzCommand, number | undefined][] = [];
    class ExpiryGuard extends ListSupportGuard {
      async checkCommand(c: AuthzCommand): Promise<void> {
        judged.push([c, expiryOf(c)]);
      }
    }
    class RecordingHandler extends PolicyRuleHandler {
      override async apply(c: AuthzCommand): ReturnType<PolicyRuleHandler['apply']> {
        applied.push([c, expiryOf(c)]);
        return super.apply(c);
      }
    }
    const edit = new LastWord((c: { rule: { expiresAt: Date } }) => {
      c.rule.expiresAt.setTime(edited);
      return c;
    });
    const d = await hookedAdminDomain([edit], {
      register(c) {
        c.register(RecordingHandler).as(AuthzWriteHandler);
        c.register(ExpiryGuard).as(ListSupportGuard);
      },
    });
    const rule = { id: 'r1', kind: 'cap', scope: GLOBAL, expiresAt: new Date('2027-01-01T00:00:00.000Z') } as const;
    expect(await d.admin.execute(alice, [{ kind: 'rule.put', rule }])).to.deep.equal([{ ok: true, kind: 'rule.put', affected: 1 }]);
    expect(judged.map(([, at]) => at)).to.deep.equal([edited]);
    expect(applied.map(([, at]) => at)).to.deep.equal([edited]);
    expect(applied[0][0]).to.equal(judged[0][0]);
  });

  it('asks the guards once when no hook changes the command', async () => {
    const guard = new RecordingGuard();
    const d = await hookedDomain(guard, []);
    expect(await d.admin.execute(alice, [putPolicy('good')])).to.deep.equal([{ ok: true, kind: 'policy.put', affected: 1 }]);
    expect(guard.seen).to.deep.equal(['policy.put']);
  });

  it('hands a refusal to the failed part of a hook, not to its after part', async () => {
    const calls: unknown[] = [];
    class Watch extends ActionHook<'authz.admin.command'> {
      readonly actions = ['authz.admin.command'] as const;

      after(): void {
        calls.push('after');
      }

      failed(ctx: FailedContext<'authz.admin.command'>): void {
        calls.push((ctx.error as AuthzAdminFailure).code);
      }
    }
    const d = await hookedDomain(new RecordingGuard(), [new Watch()]);
    const out = await d.admin.execute(alice, [putPolicy('bad1')]);
    expect(errorOf(out[0])).to.deep.include({ code: 'not_list_filterable', field: 'policy' });
    expect(calls).to.deep.equal(['not_list_filterable']);
  });

  it('refuses a policy.put a guard refuses with not_list_filterable', async () => {
    const d = await domain(new RecordingGuard());
    const out = await d.admin.execute(alice, [putPolicy('bad1')]);
    expect(out[0]).to.deep.include({ ok: false, kind: 'policy.put' });
    expect(errorOf(out[0])).to.deep.include({ code: 'not_list_filterable', field: 'policy' });
    expect(errorOf(out[0]).message).to.contain('resource.status');
    expect(d.bus.published).to.deep.equal([]);
  });

  it('refuses a rule.put the same way', async () => {
    const d = await domain(new RecordingGuard());
    const out = await d.admin.execute(alice, [putRule('bad-rule')]);
    expect(errorOf(out[0])).to.deep.include({ code: 'not_list_filterable', field: 'rule' });
  });

  it('lets an accepted policy.put through', async () => {
    const d = await domain(new RecordingGuard());
    expect(await d.admin.execute(alice, [putPolicy('good')])).to.deep.equal([{ ok: true, kind: 'policy.put', affected: 1 }]);
  });

  it('asks the guards about policy.put and rule.put only', async () => {
    const guard = new RecordingGuard();
    const d = await domain(guard);
    await d.admin.execute(alice, [{ kind: 'assignment.grant', subject: { type: 'user', id: 'bob' }, role: 'editor', scope: { type: 'project', id: 'p1' } }, putPolicy('good'), putRule('good')]);
    expect(guard.seen).to.deep.equal(['policy.put', 'rule.put']);
  });

  it('passes an AuthzAdminFailure of a guard through as is', async () => {
    const guard = new RecordingGuard();
    guard.error = new AuthzAdminFailure('conflict', 'busy', 'policy.id');
    const d = await domain(guard);
    expect(errorOf((await d.admin.execute(alice, [putPolicy('good')]))[0])).to.deep.equal({ code: 'conflict', message: 'busy', field: 'policy.id' });
  });

  it('lets an AuthzConfigError of a guard reject the batch', async () => {
    const guard = new RecordingGuard();
    guard.error = new AuthzConfigError('broken guard');
    const d = await domain(guard);
    expect(await rejection(d.admin.execute(alice, [putPolicy('good')]))).to.be.instanceOf(AuthzConfigError);
  });

  it('accepts every policy.put when no guard is registered', async () => {
    const d = await domain();
    expect(await d.admin.execute(alice, [putPolicy('bad1')])).to.deep.equal([{ ok: true, kind: 'policy.put', affected: 1 }]);
  });
});
