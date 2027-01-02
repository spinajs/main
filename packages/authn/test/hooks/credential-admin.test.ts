import assert from 'node:assert/strict';
import 'mocha';
import { ActionHook, ActionHookFailed, ActionRefused } from '@spinajs/hooks';
import type { ActionName, ActionPattern, AfterContext, BeforeContext } from '@spinajs/hooks';

import { AuthnCredentialAdminService, CredentialAdminRule } from '../../src/index.js';
import type { CredentialAdminAction, CredentialAdminInput, CredentialAdminVerdict, IdentityRef, Principal } from '../../src/index.js';
import { buildCore, useHarnessLog } from '../behaviour/harness.js';
import type { CoreParts } from '../behaviour/harness.js';

const ACTOR = Object.freeze({
  type: 'user',
  id: 'admin-1',
  authenticated: true,
  source: 'session',
  attributes: {},
  ceiling: { roles: ['useradmin'] },
  authn: { method: 'password', strategy: 'local', assurance: 'aal1', mfa: [], authenticatedAt: new Date('2026-10-01T10:00:00Z') },
}) as unknown as Principal;
const TARGET: IdentityRef = { type: 'user', id: 'bob-1' };

class AnsweringRule extends CredentialAdminRule {
  readonly calls: [Principal, IdentityRef, CredentialAdminAction][] = [];
  constructor(private readonly verdict: () => unknown) {
    super();
  }
  async allowed(actor: Principal, target: IdentityRef, action: CredentialAdminAction): Promise<CredentialAdminVerdict> {
    this.calls.push([actor, target, action]);
    return this.verdict() as CredentialAdminVerdict;
  }
}

/** An app hook of the default order: records its phases on `authn.admin.credentials`. */
class Watcher extends ActionHook {
  readonly actions: readonly ActionPattern[] = ['*'];
  readonly seen: string[] = [];
  before(ctx: BeforeContext<ActionName>): void {
    this.seen.push(`before:${ctx.action}`);
  }
  after(ctx: AfterContext<ActionName>): void {
    this.seen.push(`after:${ctx.action}:${JSON.stringify(ctx.output)}`);
  }
}

const input = (action: CredentialAdminAction = 'sessions'): CredentialAdminInput => ({ actor: ACTOR, target: TARGET, action });

async function refusalOf(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
  } catch (e) {
    return e;
  }
  return assert.fail('expected a refusal');
}

describe('AuthnCredentialAdminService', function () {
  this.timeout(30000);

  useHarnessLog();

  const allow = () => new AnsweringRule(() => ({ ok: true }));
  let parts: CoreParts | undefined;

  afterEach(async () => {
    await parts?.dispose();
    parts = undefined;
  });

  async function service(rules: readonly CredentialAdminRule[], hooks: readonly ActionHook[] = []): Promise<AuthnCredentialAdminService> {
    await parts?.dispose();
    parts = await buildCore({}, { hooks, register: (c) => rules.forEach((rule) => c.register(() => rule).as(CredentialAdminRule)) });
    return parts.child.resolve(AuthnCredentialAdminService);
  }

  it('runs the effect once the rule allowed it, and the after hooks see its answer', async () => {
    const rule = allow();
    const watcher = new Watcher();
    let ran = 0;
    const out = await (await service([rule], [watcher])).run(input('password-reset'), async () => {
      ran++;
      return { revoked: 2 };
    });
    assert.deepEqual(out, { revoked: 2 });
    assert.equal(ran, 1);
    assert.deepEqual(rule.calls, [[ACTOR, TARGET, 'password-reset']]);
    assert.deepEqual(watcher.seen, ['before:authn.admin.credentials', 'after:authn.admin.credentials:{"revoked":2}']);
  });

  it("refuses with the rule's code; no hook sees the action and the effect never runs", async () => {
    for (const code of ['forbidden', 'protected_role', 'escalation', 'not_found']) {
      const watcher = new Watcher();
      let ran = false;
      const err = await refusalOf(
        (await service([new AnsweringRule(() => ({ ok: false, code }))], [watcher])).run(input(), async () => {
          ran = true;
        }),
      );
      assert.ok(err instanceof ActionRefused, code);
      assert.equal(err.action, 'authn.admin.credentials');
      assert.equal(err.code, code);
      assert.equal(ran, false, code);
      assert.deepEqual(watcher.seen, []);
    }
  });

  it('refuses forbidden for any answer but ok: true', async () => {
    let verdict: unknown;
    const svc = await service([new AnsweringRule(() => verdict)]);
    for (verdict of [undefined, null, {}, { ok: 'true' }, { ok: 1 }, { ok: false }, { ok: false, code: 'something' }, { ok: false, code: 'toString' }, 'ok']) {
      const err = await refusalOf(svc.run(input(), async () => ({})));
      assert.ok(err instanceof ActionRefused, JSON.stringify(verdict));
      assert.equal(err.code, 'forbidden', JSON.stringify(verdict));
    }
  });

  it('refuses forbidden without a rule, also when hooks match the action', async () => {
    for (const hooks of [[], [new Watcher()]]) {
      let ran = false;
      const err = await refusalOf(
        (await service([], hooks)).run(input(), async () => {
          ran = true;
        }),
      );
      assert.ok(err instanceof ActionRefused);
      assert.equal(err.action, 'authn.admin.credentials');
      assert.equal(err.code, 'forbidden');
      assert.equal(ran, false);
    }
  });

  it('every registered rule must allow, whatever their order', async () => {
    const refusing = new AnsweringRule(() => ({ ok: false, code: 'protected_role' }));
    for (const rules of [
      [refusing, allow()],
      [allow(), refusing],
    ]) {
      const err = await refusalOf((await service(rules)).run(input(), async () => ({})));
      assert.ok(err instanceof ActionRefused);
      assert.equal(err.code, 'protected_role');
    }
    assert.deepEqual(await (await service([allow(), allow()])).run(input(), async () => ({ revoked: 1 })), { revoked: 1 });
  });

  it('a rule that throws fails the action closed', async () => {
    let ran = false;
    const rule = new AnsweringRule(() => {
      throw new Error('store down');
    });
    const err = await refusalOf(
      (await service([rule])).run(input(), async () => {
        ran = true;
      }),
    );
    assert.ok(err instanceof ActionHookFailed);
    assert.equal(err.action, 'authn.admin.credentials');
    assert.equal(err.hook, 'AnsweringRule');
    assert.equal(ran, false);
  });

  it("a refusal of an action the effect runs is that action's, not this one's", async () => {
    const nested = new ActionRefused('users.delete', 'nope');
    const err = await refusalOf(
      (await service([allow()])).run(input(), async () => {
        throw nested;
      }),
    );
    assert.equal(err, nested);
  });

  it('a rule still registered as an ActionHook stops the boot', async () => {
    class HookRule extends CredentialAdminRule {
      async allowed(): Promise<CredentialAdminVerdict> {
        return { ok: true };
      }
    }
    await assert.rejects(buildCore({}, { register: (c) => c.register(HookRule).as(ActionHook) }), /HookRule declares no valid actions/);
  });

  it('wrong shapes do not compile', () => {
    // @ts-expect-error abstract
    const a = () => void new CredentialAdminRule();
    const rule: CredentialAdminRule = new AnsweringRule(() => ({ ok: true }));
    // @ts-expect-error no such action
    const b = () => rule.allowed(ACTOR, TARGET, 'password-change');
    class NoNotFound extends CredentialAdminRule {
      // @ts-expect-error the refusal codes are the four of the rule
      async allowed(): Promise<{ ok: false; code: 'gone' }> {
        return { ok: false, code: 'gone' };
      }
    }
    assert.equal([a, b, NoNotFound].length, 3);
  });
});
