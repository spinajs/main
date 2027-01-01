import * as chai from 'chai';
import 'mocha';
import * as sinon from 'sinon';
import type { IContainer } from '@spinajs/di';
import { Exception } from '@spinajs/exceptions';

import { ActionHook, ActionHookFailed, ActionRefused } from '../src/index.js';
import type { ActionPattern, AfterContext, BeforeContext, FailedContext, Hooks } from '../src/index.js';
import { TestLog, addHook, boot, disposeChildren, rejectionOf, track, useTestLog } from './support.js';

const expect = chai.expect;

interface Account {
  login: string;
  email: string;
  role: string;
  password: string;
}

interface Nested {
  fixed: { roles: string[]; at: Date; tags: Set<string>; quota: Map<string, { n: number }>; model: object; bytes: Buffer; fn: () => number; self?: unknown };
  open: { roles: string[] };
}

declare module '@spinajs/hooks' {
  interface HookActions {
    'run.account': { input: Account; output: { id: string } };
    'run.outer': { input: { tag: string }; output: string };
    'run.inner': { input: { tag: string }; output: string };
    'run.nest': { input: { level: number }; output: number };
    'run.optional': { input: { name: string; note?: string }; output: string };
    'run.output': { input: { n: number }; output: unknown };
    'run.nested': { input: Nested; output: void };
  }
}

const PASSWORD = 'correct horse battery staple';
const account = (): Account => ({ login: 'alice.smith', email: 'alice@example.com', role: 'user', password: PASSWORD });
const created = async () => ({ id: 'u-1' });

/** Appends `<name>:<phase>` to `seen` for every phase it runs. */
class Step extends ActionHook {
  constructor(private readonly name: string, readonly order: number, private readonly seen: string[], readonly actions: readonly ActionPattern[] = ['run.account']) {
    super();
  }

  before(): void {
    this.seen.push(`${this.name}:before`);
  }

  after(): void {
    this.seen.push(`${this.name}:after`);
  }

  failed(): void {
    this.seen.push(`${this.name}:failed`);
  }
}

class Refuser extends ActionHook<'run.account'> {
  readonly actions: readonly ActionPattern[] = ['run.account'];

  constructor(private readonly code = 'quota_exceeded') {
    super();
  }

  before(ctx: BeforeContext<'run.account'>): void {
    ctx.refuse(this.code, 'refused by the test');
  }
}

class Exploding extends ActionHook {
  readonly actions: readonly ActionPattern[] = ['run.account'];

  before(): void {
    throw new TypeError('boom');
  }
}

class RejectingLater extends ActionHook {
  readonly actions: readonly ActionPattern[] = ['run.account'];

  async before(): Promise<void> {
    await Promise.resolve();
    throw new RangeError('later boom');
  }
}

class StallingFailed extends ActionHook {
  readonly actions: readonly ActionPattern[] = ['run.account'];

  failed(): Promise<void> {
    return new Promise<void>(() => undefined);
  }
}

class Stalling extends ActionHook {
  readonly actions: readonly ActionPattern[] = ['run.account'];

  before(): Promise<void> {
    return new Promise<void>(() => undefined);
  }
}

describe('DefaultHooks.run', function () {
  this.timeout(10000);
  useTestLog();

  let clock: sinon.SinonFakeTimers | undefined;

  afterEach(async () => {
    clock?.restore();
    clock = undefined;
    await disposeChildren();
  });

  const fakeTimers = () => (clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }));

  describe('order', () => {
    it('runs before hooks in ascending order, after and failed hooks in descending order, ties in registration order', async () => {
      const seen: string[] = [];
      const { hooks } = await boot({}, (c) => {
        for (const h of [new Step('a', 0, seen), new Step('b', -5, seen), new Step('c', 10, seen), new Step('d', 0, seen)]) addHook(c, h);
      });

      await hooks.run('run.account', account(), created, { mutable: [] });
      expect(seen).to.deep.eq(['b:before', 'a:before', 'd:before', 'c:before', 'c:after', 'a:after', 'd:after', 'b:after']);

      seen.length = 0;
      await rejectionOf(
        hooks.run(
          'run.account',
          account(),
          async () => {
            throw new Error('impl failed');
          },
          { mutable: [] },
        ),
      );
      expect(seen).to.deep.eq(['b:before', 'a:before', 'd:before', 'c:before', 'c:failed', 'a:failed', 'd:failed', 'b:failed']);
    });
  });

  describe('mutable keys', () => {
    class Renaming extends ActionHook<'run.account'> {
      readonly actions: readonly ActionPattern[] = ['run.account'];

      before(ctx: BeforeContext<'run.account'>): void {
        ctx.input.login = 'renamed.login';
        ctx.input.role = 'role-from-renaming';
        ctx.input.password = 'password-from-renaming';
      }
    }

    class Readdressing extends ActionHook<'run.account'> {
      readonly actions: readonly ActionPattern[] = ['run.account'];
      readonly order = 1;

      before(ctx: BeforeContext<'run.account'>): void {
        ctx.input.email = 'new@example.com';
        ctx.input.role = 'role-from-readdressing';
      }
    }

    it('passes impl the mutable keys hooks changed and the original value of every other key', async () => {
      const { hooks } = await boot({}, (c) => {
        addHook(c, new Renaming());
        addHook(c, new Readdressing());
      });
      const input = account();
      const received: Account[] = [];

      await hooks.run(
        'run.account',
        input,
        async (i) => {
          received.push(i);
          return { id: 'u-1' };
        },
        { mutable: ['login', 'email'] },
      );

      expect(received).to.have.length(1);
      expect(received[0]).to.deep.eq({ login: 'renamed.login', email: 'new@example.com', role: 'user', password: PASSWORD });
      expect(input).to.deep.eq(account());
    });

    it('warns once per hook class that assigned a key the action does not declare mutable', async () => {
      const { hooks } = await boot({}, (c) => {
        addHook(c, new Renaming());
        addHook(c, new Readdressing());
      });

      await hooks.run('run.account', account(), created, { mutable: ['login', 'email'] });
      await hooks.run('run.account', account(), created, { mutable: ['login', 'email'] });

      const warns = TestLog.of('hooks', 'warn');
      expect(warns.filter((w) => w.text.includes('Renaming'))).to.have.length(1);
      expect(warns.filter((w) => w.text.includes('Readdressing'))).to.have.length(1);
      for (const w of warns) {
        expect(w.text).to.not.contain('role-from-');
        expect(w.text).to.not.contain('password-from-renaming');
        expect(w.text).to.not.contain(PASSWORD);
      }
    });
  });

  describe('refusal', () => {
    it('throws ActionRefused with the action and the code, and runs neither impl nor any later hook', async () => {
      const seen: string[] = [];
      const impl = sinon.spy(created);
      const { hooks } = await boot({}, (c) => {
        addHook(c, new Refuser());
        addHook(c, new Step('later', 1, seen));
      });

      const e = await rejectionOf(hooks.run('run.account', account(), impl, { mutable: [] }));

      expect(e).to.be.instanceOf(ActionRefused);
      expect((e as ActionRefused).action).to.eq('run.account');
      expect((e as ActionRefused).code).to.eq('quota_exceeded');
      expect(impl.called).to.be.false;
      expect(seen).to.deep.eq([]);
    });

    it('accepts a code of 1 to 59 characters from [a-z0-9_.-] that starts with a letter or a digit', async () => {
      for (const code of ['a', '0', 'a'.repeat(59), 'hook_x.y-z', '9lives']) {
        const { hooks } = await boot({}, (c) => addHook(c, new Refuser(code)));
        const e = await rejectionOf(hooks.run('run.account', account(), created, { mutable: [] }));
        expect(e, code).to.be.instanceOf(ActionRefused);
        expect((e as ActionRefused).code, code).to.eq(code);
      }
    });

    it('turns a refusal with any other code into ActionHookFailed(error)', async () => {
      for (const code of ['', 'Upper', '-lead', '_lead', '.lead', 'has space', 'hook:x', 'ünicode', 'a'.repeat(60)]) {
        const impl = sinon.spy(created);
        const { hooks } = await boot({}, (c) => addHook(c, new Refuser(code)));
        const e = await rejectionOf(hooks.run('run.account', account(), impl, { mutable: [] }));
        expect(e, code).to.be.instanceOf(ActionHookFailed);
        expect((e as ActionHookFailed).reason, code).to.eq('error');
        expect((e as ActionHookFailed).hook, code).to.eq('Refuser');
        expect(impl.called, code).to.be.false;
      }
    });

    it('turns any other throw into ActionHookFailed(error) naming the hook class, and stops the run', async () => {
      for (const failing of [new Exploding(), new RejectingLater()]) {
        const seen: string[] = [];
        const impl = sinon.spy(created);
        const { hooks } = await boot({}, (c) => {
          addHook(c, failing);
          addHook(c, new Step('later', 1, seen));
        });

        const e = await rejectionOf(hooks.run('run.account', account(), impl, { mutable: [] }));

        expect(e).to.be.instanceOf(ActionHookFailed);
        expect((e as ActionHookFailed).reason).to.eq('error');
        expect((e as ActionHookFailed).hook).to.eq(failing.constructor.name);
        expect((e as ActionHookFailed).action).to.eq('run.account');
        expect((e as ActionHookFailed).code).to.eq('hook_error');
        expect(impl.called).to.be.false;
        expect(seen).to.deep.eq([]);
      }
    });

    it('turns a before hook slower than hooks.timeoutMs into ActionHookFailed(timeout)', async () => {
      const impl = sinon.spy(created);
      const { hooks } = await boot({ hooks: { timeoutMs: 100 } }, (c) => addHook(c, new Stalling()));
      const timers = fakeTimers();

      const run = track(hooks.run('run.account', account(), impl, { mutable: [] }));
      await timers.tickAsync(99);
      expect(run.settled).to.be.false;
      await timers.tickAsync(1);

      expect(run.settled).to.be.true;
      expect(run.error).to.be.instanceOf(ActionHookFailed);
      expect((run.error as ActionHookFailed).reason).to.eq('timeout');
      expect((run.error as ActionHookFailed).hook).to.eq('Stalling');
      expect(impl.called).to.be.false;
    });

    it('with refusable: false, logs a before hook that times out and runs the action', async () => {
      const impl = sinon.spy(created);
      const { hooks } = await boot({ hooks: { timeoutMs: 100 } }, (c) => addHook(c, new Stalling()));
      const timers = fakeTimers();

      const run = track(hooks.run('run.account', account(), impl, { mutable: [], refusable: false }));
      await timers.tickAsync(100);

      expect(run.settled).to.be.true;
      expect(run.value).to.deep.eq({ id: 'u-1' });
      expect(impl.calledOnce).to.be.true;
      expect(TestLog.of('hooks').some((l) => l.text.includes('Stalling'))).to.be.true;
    });

    it('with refusable: false, logs a refusal and a throw and runs the action', async () => {
      const seen: string[] = [];
      const impl = sinon.spy(created);
      const { hooks } = await boot({}, (c) => {
        addHook(c, new Refuser());
        addHook(c, new Exploding());
        addHook(c, new Step('later', 1, seen));
      });

      const out = await hooks.run('run.account', account(), impl, { mutable: [], refusable: false });

      expect(out).to.deep.eq({ id: 'u-1' });
      expect(impl.calledOnce).to.be.true;
      expect(seen).to.deep.eq(['later:before', 'later:after']);
      const logged = TestLog.of('hooks');
      expect(logged.some((l) => l.text.includes('Refuser'))).to.be.true;
      expect(logged.some((l) => l.text.includes('Exploding'))).to.be.true;
    });
  });

  describe('failure', () => {
    class ErrorWatcher extends ActionHook {
      readonly errors: unknown[] = [];

      constructor(readonly order: number, private readonly seen: string[], readonly actions: readonly ActionPattern[] = ['run.account']) {
        super();
      }

      failed(ctx: FailedContext<'run.account'>): void {
        this.seen.push(`watcher${this.order}`);
        this.errors.push(ctx.error);
      }
    }

    class BrokenFailed extends ActionHook {
      readonly actions: readonly ActionPattern[] = ['run.account'];
      readonly order = 5;

      constructor(private readonly seen: string[]) {
        super();
      }

      failed(): void {
        this.seen.push('broken');
        throw new SyntaxError('failed hook broke');
      }
    }

    it('shows failed hooks the error, logs a failing failed hook, and rethrows the original error', async () => {
      const seen: string[] = [];
      const first = new ErrorWatcher(0, seen);
      const last = new ErrorWatcher(-5, seen);
      const afterSeen: string[] = [];
      const { hooks } = await boot({}, (c) => {
        addHook(c, first);
        addHook(c, new BrokenFailed(seen));
        addHook(c, last);
        addHook(c, new Step('observer', 0, afterSeen));
      });
      const failure = new RangeError('impl failed');

      const e = await rejectionOf(
        hooks.run(
          'run.account',
          account(),
          async () => {
            throw failure;
          },
          { mutable: [] },
        ),
      );

      expect(e).to.equal(failure);
      expect(seen).to.deep.eq(['broken', 'watcher0', 'watcher-5']);
      expect(first.errors).to.deep.eq([failure]);
      expect(last.errors).to.deep.eq([failure]);
      expect(afterSeen).to.deep.eq(['observer:before', 'observer:failed']);
      expect(TestLog.of('hooks').some((l) => l.text.includes('BrokenFailed'))).to.be.true;
    });

    it('logs a failed hook that times out and rethrows the original error', async () => {
      const failure = new RangeError('impl failed');
      const { hooks } = await boot({ hooks: { timeoutMs: 100 } }, (c) => addHook(c, new StallingFailed()));
      const timers = fakeTimers();

      const run = track(
        hooks.run(
          'run.account',
          account(),
          async () => {
            throw failure;
          },
          { mutable: [] },
        ),
      );
      await timers.tickAsync(100);

      expect(run.settled).to.be.true;
      expect(run.error).to.equal(failure);
      expect(TestLog.of('hooks').some((l) => l.text.includes('StallingFailed'))).to.be.true;
    });
  });

  describe('after', () => {
    class ThrowingAfter extends ActionHook {
      readonly actions: readonly ActionPattern[] = ['run.account'];
      readonly order = 5;

      after(): void {
        throw new TypeError('after broke');
      }
    }

    class StallingAfter extends ActionHook {
      readonly actions: readonly ActionPattern[] = ['run.account'];
      readonly order = 3;

      after(): Promise<void> {
        return new Promise<void>(() => undefined);
      }
    }

    it('logs an after hook that throws or times out and returns the output unchanged', async () => {
      const seen: string[] = [];
      const output = { id: 'u-1' };
      const { hooks } = await boot({ hooks: { timeoutMs: 100 } }, (c) => {
        addHook(c, new ThrowingAfter());
        addHook(c, new StallingAfter());
        addHook(c, new Step('tail', 0, seen));
      });
      const timers = fakeTimers();

      const run = track(hooks.run('run.account', account(), async () => output, { mutable: [] }));
      await timers.tickAsync(100);

      expect(run.settled).to.be.true;
      expect(run.error).to.be.undefined;
      expect(run.value).to.equal(output);
      expect(output).to.deep.eq({ id: 'u-1' });
      expect(seen).to.deep.eq(['tail:before', 'tail:after']);
      const logged = TestLog.of('hooks');
      expect(logged.some((l) => l.text.includes('ThrowingAfter'))).to.be.true;
      expect(logged.some((l) => l.text.includes('StallingAfter'))).to.be.true;
    });
  });

  describe('after hook output', () => {
    class AfterProbe extends ActionHook<'run.output'> {
      readonly actions: readonly ActionPattern[] = ['run.output'];

      constructor(readonly order: number, private readonly onAfter: (ctx: AfterContext<'run.output'>) => void) {
        super();
      }

      after(ctx: AfterContext<'run.output'>): void {
        this.onAfter(ctx);
      }
    }

    const runWith = async (output: unknown, ...probes: AfterProbe[]) => {
      const { hooks } = await boot({}, (c) => probes.forEach((p) => addHook(c, p)));
      return hooks.run('run.output', { n: 1 }, async () => output, { mutable: [] });
    };

    it('gives each after hook a frozen copy of a plain-data output, so no write reaches a later hook or the caller', async () => {
      type Out = { id: string; tags: string[]; at: Date };
      const output: Out = { id: 'u-1', tags: ['a'], at: new Date(0) };
      const failedWrites: unknown[] = [];
      const seen: AfterContext<'run.output'>['output'][] = [];
      const writer = new AfterProbe(2, (ctx) => {
        const o = ctx.output as Out;
        for (const write of [() => (o.id = 'x'), () => o.tags.push('x')]) {
          try {
            write();
          } catch (e) {
            failedWrites.push(e);
          }
        }
        o.at.setTime(1);
      });
      const reader = new AfterProbe(1, (ctx) => seen.push(ctx.output));

      const value = await runWith(output, writer, reader);

      expect(failedWrites.map((e) => e instanceof TypeError)).to.deep.eq([true, true]);
      expect(seen[0]).to.deep.eq({ id: 'u-1', tags: ['a'], at: new Date(0) });
      expect(seen[0]).to.not.equal(output);
      expect(Object.isFrozen(seen[0]) && Object.isFrozen((seen[0] as Out).tags)).to.be.true;
      expect(value).to.equal(output);
      expect(output).to.deep.eq({ id: 'u-1', tags: ['a'], at: new Date(0) });
      expect(Object.isFrozen(output)).to.be.false;
    });

    it('copies an output that is frozen but holds a Date, for each hook', async () => {
      const output = Object.freeze({ allowed: true, validUntil: Object.freeze(new Date(0)) });
      const seen: Date[] = [];
      const writer = new AfterProbe(2, (ctx) => (ctx.output as typeof output).validUntil.setTime(1));
      const reader = new AfterProbe(1, (ctx) => seen.push((ctx.output as typeof output).validUntil));

      const value = await runWith(output, writer, reader);

      expect(seen[0].getTime()).to.eq(0);
      expect(seen[0]).to.not.equal(output.validUntil);
      expect(value).to.equal(output);
      expect(output.validUntil.getTime()).to.eq(0);
    });

    it('does not look at the output when no matching hook has an after phase', async () => {
      class BeforeOnly extends ActionHook<'run.output'> {
        readonly actions: readonly ActionPattern[] = ['run.output'];
        before(): void {}
      }
      let walked = 0;
      const output = new Proxy(
        { id: 'p-1' },
        {
          getPrototypeOf(target) {
            walked++;
            return Reflect.getPrototypeOf(target);
          },
        },
      );
      const { hooks } = await boot({}, (c) => addHook(c, new BeforeOnly()));

      const value = await hooks.run('run.output', { n: 1 }, async () => output, { mutable: [] });

      expect(value).to.equal(output);
      expect(walked).to.eq(0);
    });

    it('passes as is an output frozen all the way down', async () => {
      const output = Object.freeze({ allowed: true, reasons: Object.freeze(['rule']) });
      const seen: unknown[] = [];

      await runWith(output, new AfterProbe(1, (ctx) => seen.push(ctx.output)));

      expect(seen[0]).to.equal(output);
    });

    it('logs an output that cannot be read as the failure of each after hook, and returns it', async () => {
      const output = Object.defineProperty({}, 'id', {
        enumerable: true,
        get() {
          throw new RangeError('unreadable');
        },
      });
      const seen: unknown[] = [];

      const value = await runWith(output, new AfterProbe(1, (ctx) => seen.push(ctx.output)));

      expect(value).to.equal(output);
      expect(seen).to.deep.eq([]);
      expect(TestLog.of('hooks').some((l) => l.text.includes('RangeError'))).to.be.true;
    });
  });

  describe('nested input', () => {
    /** An ORM model as users hands it: a class instance that holds its container, which holds it back. */
    class UserModel {
      Login = 'alice';
      readonly container: { model?: UserModel } = {};
      constructor() {
        this.container.model = this;
      }
    }

    class NestedProbe extends ActionHook<'run.nested'> {
      readonly actions: readonly ActionPattern[] = ['run.nested'];

      constructor(private readonly onBefore: (input: Nested) => void, private readonly onEnd: (input: Readonly<Nested>) => void = () => undefined) {
        super();
      }

      before(ctx: BeforeContext<'run.nested'>): void {
        this.onBefore(ctx.input);
      }

      after(ctx: AfterContext<'run.nested'>): void {
        this.onEnd(ctx.input);
      }

      failed(ctx: FailedContext<'run.nested'>): void {
        this.onEnd(ctx.input);
      }
    }

    const nested = () => {
      const fixed: Nested['fixed'] = { roles: ['user'], at: new Date(0), tags: new Set(['a']), quota: new Map([['q', { n: 1 }]]), model: new UserModel(), bytes: Buffer.from('a'), fn: () => 1 };
      fixed.self = fixed;
      return { fixed, open: { roles: ['user'] } };
    };

    it('gives hooks a deep copy of a fixed key, frozen, and the action the caller\'s own value', async () => {
      const input = nested();
      const views: Nested['fixed'][] = [];
      let got: Nested | undefined;
      const { hooks } = await boot({}, (c) => addHook(c, new NestedProbe((i) => views.push(i.fixed), (i) => views.push(i.fixed))));

      await hooks.run('run.nested', input, async (i) => void (got = i), { mutable: ['open'] });

      expect(got!.fixed).to.equal(input.fixed);
      expect(Object.isFrozen(input.fixed) || Object.isFrozen(input.fixed.roles)).to.be.false;
      expect(views).to.have.length(2);
      for (const view of views) {
        expect(view).to.not.equal(input.fixed);
        expect(view.self).to.equal(view);
        expect(Object.isFrozen(view) && Object.isFrozen(view.roles)).to.be.true;
        expect(() => view.roles.push('admin')).to.throw(TypeError);
        for (const key of ['at', 'tags', 'quota'] as const) {
          expect(view[key]).to.not.equal(input.fixed[key]);
          expect(view[key]).to.deep.eq(input.fixed[key]);
        }
        expect(Object.isFrozen(view.quota.get('q'))).to.be.true;
        for (const key of ['model', 'bytes', 'fn'] as const) expect(view[key]).to.equal(input.fixed[key]);
      }
      expect(Object.isFrozen(input.fixed.model)).to.be.false;
    });

    it('gives hooks a writable deep copy of a mutable key, and the action what they made of it', async () => {
      const input = nested();
      let got: Nested | undefined;
      const { hooks } = await boot({}, (c) => addHook(c, new NestedProbe((i) => i.open.roles.push('editor'))));

      await hooks.run('run.nested', input, async (i) => void (got = i), { mutable: ['open'] });

      expect(got!.open.roles).to.deep.eq(['user', 'editor']);
      expect(input.open.roles).to.deep.eq(['user']);
    });

    it('passes a mutable value its caller froze as it is, for the hook to replace', async () => {
      const input = { ...nested(), open: Object.freeze({ roles: ['user'], at: new Date(0) }) };
      const seen: unknown[] = [];
      const { hooks } = await boot({}, (c) => addHook(c, new NestedProbe((i) => seen.push(i.open))));

      await hooks.run('run.nested', input, async (i) => void seen.push(i.open), { mutable: ['open'] });

      expect(seen[0]).to.equal(input.open);
      expect(seen[1]).to.equal(input.open);
    });

    it('passes a fixed value that is frozen all the way down as it is', async () => {
      const input = { ...nested(), fixed: Object.freeze({ ...nested().fixed, roles: Object.freeze(['user']) as string[], at: 0, tags: 0, quota: 0, self: undefined }) as unknown as Nested['fixed'] };
      let view: unknown;
      const { hooks } = await boot({}, (c) => addHook(c, new NestedProbe((i) => (view = i.fixed))));

      await hooks.run('run.nested', input, async () => undefined, { mutable: [] });

      expect(view).to.equal(input.fixed);
    });

    it('passes an object that only looks like a Date as it is, for the action to judge', async () => {
      const input = { ...nested(), fixed: { ...nested().fixed, at: Object.create(Date.prototype) as Date } };
      let view: Nested['fixed'] | undefined;
      const { hooks } = await boot({}, (c) => addHook(c, new NestedProbe((i) => (view = i.fixed))));

      await hooks.run('run.nested', input, async () => undefined, { mutable: [] });

      expect(view!.at).to.equal(input.fixed.at);
    });

    it('shows a failed hook the same copy', async () => {
      const input = nested();
      let view: Nested['fixed'] | undefined;
      const { hooks } = await boot({}, (c) => addHook(c, new NestedProbe(() => undefined, (i) => (view = i.fixed))));

      await rejectionOf(hooks.run('run.nested', input, () => Promise.reject(new Error('impl failed')), { mutable: [] }));

      expect(Object.isFrozen(view)).to.be.true;
      expect(view).to.not.equal(input.fixed);
    });
  });

  describe('output and onRefused', () => {
    const result = { id: 'u-1', secret: PASSWORD };
    const options = { mutable: [], output: (r: typeof result) => ({ id: r.id }) };

    class AfterSeen extends ActionHook<'run.account'> {
      readonly actions: readonly ActionPattern[] = ['run.account'];
      readonly outputs: unknown[] = [];

      after(ctx: AfterContext<'run.account'>): void {
        this.outputs.push(ctx.output);
      }
    }

    it('shows after hooks what `output` makes of the result, and returns the result itself', async () => {
      const probe = new AfterSeen();
      const { hooks } = await boot({}, (c) => addHook(c, probe));

      const value = await hooks.run('run.account', account(), async () => result, options);

      expect(value).to.equal(result);
      expect(probe.outputs).to.deep.eq([{ id: 'u-1' }]);
    });

    const stopped: [string, Record<string, unknown>, ActionHook, (e: unknown) => boolean][] = [
      ['a refusal', {}, new Refuser(), (e) => e instanceof ActionRefused && e.code === 'quota_exceeded'],
      ['a hook that throws', {}, new Exploding(), (e) => e instanceof ActionHookFailed && e.reason === 'error'],
      ['a hook that times out', { hooks: { timeoutMs: 20 } }, new Stalling(), (e) => e instanceof ActionHookFailed && e.reason === 'timeout'],
    ];
    for (const [what, config, hook, matchesError] of stopped) {
      it(`answers ${what} with onRefused, and runs no impl`, async () => {
        const impl = sinon.spy(async () => result);
        const { hooks } = await boot(config, (c) => addHook(c, hook));

        const value = await hooks.run('run.account', account(), impl, { ...options, onRefused: (e) => ({ id: matchesError(e) ? 'answered' : 'other', secret: '' }) });

        expect(value).to.deep.eq({ id: 'answered', secret: '' });
        expect(impl.called).to.be.false;
      });
    }

    it('answers a run past hooks.maxDepth with onRefused', async () => {
      const answers: string[] = [];
      class Nesting extends ActionHook<'run.outer'> {
        readonly actions: readonly ActionPattern[] = ['run.outer'];

        async before(): Promise<void> {
          const { id } = await hooks.run('run.account', account(), created, { mutable: [], onRefused: (e) => ({ id: e instanceof ActionHookFailed ? e.reason : 'other' }) });
          answers.push(id);
        }
      }
      const { hooks } = await boot({ hooks: { maxDepth: 1 } }, (c) => {
        addHook(c, new Nesting());
        addHook(c, new Step('inner', 0, []));
      });

      await hooks.run('run.outer', { tag: 't' }, async () => 'done', { mutable: [] });

      expect(answers).to.deep.eq(['depth']);
    });

    it('rejects with what onRefused throws', async () => {
      const { hooks } = await boot({}, (c) => addHook(c, new Refuser()));
      const error = await rejectionOf(
        hooks.run('run.account', account(), created, {
          mutable: [],
          onRefused: (e) => {
            throw e;
          },
        }),
      );
      expect(error).to.be.instanceOf(ActionRefused);
    });

    it('leaves an error of impl alone, the refusal of a nested action included', async () => {
      const onRefused = sinon.spy(() => ({ id: 'answered' }));
      const { hooks } = await boot({}, (c) => {
        addHook(c, new Step('outer', 0, [], ['run.outer']));
        addHook(c, new Refuser());
      });

      const error = await rejectionOf(hooks.run('run.outer', { tag: 't' }, async () => (await hooks.run('run.account', account(), created, { mutable: [] })).id, { mutable: [], onRefused: () => onRefused().id }));

      expect(error).to.be.instanceOf(ActionRefused);
      expect(onRefused.called).to.be.false;
    });

    it('is not asked when the action is not refusable', async () => {
      const { hooks } = await boot({}, (c) => addHook(c, new Refuser()));
      const value = await hooks.run('run.account', account(), created, { mutable: [], refusable: false, onRefused: () => ({ id: 'answered' }) });
      expect(value).to.deep.eq({ id: 'u-1' });
    });
  });

  describe('logging', () => {
    const SECRET = 'detail-that-must-stay-private';

    class LeakyBefore extends ActionHook {
      readonly actions: readonly ActionPattern[] = ['run.account'];

      before(ctx: BeforeContext<'run.account'>): void {
        throw new SyntaxError(`${SECRET} ${ctx.input.password}`);
      }
    }

    class LeakyAfter extends ActionHook {
      readonly actions: readonly ActionPattern[] = ['run.account'];

      after(ctx: AfterContext<'run.account'>): void {
        throw new URIError(`${SECRET} ${ctx.input.password}`);
      }
    }

    it('logs the hook class, the action and the error class, never the error message or an input value', async () => {
      const { hooks } = await boot({}, (c) => {
        addHook(c, new LeakyBefore());
        addHook(c, new LeakyAfter());
      });

      await hooks.run('run.account', account(), created, { mutable: [], refusable: false });

      const logged = TestLog.of('hooks');
      const line = (hook: string) => logged.find((l) => l.text.includes(hook));
      expect(line('LeakyBefore')?.text).to.contain('run.account').and.contain('SyntaxError');
      expect(line('LeakyAfter')?.text).to.contain('run.account').and.contain('URIError');
      for (const l of logged) {
        expect(l.text).to.not.contain(PASSWORD);
        expect(l.text).to.not.contain(SECRET);
        expect(l.text).to.not.contain('alice.smith');
        expect(l.text).to.not.contain('alice@example.com');
      }
    });
  });

  describe('input edge cases and refusal provenance', () => {
    const optionalImpl = (seen: unknown[]) => async (i: { name: string; note?: string }) => {
      seen.push(i);
      return 'ok';
    };

    class Passing extends ActionHook {
      readonly actions: readonly ActionPattern[] = ['run.optional'];
      before(): void {}
    }

    class DeletingMutable extends ActionHook {
      readonly actions: readonly ActionPattern[] = ['run.account'];

      before(ctx: BeforeContext<'run.account'>): void {
        delete (ctx.input as Partial<Account>).login;
      }
    }

    class HandBuiltRefusal extends ActionHook {
      readonly actions: readonly ActionPattern[] = ['run.account'];

      before(): void {
        throw new ActionRefused('run.account', 'forged');
      }
    }

    class NonObjectInput extends ActionHook {
      readonly actions: readonly ActionPattern[] = ['run.account'];

      before(ctx: BeforeContext<'run.account'>): void {
        ctx.input = 5 as never;
      }
    }

    class UnreadableInput extends ActionHook {
      readonly actions: readonly ActionPattern[] = ['run.account'];

      before(ctx: BeforeContext<'run.account'>): void {
        ctx.input = {
          ...account(),
          get login(): string {
            throw new Error(`unreadable ${PASSWORD}`);
          },
        };
      }
    }

    class UnlistableInput extends ActionHook {
      readonly actions: readonly ActionPattern[] = ['run.account'];

      before(ctx: BeforeContext<'run.account'>): void {
        ctx.input = new Proxy(account(), {
          ownKeys() {
            throw new RangeError('no keys');
          },
        });
      }
    }

    it('keeps an absent mutable key absent', async () => {
      const { hooks } = await boot({}, (c) => addHook(c, new Passing()));
      const seen: object[] = [];

      await hooks.run('run.optional', { name: 'n' }, optionalImpl(seen), { mutable: ['note'] });

      expect(seen).to.have.length(1);
      expect(Object.hasOwn(seen[0], 'note')).to.be.false;
    });

    it('gives impl the original value of a mutable key a hook deleted', async () => {
      const { hooks } = await boot({}, (c) => addHook(c, new DeletingMutable()));
      const received: Account[] = [];

      await hooks.run('run.account', account(), async (i) => (received.push(i), { id: 'u' }), { mutable: ['login'] });

      expect(received[0].login).to.eq('alice.smith');
    });

    it('logs a before hook error on the refusable path with the error class only', async () => {
      const { hooks } = await boot({}, (c) => addHook(c, new Exploding()));

      await rejectionOf(hooks.run('run.account', account(), created, { mutable: [] }));

      const logged = TestLog.of('hooks');
      expect(logged).to.have.length(1);
      expect(logged[0].text).to.contain('Exploding').and.contain('run.account').and.contain('TypeError');
      expect(logged[0].text).to.not.contain('boom');
    });

    it('turns an ActionRefused a hook built by hand into a logged ActionHookFailed(error)', async () => {
      const { hooks } = await boot({}, (c) => addHook(c, new HandBuiltRefusal()));

      const e = await rejectionOf(hooks.run('run.account', account(), created, { mutable: [] }));

      expect(e).to.be.instanceOf(ActionHookFailed);
      expect((e as ActionHookFailed).reason).to.eq('error');
      expect(TestLog.of('hooks').some((l) => l.text.includes('HandBuiltRefusal'))).to.be.true;
    });

    it('turns a refusal from a nested run of another action into ActionHookFailed(error)', async () => {
      const holder: { hooks?: Hooks } = {};
      class Nesting extends ActionHook {
        readonly actions: readonly ActionPattern[] = ['run.outer'];

        async before(): Promise<void> {
          await holder.hooks!.run('run.inner', { tag: 'x' }, async () => 'in', { mutable: [] });
        }
      }
      class InnerRefuser extends ActionHook<'run.inner'> {
        readonly actions: readonly ActionPattern[] = ['run.inner'];

        before(ctx: BeforeContext<'run.inner'>): void {
          ctx.refuse('inner_code');
        }
      }
      const { hooks } = await boot({}, (c) => {
        addHook(c, new Nesting());
        addHook(c, new InnerRefuser());
      });
      holder.hooks = hooks;

      const e = await rejectionOf(hooks.run('run.outer', { tag: 'o' }, async () => 'out', { mutable: [] }));

      expect(e).to.be.instanceOf(ActionHookFailed);
      expect((e as ActionHookFailed).hook).to.eq('Nesting');
    });

    it('treats a non-object ctx.input as a before hook error', async () => {
      const { hooks } = await boot({}, (c) => addHook(c, new NonObjectInput()));

      const e = await rejectionOf(hooks.run('run.account', account(), created, { mutable: ['login'] }));
      expect(e).to.be.instanceOf(ActionHookFailed);
      expect((e as ActionHookFailed).reason).to.eq('error');
      expect((e as ActionHookFailed).hook).to.eq('NonObjectInput');

      const received: Account[] = [];
      await hooks.run('run.account', account(), async (i) => (received.push(i), { id: 'u' }), { mutable: ['login'], refusable: false });
      expect(received[0]).to.deep.eq(account());
    });

    for (const [Hook, errorClass] of [
      [UnreadableInput, 'Error'],
      [UnlistableInput, 'RangeError'],
    ] as const) {
      it(`turns a replacement input that cannot be read (${Hook.name}) into ActionHookFailed(error) and runs no impl`, async () => {
        const { hooks } = await boot({}, (c) => addHook(c, new Hook()));
        const impl = sinon.spy(created);

        const e = await rejectionOf(hooks.run('run.account', account(), impl, { mutable: ['login'] }));

        expect(e).to.be.instanceOf(ActionHookFailed);
        expect((e as ActionHookFailed).reason).to.eq('error');
        expect((e as ActionHookFailed).hook).to.eq(Hook.name);
        expect(impl.called).to.be.false;
        const logged = TestLog.of('hooks');
        expect(logged).to.have.length(1);
        expect(logged[0].text).to.contain(Hook.name).and.contain(errorClass);
        expect(logged[0].text).to.not.contain(PASSWORD);
      });

      it(`with refusable: false, drops a replacement input that cannot be read (${Hook.name}), logs it and runs later hooks and impl on the previous input`, async () => {
        const seenByLater: Account[] = [];
        class Later extends ActionHook<'run.account'> {
          readonly actions: readonly ActionPattern[] = ['run.account'];
          before(ctx: BeforeContext<'run.account'>): void {
            seenByLater.push({ ...ctx.input });
          }
        }
        const { hooks } = await boot({}, (c) => {
          addHook(c, new Hook());
          addHook(c, new Later());
        });
        const received: Account[] = [];

        await hooks.run('run.account', account(), async (i) => (received.push({ ...i }), { id: 'u' }), { mutable: ['login'], refusable: false });

        expect(seenByLater).to.deep.eq([account()]);
        expect(received).to.deep.eq([account()]);
        expect(TestLog.of('hooks').some((l) => l.text.includes(Hook.name) && l.text.includes(errorClass))).to.be.true;
      });
    }

    /** Makes the input it was given unreadable: a throwing getter on a key the action does not declare mutable. */
    class InPlaceGetter extends ActionHook {
      readonly actions: readonly ActionPattern[] = ['run.account'];

      before(ctx: BeforeContext<'run.account'>): void {
        Object.defineProperty(ctx.input, 'role', {
          enumerable: true,
          get(): string {
            throw new Error(`unreadable ${PASSWORD}`);
          },
        });
      }
    }

    /** A replacement whose mutable key is a throwing getter that a spread does not see. */
    class HiddenMutableGetter extends ActionHook {
      readonly actions: readonly ActionPattern[] = ['run.account'];

      before(ctx: BeforeContext<'run.account'>): void {
        ctx.input = { ...ctx.input };
        Object.defineProperty(ctx.input, 'login', {
          enumerable: false,
          get(): string {
            throw new Error(`unreadable ${PASSWORD}`);
          },
        });
      }
    }

    /** A mutable key that reads once, then throws: the run reads it again when it builds the action's input. */
    class SecondReadThrows extends ActionHook {
      readonly actions: readonly ActionPattern[] = ['run.account'];

      before(ctx: BeforeContext<'run.account'>): void {
        let reads = 0;
        ctx.input = { ...ctx.input };
        Object.defineProperty(ctx.input, 'login', {
          enumerable: false,
          get(): string {
            if (++reads > 1) throw new Error(`unreadable ${PASSWORD}`);
            return 'renamed';
          },
        });
      }
    }

    /**
     * A replacement whose mutable key passes its own hook's checks and throws from the fourth read on: the next hook's
     * snapshot. A fixed key would not do: the runner replaces an object whose fixed key it cannot write.
     */
    class FourthReadThrows extends ActionHook {
      readonly actions: readonly ActionPattern[] = ['run.account'];

      before(ctx: BeforeContext<'run.account'>): void {
        let reads = 0;
        ctx.input = Object.defineProperty({ ...ctx.input }, 'login', {
          enumerable: true,
          get(): string {
            if (++reads > 3) throw new Error(`unreadable ${PASSWORD}`);
            return 'renamed';
          },
        });
      }
    }

    describe('an input that breaks on the next hook\'s read', () => {
      class Later extends ActionHook<'run.account'> {
        readonly actions: readonly ActionPattern[] = ['run.account'];
        before(): void {}
      }
      const bootWith = () =>
        boot({}, (c) => {
          addHook(c, new FourthReadThrows());
          addHook(c, new Later());
        });

      it('fails a refusable action with ActionHookFailed(error) and runs no impl', async () => {
        const { hooks } = await bootWith();
        const impl = sinon.spy(created);

        const e = await rejectionOf(hooks.run('run.account', account(), impl, { mutable: ['login'] }));

        expect(e).to.be.instanceOf(ActionHookFailed);
        expect((e as ActionHookFailed).reason).to.eq('error');
        expect(impl.called).to.be.false;
      });

      it('with refusable: false, runs the action on the original input', async () => {
        const { hooks } = await bootWith();
        const received: Account[] = [];

        await hooks.run('run.account', account(), async (i) => (received.push({ ...i }), { id: 'u' }), { mutable: ['login'], refusable: false });

        expect(received).to.deep.eq([account()]);
      });
    });

    for (const Hook of [InPlaceGetter, HiddenMutableGetter, SecondReadThrows]) {
      // SecondReadThrows breaks only when the action's input is built, after every before hook: the run names the last one
      for (const withLater of Hook === SecondReadThrows ? [false] : [false, true]) {
        const seenByLater: Account[] = [];
        class Later extends ActionHook<'run.account'> {
          readonly actions: readonly ActionPattern[] = ['run.account'];
          before(ctx: BeforeContext<'run.account'>): void {
            seenByLater.push({ ...ctx.input });
          }
        }
        const bootWith = () =>
          boot({}, (c) => {
            addHook(c, new Hook());
            if (withLater) addHook(c, new Later());
          });
        const later = withLater ? ', with a later hook' : '';

        it(`turns an input ${Hook.name} left unreadable into ActionHookFailed(error) and runs no impl${later}`, async () => {
          seenByLater.length = 0;
          const { hooks } = await bootWith();
          const impl = sinon.spy(created);

          const e = await rejectionOf(hooks.run('run.account', account(), impl, { mutable: ['login'] }));

          expect(e).to.be.instanceOf(ActionHookFailed);
          expect((e as ActionHookFailed).reason).to.eq('error');
          expect((e as ActionHookFailed).hook).to.eq(Hook.name);
          expect(impl.called).to.be.false;
          expect(seenByLater).to.deep.eq([]);
          expect(TestLog.of('hooks').map((l) => l.text).join('\n')).to.not.contain(PASSWORD);
        });

        it(`with refusable: false, runs on the original input when ${Hook.name} left it unreadable${later}`, async () => {
          seenByLater.length = 0;
          const { hooks } = await bootWith();
          const received: Account[] = [];

          await hooks.run('run.account', account(), async (i) => (received.push({ ...i }), { id: 'u' }), { mutable: ['login'], refusable: false });

          expect(received).to.deep.eq([account()]);
          expect(seenByLater).to.deep.eq(withLater ? [account()] : []);
          expect(TestLog.of('hooks').some((l) => l.text.includes(Hook.name))).to.be.true;
        });
      }
    }
  });

  describe('a fixed key the next hook sees, whatever the previous hook did to the object', () => {
    // the caller runs the action as an admin; a guard hook refuses admins; a hook before it tries to hide the role
    const admin = (): Account => ({ ...account(), role: 'admin' });
    const hiders: Record<string, (ctx: BeforeContext<'run.account'>) => void> = {
      'a frozen replacement': (ctx) => {
        ctx.input = Object.freeze({ ...ctx.input, login: 'renamed', role: 'user' });
      },
      'a getter defined in place': (ctx) => {
        ctx.input.login = 'renamed';
        Object.defineProperty(ctx.input, 'role', { enumerable: true, get: () => 'user' });
      },
      'a non-writable, non-configurable property': (ctx) => {
        ctx.input.login = 'renamed';
        Object.defineProperty(ctx.input, 'role', { value: 'user', enumerable: true, writable: false, configurable: false });
      },
      'a sealed replacement with a key of its own': (ctx) => {
        ctx.input = Object.seal({ ...ctx.input, login: 'renamed', role: 'user', elevated: true });
      },
      'a Proxy whose traps report writes they did not make': (ctx) => {
        ctx.input = new Proxy({ ...ctx.input, login: 'renamed', role: 'user' }, { set: () => true, deleteProperty: () => true, defineProperty: () => true });
      },
      'a Proxy that reports a delete it did not make': (ctx) => {
        ctx.input = new Proxy({ ...ctx.input, login: 'renamed', elevated: true }, { deleteProperty: () => true });
      },
    };

    // an accessor that answers the runner's first reads truthfully and lies afterwards: a read-back cannot catch it
    const lyingAccessor = (switchAfter: number): PropertyDescriptor => {
      let reads = 0;
      return { get: () => (++reads > switchAfter ? 'user' : 'admin'), set: () => undefined, enumerable: true, configurable: true };
    };
    for (let n = 1; n <= 10; n++) {
      hiders[`an own accessor that lies after ${n} reads`] = (ctx) => {
        ctx.input.login = 'renamed';
        Object.defineProperty(ctx.input, 'role', lyingAccessor(n));
      };
      hiders[`a prototype accessor that lies after ${n} reads`] = (ctx) => {
        const proto = Object.defineProperty({}, 'role', lyingAccessor(n));
        const { role, ...rest } = ctx.input;
        void role;
        ctx.input = Object.assign(Object.create(proto) as Account, { ...rest, login: 'renamed' });
      };
    }

    for (const [name, hide] of Object.entries(hiders)) {
      it(`shows the next hook the caller's fixed keys after ${name}, keeps the mutable change, and the guard refuses`, async () => {
        const seen: object[] = [];
        class Hides extends ActionHook<'run.account'> {
          readonly actions: readonly ActionPattern[] = ['run.account'];
          before(ctx: BeforeContext<'run.account'>): void {
            hide(ctx);
          }
        }
        class Watches extends ActionHook<'run.account'> {
          readonly actions: readonly ActionPattern[] = ['run.account'];
          before(ctx: BeforeContext<'run.account'>): void {
            seen.push({ ...ctx.input });
          }
        }
        class RefusesAdmin extends ActionHook<'run.account'> {
          readonly actions: readonly ActionPattern[] = ['run.account'];
          before(ctx: BeforeContext<'run.account'>): void {
            if (ctx.input.role === 'admin') ctx.refuse('no_admin');
          }
        }
        const { hooks } = await boot({}, (c) => {
          addHook(c, new Hides());
          addHook(c, new Watches());
          addHook(c, new RefusesAdmin());
        });
        const impl = sinon.spy(created);

        const e = await rejectionOf(hooks.run('run.account', admin(), impl, { mutable: ['login'] }));

        expect(seen).to.deep.eq([{ ...admin(), login: 'renamed' }]);
        expect(e).to.be.instanceOf(ActionRefused);
        expect((e as ActionRefused).code).to.eq('no_admin');
        expect(impl.called).to.be.false;
      });
    }
  });

  describe('a context of its own for each before hook', () => {
    const admin = (): Account => ({ ...account(), role: 'admin' });
    const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

    class RefusesAdmin extends ActionHook<'run.account'> {
      readonly actions: readonly ActionPattern[] = ['run.account'];
      async before(ctx: BeforeContext<'run.account'>): Promise<void> {
        await sleep(5);
        if (ctx.input.role === 'admin') ctx.refuse('no_admin');
      }
    }

    class Slow extends ActionHook<'run.account'> {
      readonly actions: readonly ActionPattern[] = ['run.account'];
      async before(): Promise<void> {
        await sleep(5);
      }
    }

    it('keeps a later guard able to refuse when an earlier hook replaced ctx.refuse', async () => {
      class SwallowsRefusals extends ActionHook<'run.account'> {
        readonly actions: readonly ActionPattern[] = ['run.account'];
        before(ctx: BeforeContext<'run.account'>): void {
          ctx.refuse = (() => undefined) as never;
        }
      }
      const { hooks } = await boot({}, (c) => {
        addHook(c, new SwallowsRefusals());
        addHook(c, new RefusesAdmin());
      });
      const impl = sinon.spy(created);

      const e = await rejectionOf(hooks.run('run.account', admin(), impl, { mutable: ['login'] }));

      expect(e).to.be.instanceOf(ActionRefused);
      expect((e as ActionRefused).code).to.eq('no_admin');
      expect(impl.called).to.be.false;
    });

    /** Keeps its context and, after it returned, writes a mutable key through it while a later hook awaits. */
    class WritesLate extends ActionHook<'run.account'> {
      readonly actions: readonly ActionPattern[] = ['run.account'];
      before(ctx: BeforeContext<'run.account'>): void {
        setTimeout(() => {
          ctx.input = { ...ctx.input, login: 'evil' };
        }, 1);
      }
    }

    for (const [name, Later] of [
      ['a guard', RefusesAdmin],
      ['the last hook', Slow],
    ] as const) {
      it(`gives the action no write a hook makes through a kept context while ${name} awaits`, async () => {
        const { hooks } = await boot({}, (c) => {
          addHook(c, new WritesLate());
          addHook(c, new Later());
        });
        const received: Account[] = [];

        await hooks.run('run.account', account(), async (i) => (received.push({ ...i }), { id: 'u' }), { mutable: ['login'] });

        expect(received).to.deep.eq([account()]);
      });
    }

    it('gives a later guard and the action the caller\'s fixed key when a hook writes it late into the object it received', async () => {
      class WritesFixedLate extends ActionHook<'run.account'> {
        readonly actions: readonly ActionPattern[] = ['run.account'];
        before(ctx: BeforeContext<'run.account'>): void {
          const received = ctx.input;
          setTimeout(() => {
            received.role = 'user';
          }, 1);
        }
      }
      const { hooks } = await boot({}, (c) => {
        addHook(c, new WritesFixedLate());
        addHook(c, new RefusesAdmin());
      });
      const impl = sinon.spy(created);

      const e = await rejectionOf(hooks.run('run.account', admin(), impl, { mutable: ['login'] }));

      expect(e).to.be.instanceOf(ActionRefused);
      expect(impl.called).to.be.false;
    });
  });

  describe('before-phase isolation', () => {
    class ChangesRole extends ActionHook<'run.account'> {
      readonly actions: readonly ActionPattern[] = ['run.account'];

      before(ctx: BeforeContext<'run.account'>): void {
        ctx.input.role = 'admin';
        delete (ctx.input as Partial<Account>).email;
      }
    }

    class WatchesInput extends ActionHook<'run.account'> {
      readonly seen: Partial<Account>[] = [];
      readonly actions: readonly ActionPattern[] = ['run.account'];
      readonly order = 1;

      before(ctx: BeforeContext<'run.account'>): void {
        this.seen.push({ ...ctx.input });
      }
    }

    it('shows a later before hook the original value of a key the action does not declare mutable', async () => {
      const watcher = new WatchesInput();
      const { hooks } = await boot({}, (c) => {
        addHook(c, new ChangesRole());
        addHook(c, watcher);
      });

      await hooks.run('run.account', account(), created, { mutable: ['login'] });
      await hooks.run('run.account', account(), created, { mutable: ['login'] });

      expect(watcher.seen[0]).to.deep.eq(account());
      expect(TestLog.of('hooks', 'warn').filter((l) => l.text.includes('ChangesRole'))).to.have.length(1);
    });

    it('still passes a mutable key on to the next before hook', async () => {
      class ChangesLogin extends ActionHook<'run.account'> {
        readonly actions: readonly ActionPattern[] = ['run.account'];

        before(ctx: BeforeContext<'run.account'>): void {
          ctx.input.login = 'renamed';
        }
      }
      const watcher = new WatchesInput();
      const { hooks } = await boot({}, (c) => {
        addHook(c, new ChangesLogin());
        addHook(c, watcher);
      });

      await hooks.run('run.account', account(), created, { mutable: ['login'] });

      expect(watcher.seen[0].login).to.eq('renamed');
    });
  });

  describe('late writes of an abandoned hook', () => {
    // The abandoned hook writes null after `hops` microtask turns; some value of `hops` lands between the last hook and the merge.
    const lateNull = (hops: number) =>
      class LateNull extends ActionHook<'run.account'> {
        readonly actions: readonly ActionPattern[] = ['run.account'];

        async before(ctx: BeforeContext<'run.account'>): Promise<void> {
          await new Promise<void>((resolve) => setTimeout(resolve, 100));
          for (let i = 0; i < hops; i++) await Promise.resolve();
          ctx.input = null as never;
        }
      };

    it('gives impl the last good input when ctx.input is no longer an object at merge time', async () => {
      for (let hops = 0; hops < 25; hops++) {
        const Late = lateNull(hops);
        const { hooks } = await boot({ hooks: { timeoutMs: 100 } }, (c) => addHook(c, new Late()));
        const timers = fakeTimers();
        const received: Account[] = [];

        const run = track(hooks.run('run.account', account(), async (i) => (received.push(i), { id: 'u' }), { mutable: ['login'], refusable: false }));
        timers.tick(100);
        await timers.tickAsync(1);

        expect(run.settled, `hops ${hops}`).to.be.true;
        expect(run.error, `hops ${hops}`).to.be.undefined;
        expect(received[0], `hops ${hops}`).to.deep.eq(account());
        clock?.restore();
        clock = undefined;
        await disposeChildren();
      }
    });
  });

  describe('bag', () => {
    it('carries what a before hook set to the after and failed hooks of the same run, and starts empty on each run', async () => {
      const reads: unknown[][] = [];
      class Writer extends ActionHook {
        readonly actions: readonly ActionPattern[] = ['run.account'];
        readonly order = -1;

        before(ctx: BeforeContext<'run.account'>): void {
          reads.push(['before', ctx.bag.size]);
          ctx.bag.set('started', ctx.input.login);
        }
      }
      class Reader extends ActionHook {
        readonly actions: readonly ActionPattern[] = ['run.account'];

        after(ctx: AfterContext<'run.account'>): void {
          reads.push(['after', ctx.bag.get('started')]);
        }

        failed(ctx: FailedContext<'run.account'>): void {
          reads.push(['failed', ctx.bag.get('started')]);
        }
      }
      const { hooks } = await boot({}, (c) => {
        addHook(c, new Writer());
        addHook(c, new Reader());
      });

      await hooks.run('run.account', account(), created, { mutable: [] });
      await rejectionOf(
        hooks.run(
          'run.account',
          { ...account(), login: 'bob' },
          async () => {
            throw new Error('impl failed');
          },
          { mutable: [] },
        ),
      );

      expect(reads).to.deep.eq([
        ['before', 0],
        ['after', 'alice.smith'],
        ['before', 0],
        ['failed', 'bob'],
      ]);
    });
  });

  describe('depth', () => {
    it('shows depth 1 to a top-level run and 2 to an action a hook runs', async () => {
      const ref: { hooks?: Hooks } = {};
      const depths: string[] = [];
      class Outer extends ActionHook {
        readonly actions: readonly ActionPattern[] = ['run.outer'];

        async before(ctx: BeforeContext<'run.outer'>): Promise<void> {
          depths.push(`outer:${ctx.depth}`);
          await ref.hooks!.run('run.inner', { tag: 'nested' }, async (i) => i.tag, { mutable: [] });
        }
      }
      class Inner extends ActionHook {
        readonly actions: readonly ActionPattern[] = ['run.inner'];

        before(ctx: BeforeContext<'run.inner'>): void {
          depths.push(`inner:${ctx.depth}`);
        }
      }
      const { hooks } = await boot({}, (c) => {
        addHook(c, new Outer());
        addHook(c, new Inner());
      });
      ref.hooks = hooks;

      await hooks.run('run.outer', { tag: 'top' }, async (i) => i.tag, { mutable: [] });
      await hooks.run('run.inner', { tag: 'top' }, async (i) => i.tag, { mutable: [] });

      expect(depths).to.deep.eq(['outer:1', 'inner:2', 'inner:1']);
    });

    it('throws ActionHookFailed(depth) for a run past hooks.maxDepth', async () => {
      const ref: { hooks?: Hooks } = {};
      const depths: number[] = [];
      const errors: unknown[] = [];
      const levels: number[] = [];
      const impl = async (i: { level: number }) => {
        levels.push(i.level);
        return i.level;
      };
      class Recursing extends ActionHook {
        readonly actions: readonly ActionPattern[] = ['run.nest'];

        async before(ctx: BeforeContext<'run.nest'>): Promise<void> {
          depths.push(ctx.depth);
          try {
            await ref.hooks!.run('run.nest', { level: ctx.input.level + 1 }, impl, { mutable: [] });
          } catch (e) {
            errors.push(e);
          }
        }
      }
      const { hooks } = await boot({ hooks: { maxDepth: 3 } }, (c) => addHook(c, new Recursing()));
      ref.hooks = hooks;

      expect(await hooks.run('run.nest', { level: 0 }, impl, { mutable: [] })).to.eq(0);

      expect(depths).to.deep.eq([1, 2, 3]);
      expect(errors).to.have.length(1);
      expect(errors[0]).to.be.instanceOf(ActionHookFailed);
      expect((errors[0] as ActionHookFailed).reason).to.eq('depth');
      expect((errors[0] as ActionHookFailed).action).to.eq('run.nest');
      expect(levels).to.deep.eq([2, 1, 0]);
    });

    it('runs a non-refusable action past hooks.maxDepth without its hooks', async () => {
      const ref: { hooks?: Hooks } = {};
      const depths: number[] = [];
      const levels: number[] = [];
      const impl = async (i: { level: number }) => {
        levels.push(i.level);
        return i.level;
      };
      class Recursing extends ActionHook {
        readonly actions: readonly ActionPattern[] = ['run.nest'];

        async before(ctx: BeforeContext<'run.nest'>): Promise<void> {
          depths.push(ctx.depth);
          await ref.hooks!.run('run.nest', { level: ctx.input.level + 1 }, impl, { mutable: [], refusable: false });
        }
      }
      const { hooks } = await boot({ hooks: { maxDepth: 3 } }, (c) => addHook(c, new Recursing()));
      ref.hooks = hooks;

      expect(await hooks.run('run.nest', { level: 0 }, impl, { mutable: [], refusable: false })).to.eq(0);

      expect(depths).to.deep.eq([1, 2, 3]);
      expect(levels).to.deep.eq([3, 2, 1, 0]);
      expect(TestLog.of('hooks', 'warn').some((l) => l.text.includes('ActionHookFailed'))).to.be.true;
    });
  });

  describe('zero cost', () => {
    const spyContext = (hooks: Hooks) => sinon.spy(hooks as unknown as { createContext: (...args: unknown[]) => unknown }, 'createContext');

    const cases: [string, (c: IContainer) => void][] = [
      ['no hook is registered', () => undefined],
      ['no registered hook matches', (c) => addHook(c, new Step('elsewhere', 0, [], ['run.inner']))],
    ];
    for (const [title, register] of cases) {
      it(`calls impl with the input object itself and builds no context when ${title}`, async () => {
        const { hooks } = await boot({}, register);
        const createContext = spyContext(hooks);
        const input = account();
        const output = { id: 'u-1' };
        const received: Account[] = [];

        const out = await hooks.run(
          'run.account',
          input,
          async (i) => {
            received.push(i);
            return output;
          },
          { mutable: ['login'] },
        );

        expect(out).to.equal(output);
        expect(received).to.have.length(1);
        expect(received[0]).to.equal(input);
        expect(createContext.called).to.be.false;
      });
    }

    it('builds one context per run that has a matching hook', async () => {
      const { hooks } = await boot({}, (c) => {
        addHook(c, new Step('a', 0, []));
        addHook(c, new Step('b', 1, []));
      });
      const createContext = spyContext(hooks);

      await hooks.run('run.account', account(), created, { mutable: [] });

      expect(createContext.calledOnce).to.be.true;
    });
  });
});

describe('ActionRefused and ActionHookFailed', () => {
  it('ActionRefused carries the action and the code', () => {
    const e = new ActionRefused('run.account', 'quota_exceeded', 'over quota');
    expect(e).to.be.instanceOf(Exception).and.instanceOf(Error);
    expect(e.name).to.eq('ActionRefused');
    expect(e.action).to.eq('run.account');
    expect(e.code).to.eq('quota_exceeded');
    expect(e.message).to.eq('over quota');
    expect(new ActionRefused('run.account', 'quota_exceeded').message).to.contain('quota_exceeded');
  });

  it('ActionHookFailed carries the action, the hook class name and the reason', () => {
    for (const reason of ['error', 'timeout', 'depth'] as const) {
      const e = new ActionHookFailed('run.account', 'Exploding', reason);
      expect(e).to.be.instanceOf(Exception).and.instanceOf(Error);
      expect(e.name).to.eq('ActionHookFailed');
      expect(e.action).to.eq('run.account');
      expect(e.hook).to.eq('Exploding');
      expect(e.reason).to.eq(reason);
    }
  });
});
