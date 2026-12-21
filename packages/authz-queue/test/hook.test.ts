import 'mocha';

import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { FALSE, SYSTEM, TRUE, UNATTENDED } from '@spinajs/authz';
import type { AuthzService, CheckInput, Decision, Principal } from '@spinajs/authz';
import { testHost } from '@spinajs/authz-testing';
import { Job, QueueJob, SystemTask, isPermanentJobFailure } from '@spinajs/queue';
import type { IQueueMessage } from '@spinajs/queue';

import { AuthzQueueHook, InitiatorPrincipalFactory, JobAccessDenied, JobWithoutSystemTask, StampedInitiatorPrincipalFactory, reviveCeiling } from '../src/index.js';

const user = (id: string, extra: Partial<Principal> = {}): Principal => ({ type: 'user', id, authenticated: true, source: 'session', attributes: {}, ...extra });

/** The hook over a stand-in AuthzService: `current()` and `runAs()` are all it calls. */
class TestHook extends AuthzQueueHook {
  ambient: Principal = UNATTENDED;
  ranAs: { principal: Principal; reason: string }[] = [];
  checked: CheckInput[] = [];
  warned: unknown[][] = [];
  /** The engine's answer per permission; a permission not listed is denied. */
  grants: Record<string, Partial<Decision>> = {};
  /** What `authz.queue.systemTask` decides; the default refuses. */
  refuses = true;

  protected refusesUndeclared(): boolean {
    return this.refuses;
  }

  protected Log = { warn: (...args: unknown[]) => this.warned.push(args) } as unknown as AuthzQueueHook['Log'];

  protected async service(): Promise<AuthzService> {
    const self = this;
    return {
      current: () => self.ambient,
      runAs: async (principal: Principal, reason: string, fn: () => Promise<unknown>) => {
        self.ranAs.push({ principal, reason });
        return fn();
      },
      check: async (input: CheckInput) => {
        self.checked.push(input);
        const grant = self.grants[input.permission];
        return { allowed: false, residual: FALSE, permission: input.permission, resource: input.resource, reason: { code: 'no_access' }, ...grant } as Decision;
      },
    } as unknown as AuthzService;
  }
}

@Job({ runAs: 'initiator' })
class AsInitiator extends QueueJob {
  async execute() {
    return 1;
  }
}
@Job({ runAs: 'system' })
class AsSystem extends QueueJob {
  async execute() {
    return 1;
  }
}
@Job({ runAs: 'root' as never })
class AsTypo extends QueueJob {
  async execute() {
    return 1;
  }
}
@Job()
class AsNone extends QueueJob {
  async execute() {
    return 1;
  }
}

const messageOf = (cls: new () => QueueJob, initiator?: unknown): IQueueMessage => {
  const m = new cls();
  if (initiator !== undefined) (m as { Initiator?: unknown }).Initiator = initiator;
  return m;
};

const run = async (hook: TestHook, m: IQueueMessage) => {
  await hook.aroundHandle(m, async () => 'done');
  return hook.ranAs[hook.ranAs.length - 1];
};

/** A fresh hook built by DI, as the queue builds it, so it gets the InitiatorPrincipalFactory registered now. */
const built = async (): Promise<TestHook> => {
  DI.uncache(TestHook);
  return (await DI.resolve(TestHook)) as TestHook;
};

describe('AuthzQueueHook.beforeEmit', () => {
  it('stamps the ambient principal', async () => {
    const hook = new TestHook();
    hook.ambient = user('alice');
    const m = { Name: 'x' } as IQueueMessage;

    await hook.beforeEmit(m);

    expect(m.Initiator).to.deep.equal({ type: 'user', id: 'alice' });
  });

  it('stamps nothing for UNATTENDED and drops an Initiator the caller set', async () => {
    const hook = new TestHook();
    const m = { Name: 'x', Initiator: { type: 'system', id: 'system' } } as IQueueMessage;

    await hook.beforeEmit(m);

    expect(m).to.not.have.property('Initiator');
  });

  it('replaces an Initiator the caller set with the ambient principal', async () => {
    const hook = new TestHook();
    hook.ambient = user('alice');
    const m = { Name: 'x', Initiator: { type: 'system', id: 'system' } } as IQueueMessage;

    await hook.beforeEmit(m);

    expect(m.Initiator).to.deep.equal({ type: 'user', id: 'alice' });
  });

  it('does not stamp a system-typed principal that is not the SYSTEM singleton', async () => {
    const hook = new TestHook();
    hook.ambient = { ...SYSTEM };
    const m = { Name: 'x' } as IQueueMessage;

    await hook.beforeEmit(m);

    expect(m).to.not.have.property('Initiator');
  });

  it('stamps SYSTEM', async () => {
    const hook = new TestHook();
    hook.ambient = SYSTEM;
    const m = { Name: 'x' } as IQueueMessage;

    await hook.beforeEmit(m);

    expect(m.Initiator).to.deep.equal({ type: 'system', id: 'system' });
  });
});

describe('AuthzQueueHook.aroundHandle', () => {
  // The hook DI builds gets the default factory, which reads its warning switch from the root Configuration.
  before(() => testHost.installHost());
  after(() => testHost.uninstallHost());

  it('without runAs the handler runs unattended', async () => {
    const hook = new TestHook();
    const ran = await run(hook, messageOf(AsNone, { type: 'user', id: 'alice' }));
    expect(ran.principal).to.equal(UNATTENDED);
    expect(ran.reason).to.equal('job:AsNone');
  });

  it('an unknown runAs value runs unattended', async () => {
    const hook = new TestHook();
    const ran = await run(hook, messageOf(AsTypo, { type: 'system', id: 'system' }));
    expect(ran.principal).to.equal(UNATTENDED);
  });

  it("runAs 'system' ignores the Initiator", async () => {
    const hook = new TestHook();
    const ran = await run(hook, messageOf(Purge, { type: 'user', id: 'alice' }));
    expect(ran.principal).to.equal(SYSTEM);
  });

  it("runAs 'initiator' without an Initiator runs unattended, not as system", async () => {
    const hook = new TestHook();
    const ran = await run(hook, messageOf(AsInitiator));
    expect(ran.principal).to.equal(UNATTENDED);
  });

  it("runAs 'initiator' rebuilds the principal and revives the ceiling's date after JSON", async () => {
    const hook = await built();
    const expiresAt = new Date('2031-01-02T03:04:05.000Z');
    const wire = JSON.parse(JSON.stringify({ type: 'user', id: 'alice', ceiling: { permissions: ['file:read'], expiresAt } }));

    const ran = await run(hook, messageOf(AsInitiator, wire));

    expect(ran.principal).to.include({ type: 'user', id: 'alice', source: 'queue', authenticated: true });
    expect(ran.principal.ceiling?.permissions).to.deep.equal(['file:read']);
    expect(ran.principal.ceiling?.expiresAt).to.be.instanceOf(Date);
    expect(ran.principal.ceiling?.expiresAt?.getTime()).to.equal(expiresAt.getTime());
  });

  it("runAs 'initiator' of an initiator the stamp says is unattended runs unattended", async () => {
    const hook = await built();
    const ran = await run(hook, messageOf(AsInitiator, { type: 'unattended', id: 'unattended' }));
    expect(ran.principal).to.equal(UNATTENDED);
  });

  it('a malformed Initiator runs unattended', async () => {
    const hook = await built();
    for (const bad of ['alice', 7, { type: 'user' }, { id: 'a' }, { type: '', id: 'a' }, { type: 'user', id: 'a', ceiling: 'x' }, { type: 'user', id: 'a', ceiling: { roles: 'admin' } }, { type: 'user', id: 'a', ceiling: { expiresAt: 'soon' } }]) {
      const ran = await run(hook, messageOf(AsInitiator, bad));
      expect(ran.principal, JSON.stringify(bad)).to.equal(UNATTENDED);
    }
  });

  it('returns what the handler returns and passes its error through', async () => {
    const hook = new TestHook();
    expect(await hook.aroundHandle(messageOf(AsNone), async () => 42)).to.equal(42);
    await hook.aroundHandle(messageOf(AsNone), async () => Promise.reject(new Error('boom'))).then(
      () => expect.fail('should reject'),
      (e) => expect(e.message).to.equal('boom'),
    );
  });

  it('uses the registered InitiatorPrincipalFactory', async () => {
    class Reloading extends InitiatorPrincipalFactory {
      async principalOf(initiator: { id: string }) {
        return user(initiator.id, { attributes: { dept: 'support' } });
      }
    }
    DI.register(Reloading).as(InitiatorPrincipalFactory);
    DI.uncache(InitiatorPrincipalFactory);
    try {
      const hook = await built();
      const ran = await run(hook, messageOf(AsInitiator, { type: 'user', id: 'alice' }));
      expect(ran.principal.attributes).to.deep.equal({ dept: 'support' });
    } finally {
      DI.unregister(Reloading);
      DI.uncache(InitiatorPrincipalFactory);
      DI.uncache(Reloading);
      DI.uncache(TestHook);
    }
  });
});

@Job({ runAs: 'initiator', access: ['invoice:send', 'invoice:admin'], resource: (m: SendInvoice) => ({ type: 'invoice', id: m.InvoiceId }) })
class SendInvoice extends QueueJob {
  public InvoiceId = '7';
  async execute() {
    return 1;
  }
}
@Job({ access: 'report:run' })
class RunReport extends QueueJob {
  async execute() {
    return 1;
  }
}
@Job({ runAs: 'system', access: 'report:run' })
class SystemReport extends QueueJob {
  async execute() {
    return 1;
  }
}
@Job({ runAs: 'system' })
@SystemTask('purges expired drafts of every tenant')
class Purge extends QueueJob {
  async execute() {
    return 1;
  }
}

describe('AuthzQueueHook and @Job({ access })', () => {
  before(() => testHost.installHost());
  after(() => testHost.uninstallHost());

  const alice = { type: 'user', id: 'alice' };
  const rejection = (p: Promise<unknown>): Promise<unknown> => p.then(() => expect.fail('should reject'), (e: unknown) => e);

  it('runs the job when the principal it runs as holds one of the permissions on the job resource', async () => {
    const hook = await built();
    hook.grants['invoice:admin'] = { allowed: true, residual: TRUE };
    expect(await hook.aroundHandle(messageOf(SendInvoice, alice), async () => 'sent')).to.equal('sent');
    expect(hook.checked.map((c) => [c.principal.id, c.permission, c.resource])).to.deep.equal([
      ['alice', 'invoice:send', { type: 'invoice', id: '7' }],
      ['alice', 'invoice:admin', { type: 'invoice', id: '7' }],
    ]);
  });

  it('refuses before execute with a permanent access_denied failure', async () => {
    const hook = await built();
    let ran = false;
    const err = await rejection(hook.aroundHandle(messageOf(SendInvoice, alice), async () => (ran = true)));
    expect(ran).to.equal(false);
    expect(err).to.be.instanceOf(JobAccessDenied);
    expect(isPermanentJobFailure(err)).to.equal(true);
    expect((err as JobAccessDenied).reason).to.equal('access_denied');
    expect((err as Error).message).to.equal('access_denied: job SendInvoice needs invoice:send on invoice:7 (no_access)');
  });

  it('refuses a conditional allow, on a resource with or without an id', async () => {
    const hook = await built();
    const conditional: Partial<Decision> = { allowed: true, residual: { op: 'under', scopes: [{ type: 'org', id: 'org-7' }] }, reason: undefined };
    hook.grants['invoice:send'] = conditional;
    hook.grants['report:run'] = conditional;

    const refused = async (message: IQueueMessage): Promise<string> => {
      let ran = false;
      const err = await rejection(hook.aroundHandle(message, async () => (ran = true)));
      expect(ran).to.equal(false);
      expect(err).to.be.instanceOf(JobAccessDenied);
      expect(isPermanentJobFailure(err)).to.equal(true);
      return err instanceof Error ? err.message : '';
    };
    expect(await refused(messageOf(SendInvoice, alice))).to.equal('access_denied: job SendInvoice needs invoice:send on invoice:7 (conditional)');
    expect(await refused(messageOf(RunReport))).to.equal('access_denied: job RunReport needs report:run on report (conditional)');
    expect(hook.checked.at(-1)).to.deep.include({ permission: 'report:run', resource: { type: 'report' } });
  });

  it('a conditional allow does not stop the next permission from passing', async () => {
    const hook = await built();
    hook.grants['invoice:send'] = { allowed: true, residual: { op: 'under', scopes: [{ type: 'org', id: 'org-7' }] } };
    hook.grants['invoice:admin'] = { allowed: true, residual: TRUE };
    expect(await hook.aroundHandle(messageOf(SendInvoice, alice), async () => 'sent')).to.equal('sent');
  });

  it('checks an unattended job, which every check denies', async () => {
    const hook = await built();
    expect(((await rejection(hook.aroundHandle(messageOf(RunReport), async () => 'ran'))) as Error).message).to.equal('access_denied: job RunReport needs report:run on report (no_access)');
    expect(hook.checked[0].principal).to.equal(UNATTENDED);
  });

  it("refuses a runAs: 'system' job with neither access nor @SystemTask before it runs", async () => {
    const hook = await built();
    let ran = false;
    const err = await rejection(hook.aroundHandle(messageOf(AsSystem), async () => (ran = true)));
    expect(err).to.be.instanceOf(JobWithoutSystemTask);
    expect(isPermanentJobFailure(err)).to.equal(true);
    expect(err).to.have.property('reason', 'system_task_missing');
    expect(err).to.have.property('message', 'system_task_missing: job AsSystem runs as SYSTEM with no access and no @SystemTask(reason)');
    expect(ran).to.equal(false);
    expect(hook.ranAs).to.deep.equal([]);
    expect(hook.warned).to.deep.equal([]);
  });

  it('a SYSTEM job is declared by @SystemTask(reason) or by access', async () => {
    const hook = await built();
    expect(await hook.aroundHandle(messageOf(Purge), async () => 'purged')).to.equal('purged');
    expect(hook.ranAs.at(-1)?.principal).to.equal(SYSTEM);
    hook.grants['report:run'] = { allowed: true, residual: TRUE };
    expect(await hook.aroundHandle(messageOf(SystemReport), async () => 'ran')).to.equal('ran');
    expect(hook.checked.at(-1)).to.deep.include({ principal: SYSTEM, permission: 'report:run' });
    expect(hook.warned).to.deep.equal([]);
  });

  it("under 'warn' the undeclared job runs and the hook warns once per class", async () => {
    const hook = await built();
    hook.refuses = false;
    await run(hook, messageOf(AsSystem));
    await run(hook, messageOf(AsSystem));
    await run(hook, messageOf(Purge));
    expect(hook.warned.map(([fields]) => fields)).to.deep.equal([{ job: 'AsSystem' }]);
    expect(hook.checked).to.deep.equal([]);
  });
});

describe('reviveCeiling', () => {
  it('copies the known fields and nothing else', () => {
    const c = reviveCeiling({ roles: ['a'], permissions: ['p:*'], resources: [{ type: 'file', id: 'f1' }, { type: 'dir' }], reason: 'r', extra: 1 });
    expect(c).to.deep.equal({ roles: ['a'], permissions: ['p:*'], resources: [{ type: 'file', id: 'f1' }, { type: 'dir' }], reason: 'r' });
  });

  it('refuses a wrong shape', () => {
    for (const bad of [null, [], 'x', { resources: [null] }, { resources: [{ type: 1 }] }, { resources: [{ type: 'a', id: 2 }] }, { reason: 1 }]) {
      expect(reviveCeiling(bad), JSON.stringify(bad)).to.equal(undefined);
    }
  });
});

describe('StampedInitiatorPrincipalFactory', () => {
  it('marks anonymous as not authenticated', async () => {
    const p = await new StampedInitiatorPrincipalFactory({ warn: false }).principalOf({ type: 'anonymous', id: 'a1' });
    expect(p.authenticated).to.equal(false);
  });

  describe('warning', () => {
    const warnings = async (factory: InitiatorPrincipalFactory): Promise<number> => {
      let count = 0;
      (factory as unknown as { Log: unknown }).Log = {
        warn: () => {
          count++;
        },
      };
      await factory.principalOf({ type: 'user', id: 'u1' });
      await factory.principalOf({ type: 'user', id: 'u2' });
      return count;
    };

    it('warns once with warn: true', async () => {
      expect(await warnings(new StampedInitiatorPrincipalFactory({ warn: true }))).to.equal(1);
    });

    it('never warns with warn: false', async () => {
      expect(await warnings(new StampedInitiatorPrincipalFactory({ warn: false }))).to.equal(0);
    });
  });
});

describe('AuthzQueueHook.beforeEmit, principals the stamp cannot carry', () => {
  const stamped = async (p: Principal) => {
    const hook = new TestHook();
    hook.ambient = p;
    const m = { Name: 'x' } as IQueueMessage;
    await hook.beforeEmit(m);
    return m.Initiator;
  };

  it('stamps nothing for a delegated principal', async () => {
    expect(await stamped(user('agent', { onBehalfOf: user('alice') }))).to.equal(undefined);
    expect(await stamped(user('agent', { delegation: 'inherit' }))).to.equal(undefined);
  });

  it('stamps nothing for an impersonating principal', async () => {
    expect(await stamped(user('alice', { authn: { method: 'password', strategy: 'local', assurance: 'aal1', mfa: [], authenticatedAt: new Date(), impersonator: { type: 'user', id: 'admin' } } }))).to.equal(undefined);
  });

  it('stamps a malformed ceiling as deny-all', async () => {
    for (const bad of [['x'], 'x', new (class C { permissions = ['a']; })(), { permissions: 'a' }, { expiresAt: 'soon' }]) {
      const s = await stamped(user('alice', { ceiling: bad as never }));
      expect(s?.ceiling, JSON.stringify(bad)).to.deep.equal({ permissions: [] });
    }
  });

  it('treats null ceiling fields as absent', () => {
    expect(reviveCeiling({ roles: null, permissions: ['a'] })).to.deep.equal({ permissions: ['a'] });
  });
});

describe('AuthzQueueHook.beforeEmit, ceilings the engine reads as deny-all', () => {
  it('stamps a string or numeric expiresAt as deny-all, even when it parses as a date', async () => {
    for (const expiresAt of ['2031-01-01T00:00:00Z', 1924992000000]) {
      const hook = new TestHook();
      hook.ambient = user('alice', { ceiling: { permissions: ['a'], expiresAt: expiresAt as never } });
      const m = { Name: 'x' } as IQueueMessage;
      await hook.beforeEmit(m);
      expect(m.Initiator?.ceiling, String(expiresAt)).to.deep.equal({ permissions: [] });
    }
  });

  it('keeps a Date expiresAt', async () => {
    const hook = new TestHook();
    const expiresAt = new Date('2031-01-01T00:00:00Z');
    hook.ambient = user('alice', { ceiling: { permissions: ['a'], expiresAt } });
    const m = { Name: 'x' } as IQueueMessage;
    await hook.beforeEmit(m);
    expect((m.Initiator?.ceiling as { expiresAt?: Date } | undefined)?.expiresAt).to.deep.equal(expiresAt);
  });
});
