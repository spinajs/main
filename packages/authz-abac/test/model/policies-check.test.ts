import * as chai from 'chai';
import 'mocha';
import sinon from 'sinon';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { AuthzConfigError, DefaultConditionCompiler, PermissionRegistryImpl, TRUE } from '@spinajs/authz';
import type { DecisionRequest } from '@spinajs/authz';
import type { Policy } from '../../src/contracts.js';
import { TestLog, fakeEvaluationContext, fakeModelInitContext, userPrincipal } from '@spinajs/authz-testing';
import { DI } from '@spinajs/di';
import { Log } from '@spinajs/log';

import { AbacModel, ConfigPolicyStore, DEFAULT_POLICIES_CHECK_SECONDS, MemoryPolicyStore } from '../../src/index.js';

const expect = chai.expect;

const NOW = new Date('2026-10-01T12:00:00.000Z');
const CHECK_MS = DEFAULT_POLICIES_CHECK_SECONDS * 1000;
const PACKAGE_DIR = fileURLToPath(new URL('../..', import.meta.url));

const REGISTRY = new PermissionRegistryImpl();
REGISTRY.register([{ name: 'file:read', types: ['file'] }], 'test');
REGISTRY.freeze();

const open: Policy = { id: 'open', effect: 'permit', permissions: ['file:read'], source: 'test' };
const req: DecisionRequest = { principal: userPrincipal('alice'), permission: 'file:read', resource: { type: 'file', id: 'f1' }, env: { now: NOW } };

async function permits(m: AbacModel): Promise<boolean> {
  const vote = await m.evaluate(req, fakeEvaluationContext({ now: NOW, permissions: REGISTRY, conditions: new DefaultConditionCompiler() }));
  return vote.permitWhen === TRUE;
}

/** `permits`, or 'refused' when the model cannot decide (the engine makes that a model_error deny). */
const decided = (m: AbacModel): Promise<boolean | 'refused'> => permits(m).catch(() => 'refused' as const);

// The check reads the versions in promise jobs after its timer fired; setImmediate is not faked.
const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/** The next `store.load()` takes its snapshot when called and resolves only on the returned release. */
function holdNextLoad(store: MemoryPolicyStore): () => void {
  const load = store.load.bind(store);
  let release = (): void => undefined;
  store.load = () => {
    const before = load();
    store.load = load;
    return new Promise((resolve) => {
      release = () => resolve(before);
    });
  };
  return () => release();
}

/** A store whose `version()` and `load()` fail while `down` is set. */
function outage(store: MemoryPolicyStore): { down: boolean } {
  const state = { down: false };
  const version = store.version.bind(store);
  const load = store.load.bind(store);
  store.version = () => (state.down ? Promise.reject(new Error('db down')) : version());
  store.load = () => (state.down ? Promise.reject(new Error('db down')) : load());
  return state;
}

describe('authz-abac: AbacModel checks its stores (cache.policiesCheckSeconds)', () => {
  let clock: sinon.SinonFakeTimers;
  const models: AbacModel[] = [];

  async function initialised(store: MemoryPolicyStore | ConfigPolicyStore, config: Readonly<Record<string, unknown>> = {}): Promise<AbacModel> {
    const m = new AbacModel({ stores: [store] });
    models.push(m);
    await m.init(fakeModelInitContext({ permissions: REGISTRY, config }));
    return m;
  }

  beforeEach(() => {
    clock = sinon.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  });

  afterEach(async () => {
    for (const m of models.splice(0)) await m.dispose();
    clock.restore();
  });

  it('drops a policy deleted in its store, with no invalidation, at the next check: 60 s by default', async () => {
    const store = new MemoryPolicyStore([open]);
    const m = await initialised(store);
    expect(await permits(m)).to.equal(true);
    store.delete('open');

    await clock.tickAsync(CHECK_MS - 1);
    await settle();
    expect(await permits(m), 'before the interval').to.equal(true);
    await clock.tickAsync(1);
    await settle();
    expect(await permits(m), 'after the interval').to.equal(false);
  });

  it('reads only the versions while they stay the same', async () => {
    const store = new MemoryPolicyStore([open]);
    const m = await initialised(store);
    const load = sinon.spy(store, 'load');
    const version = sinon.spy(store, 'version');

    await clock.tickAsync(3 * CHECK_MS);
    await settle();

    expect([version.callCount, load.callCount]).to.deep.equal([3, 0]);
    expect(m.version()).to.match(/#0$/);
  });

  it('labels a load with the versions read before it, so a write during the load is loaded at the next check', async () => {
    const store = new MemoryPolicyStore([open]);
    const load = store.load.bind(store);
    let writeAfterRead = true;
    store.load = async () => {
      const policies = await load();
      if (writeAfterRead) store.delete('open');
      writeAfterRead = false;
      return policies;
    };
    const m = await initialised(store);
    expect(await permits(m), 'the load read the policy before the delete').to.equal(true);

    await clock.tickAsync(CHECK_MS);
    await settle();

    expect(await permits(m)).to.equal(false);
  });

  it('keeps the versions of the policies it serves: a read inside a transaction, never adopted, labels nothing', async () => {
    const store = new MemoryPolicyStore([open]);
    const m = await initialised(store);
    let inside = false;
    store.inTransaction = () => inside;
    const releaseOutside = holdNextLoad(store);
    m.invalidate(['policy']);
    await settle();
    // A write no invalidation announces, made after the shared reload read the versions and the policies.
    store.delete('open');
    const releaseInside = holdNextLoad(store);
    inside = true;
    const insideAnswer = permits(m);
    await settle();
    inside = false;
    releaseOutside();
    await settle();
    // The read inside the transaction lands after the shared reload was adopted.
    releaseInside();
    expect(await insideAnswer, 'the transaction reads for itself').to.equal(false);
    expect(await permits(m), 'outside: the adopted reload, read before the delete').to.equal(true);

    await clock.tickAsync(CHECK_MS);
    await settle();

    expect(await permits(m)).to.equal(false);
  });

  it('0 switches the check off: no timer, and a direct write waits for an invalidation', async () => {
    const store = new MemoryPolicyStore([open]);
    const m = await initialised(store, { cache: { policiesCheckSeconds: 0 } });
    expect(clock.countTimers()).to.equal(0);
    store.delete('open');

    await clock.tickAsync(10 * CHECK_MS);
    await settle();
    expect(await permits(m)).to.equal(true);
    m.invalidate(['policy:open']);
    expect(await permits(m)).to.equal(false);
  });

  it('starts no check over config stores only, and ends the check with dispose', async () => {
    await initialised(new ConfigPolicyStore([open]));
    expect(clock.countTimers()).to.equal(0);
    const m = await initialised(new MemoryPolicyStore([open]));
    expect(clock.countTimers()).to.equal(1);

    await m.dispose();

    expect(clock.countTimers()).to.equal(0);
  });

  it('refuses a check interval that is not a finite number of seconds', async () => {
    const m = new AbacModel({ stores: [new MemoryPolicyStore([open])] });
    let error: unknown;
    await m.init(fakeModelInitContext({ permissions: REGISTRY, config: { cache: { policiesCheckSeconds: 'soon' } } })).catch((e: unknown) => {
      error = e;
    });
    expect(error).to.be.instanceOf(AuthzConfigError).and.have.property('message', 'authz.abac.cache.policiesCheckSeconds must be a finite number of seconds');
  });
});

// CZ1-D9 = C with N = 2 (a proposal): one failed version read keeps the loaded policies, the second in a row reloads.
describe('authz-abac: the store check when a version cannot be read', () => {
  let clock: sinon.SinonFakeTimers;
  const models: AbacModel[] = [];
  const warned = (): string[] => TestLog.lines.filter((l) => l.level === 'warn' && l.logger === 'authz-abac').map((l) => l.message);

  async function initialised(store: MemoryPolicyStore): Promise<AbacModel> {
    const m = new AbacModel({ stores: [store] });
    models.push(m);
    await m.init(fakeModelInitContext({ permissions: REGISTRY, config: {} }));
    return m;
  }

  // Registered last, so it wins over a Log another test file registered.
  before(() => DI.register(TestLog).as(Log));
  after(() => {
    DI.uncache(TestLog);
    DI.unregister(TestLog);
    TestLog.clear();
  });

  beforeEach(() => {
    TestLog.clear();
    clock = sinon.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  });

  afterEach(async () => {
    for (const m of models.splice(0)) await m.dispose();
    clock.restore();
  });

  it('keeps serving after one failed read and warns; the second failed read in a row fails closed', async () => {
    const store = new MemoryPolicyStore([open]);
    const state = outage(store);
    const m = await initialised(store);
    state.down = true;

    await clock.tickAsync(CHECK_MS);
    await settle();
    expect(await decided(m), 'after one failed read').to.equal(true);
    expect(warned()).to.deep.equal(['abac model abac: the version of policy store memory cannot be read (Error); after 2 checks in a row that cannot read it, every check reloads the stores until it can']);

    await clock.tickAsync(CHECK_MS);
    await settle();
    expect(await decided(m), 'after the second').to.equal('refused');
    expect(warned(), 'one warning per outage').to.have.length(1);

    state.down = false;
    expect(await decided(m), 'the store answers again').to.equal(true);
  });

  it('a good read between two failed reads starts the count again', async () => {
    const store = new MemoryPolicyStore([open]);
    const state = outage(store);
    const m = await initialised(store);

    state.down = true;
    await clock.tickAsync(CHECK_MS);
    await settle();
    state.down = false;
    await clock.tickAsync(CHECK_MS);
    await settle();
    state.down = true;
    await clock.tickAsync(CHECK_MS);
    await settle();

    expect(await decided(m)).to.equal(true);
    expect(warned(), 'a new outage after a good read').to.have.length(2);
  });

  it('reloads the stores from the second failed read on when only the version cannot be read', async () => {
    const store = new MemoryPolicyStore([open]);
    const m = await initialised(store);
    store.version = () => Promise.reject(new Error('db down'));
    store.delete('open');

    await clock.tickAsync(CHECK_MS);
    await settle();
    expect(await permits(m), 'after one failed read').to.equal(true);
    await clock.tickAsync(CHECK_MS);
    await settle();
    expect(await permits(m), 'after the second').to.equal(false);
  });

  it('checks policies loaded while only the version failed once the version reads again: a later delete stops granting at the next check', async () => {
    const store = new MemoryPolicyStore([open]);
    const m = await initialised(store);
    const version = store.version.bind(store);
    store.version = () => Promise.reject(new Error('db down'));
    await clock.tickAsync(2 * CHECK_MS);
    await settle();
    expect(await permits(m), 'reloaded without store versions').to.equal(true);
    store.version = version;
    await clock.tickAsync(CHECK_MS);
    await settle();
    store.delete('open');
    await clock.tickAsync(CHECK_MS);
    await settle();
    expect(await permits(m)).to.equal(false);
  });

  it('names the store and the error class in its warning, never the error message, which can quote a policy', async () => {
    const store = new MemoryPolicyStore([open]);
    await initialised(store);
    store.version = () => Promise.reject(new Error('db down: open file:read'));

    await clock.tickAsync(5 * CHECK_MS);
    await settle();

    expect(warned()).to.have.length(1);
    expect(warned()[0]).to.not.include('open file:read');
  });
});

/** A Log whose warning cannot be written, as a logger that fails at its sink. */
class ThrowingLog extends TestLog {
  override warn(): never {
    throw new Error('log down');
  }
}

describe('authz-abac: the store check when its warning cannot be written', () => {
  let clock: sinon.SinonFakeTimers;

  before(() => DI.register(ThrowingLog).as(Log));
  after(() => {
    DI.uncache(ThrowingLog);
    DI.unregister(ThrowingLog);
  });
  beforeEach(() => {
    clock = sinon.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  });
  afterEach(() => clock.restore());

  it('counts the failed read all the same: the second in a row still fails closed', async () => {
    const store = new MemoryPolicyStore([open]);
    const state = outage(store);
    const m = new AbacModel({ stores: [store] });
    await m.init(fakeModelInitContext({ permissions: REGISTRY, config: {} }));
    try {
      state.down = true;
      await clock.tickAsync(2 * CHECK_MS);
      await settle();
      expect(await decided(m)).to.equal('refused');
    } finally {
      await m.dispose();
    }
  });
});

describe('authz-abac: a version read that never settles', () => {
  let clock: sinon.SinonFakeTimers;
  afterEach(() => clock.restore());

  it('stops serving the loaded policies within two and a half intervals', async () => {
    clock = sinon.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
    const store = new MemoryPolicyStore([open]);
    const m = new AbacModel({ stores: [store] });
    await m.init(fakeModelInitContext({ permissions: REGISTRY, config: {} }));
    try {
      store.version = () => new Promise(() => undefined);
      store.delete('open');

      await clock.tickAsync(2.5 * CHECK_MS);
      await settle();
      // Answered from the old policies, or held for the reload that the second failed read started.
      const answer = permits(m);
      await clock.tickAsync(CHECK_MS / 2);
      await settle();

      expect(await answer).to.equal(false);
    } finally {
      await m.dispose();
    }
  });

  it('counts a version read that has not settled within an interval as a failed read, and does not let it hold the load', async () => {
    clock = sinon.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
    const store = new MemoryPolicyStore([open]);
    const m = new AbacModel({ stores: [store] });
    await m.init(fakeModelInitContext({ permissions: REGISTRY, config: {} }));
    try {
      store.version = () => new Promise(() => undefined);
      store.delete('open');

      await clock.tickAsync(6 * CHECK_MS);
      await settle();

      expect(await permits(m)).to.equal(false);
    } finally {
      await m.dispose();
    }
  });
});

// The authz host disposes a model no domain uses any more and initialises it again when a later domain lists it.
describe('authz-abac: a model initialised again after dispose', () => {
  let clock: sinon.SinonFakeTimers;
  const models: AbacModel[] = [];
  const ctx = () => fakeModelInitContext({ permissions: REGISTRY, config: {} });
  const warned = (): string[] => TestLog.lines.filter((l) => l.level === 'warn' && l.logger === 'authz-abac').map((l) => l.message);

  async function initialised(store: MemoryPolicyStore, options: { retryMs?: number } = {}): Promise<AbacModel> {
    const m = new AbacModel({ stores: [store], ...options });
    models.push(m);
    await m.init(ctx());
    return m;
  }

  /** A store whose load fails while `down` is set, and counts its loads. */
  function flaky(store: MemoryPolicyStore): { down: boolean; loads: number } {
    const state = { down: false, loads: 0 };
    const load = store.load.bind(store);
    store.load = () => {
      state.loads++;
      return state.down ? Promise.reject(new Error('db down')) : load();
    };
    return state;
  }

  before(() => DI.register(TestLog).as(Log));
  after(() => {
    DI.uncache(TestLog);
    DI.unregister(TestLog);
    TestLog.clear();
  });

  beforeEach(() => {
    TestLog.clear();
    clock = sinon.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
  });

  afterEach(async () => {
    for (const m of models.splice(0)) await m.dispose();
    clock.restore();
  });

  it('checks its stores again: a policy deleted with no invalidation stops granting at the next check', async () => {
    const store = new MemoryPolicyStore([open]);
    const m = await initialised(store);
    await m.dispose();
    await m.init(ctx());
    store.delete('open');

    await clock.tickAsync(CHECK_MS);
    await settle();

    expect(await permits(m)).to.equal(false);
  });

  it('runs one check timer after init, dispose, init, also when init does not wait for dispose, and after two inits or two disposes in a row', async () => {
    const m = await initialised(new MemoryPolicyStore([open]));
    const disposing = m.dispose();
    await m.init(ctx());
    await disposing;
    expect(clock.countTimers(), 'init, dispose, init').to.equal(1);
    await m.init(ctx());
    expect(clock.countTimers(), 'init twice').to.equal(1);
    await m.dispose();
    await m.dispose();
    expect(clock.countTimers(), 'dispose twice').to.equal(0);
    await m.init(ctx());
    expect(clock.countTimers(), 'init after two disposes').to.equal(1);
  });

  it('reloads its stores once per invalidation, and the removed policy stops granting', async () => {
    const store = new MemoryPolicyStore([open]);
    const m = await initialised(store);
    m.invalidate(['policy']);
    await m.dispose();
    await m.init(ctx());
    expect(m.version(), 'generation kept, moved once by dispose').to.match(/#2$/);
    const load = sinon.spy(store, 'load');
    store.delete('open');

    m.invalidate(['policy:open']);

    expect(await permits(m)).to.equal(false);
    expect(load.callCount).to.equal(1);
  });

  it('loads its stores at the second init and checks against the versions read then', async () => {
    const store = new MemoryPolicyStore([open]);
    const m = await initialised(store);
    await m.dispose();
    store.delete('open');
    await m.init(ctx());
    expect(await permits(m), 'loaded at the second init').to.equal(false);
    const load = sinon.spy(store, 'load');
    const version = sinon.spy(store, 'version');

    await clock.tickAsync(CHECK_MS);
    await settle();

    expect([version.callCount, load.callCount]).to.deep.equal([1, 0]);
  });

  it('keeps the versions of the second init when a load of the first life lands after it and is dropped', async () => {
    const store = new MemoryPolicyStore([open]);
    const m = await initialised(store);
    const release = holdNextLoad(store);
    m.invalidate(['policy']);
    await settle();
    store.delete('open');
    await m.dispose();
    await m.init(ctx());
    release();
    await settle();
    const load = sinon.spy(store, 'load');
    const version = sinon.spy(store, 'version');

    await clock.tickAsync(CHECK_MS);
    await settle();

    expect([version.callCount, load.callCount], 'one interval with no store write').to.deep.equal([1, 0]);
    expect(await permits(m)).to.equal(false);
  });

  it('bounds a version read that never settles', async () => {
    const store = new MemoryPolicyStore([open]);
    const m = await initialised(store);
    await m.dispose();
    await m.init(ctx());
    store.version = () => new Promise(() => undefined);
    store.delete('open');

    await clock.tickAsync(6 * CHECK_MS);
    await settle();

    expect(await permits(m)).to.equal(false);
  });

  it('warns again for an outage that goes on into the second boot', async () => {
    const store = new MemoryPolicyStore([open]);
    const m = await initialised(store);
    store.version = () => Promise.reject(new Error('db down'));
    await clock.tickAsync(CHECK_MS);
    await settle();
    await m.dispose();
    await m.init(ctx());

    await clock.tickAsync(CHECK_MS);
    await settle();

    expect(warned()).to.have.length(2);
  });

  it('counts the failed version reads of the second life only', async () => {
    const store = new MemoryPolicyStore([open]);
    const state = outage(store);
    const m = await initialised(store);
    state.down = true;
    await clock.tickAsync(CHECK_MS);
    await settle();
    await m.dispose();
    state.down = false;
    await m.init(ctx());
    state.down = true;

    await clock.tickAsync(CHECK_MS);
    await settle();

    expect(await decided(m), 'one failed read in this life').to.equal(true);
  });

  it('starts current after a first life that ended on a failed reload: no load is due and the check runs', async () => {
    const store = new MemoryPolicyStore([open]);
    const state = flaky(store);
    const m = await initialised(store);
    state.down = true;
    m.invalidate(['policy']);
    expect(await decided(m)).to.equal('refused');
    await m.dispose();
    state.down = false;
    await m.init(ctx());
    state.loads = 0;
    const version = sinon.spy(store, 'version');

    expect(m.version(), 'no load due').to.not.match(/~$/);
    expect(await permits(m)).to.equal(true);
    await clock.tickAsync(CHECK_MS);
    await settle();

    expect([version.callCount, state.loads]).to.deep.equal([1, 0]);
  });

  it('retries a failed reload after retryMs, not after the backoff its first life reached', async () => {
    const store = new MemoryPolicyStore([open]);
    const state = flaky(store);
    const m = await initialised(store, { retryMs: 1000 });
    state.down = true;
    m.invalidate(['policy']);
    // Fails at 0, 1000, 3000 and 7000 ms: the next retry would wait 16 s.
    await clock.tickAsync(7000);
    await settle();
    await m.dispose();
    state.down = false;
    await m.init(ctx());
    state.down = true;
    state.loads = 0;

    m.invalidate(['policy']);
    await settle();
    await clock.tickAsync(1000);
    await settle();

    expect(state.loads).to.equal(2);
  });

  it('lets a dispose during the second init win: no check starts', async () => {
    const store = new MemoryPolicyStore([open]);
    const m = await initialised(store);
    await m.dispose();
    const release = holdNextLoad(store);

    const init = m.init(ctx());
    await settle();
    await m.dispose();
    release();
    await init;

    expect(clock.countTimers()).to.equal(0);
  });

  it('lets no load of the first life land over what the second init loaded', async () => {
    const store = new MemoryPolicyStore([open]);
    const m = await initialised(store);
    const release = holdNextLoad(store);
    m.invalidate(['policy']);
    await settle();
    store.delete('open');
    m.invalidate(['policy:open']);
    await m.dispose();
    await m.init(ctx());
    release();
    await settle();
    await settle();

    expect(await permits(m)).to.equal(false);
  });

  it('lets the load of a first init still running at dispose not land over the second init', async () => {
    const store = new MemoryPolicyStore([open]);
    const m = new AbacModel({ stores: [store] });
    models.push(m);
    const release = holdNextLoad(store);
    const first = m.init(ctx());
    await settle();
    store.delete('open');
    await m.dispose();
    await m.init(ctx());
    release();
    await first;
    await settle();

    expect(await permits(m)).to.equal(false);
  });

  it('lets the load of init not land over a reload an invalidation during init started later', async () => {
    const store = new MemoryPolicyStore([open]);
    const m = new AbacModel({ stores: [store] });
    models.push(m);
    const release = holdNextLoad(store);
    const init = m.init(ctx());
    await settle();
    store.delete('open');
    m.invalidate(['policy:open']);
    await settle();
    release();
    await init;
    await settle();

    expect(await permits(m)).to.equal(false);
  });

  it('between dispose and the second init answers from the policies it loaded last and takes no invalidation', async () => {
    const store = new MemoryPolicyStore([open]);
    const m = await initialised(store);
    await m.dispose();
    store.delete('open');

    m.invalidate(['policy']);
    await clock.tickAsync(CHECK_MS);
    await settle();

    expect(await permits(m)).to.equal(true);
  });
});

describe('authz-abac: the store check in a process of its own', () => {
  it('drops the deleted policy there too, and lets the process exit', function () {
    this.timeout(60_000);
    // Runs the source through the loader of this suite, so a stale lib/ cannot pass it.
    const script = `
      import { DefaultConditionCompiler, PermissionRegistryImpl, TRUE } from '@spinajs/authz';
      import { fakeEvaluationContext, fakeModelInitContext, userPrincipal } from '@spinajs/authz-testing';
      import { AbacModel, MemoryPolicyStore } from './src/index.js';
      const registry = new PermissionRegistryImpl();
      registry.register([{ name: 'file:read', types: ['file'] }], 'test');
      registry.freeze();
      const store = new MemoryPolicyStore([{ id: 'open', effect: 'permit', permissions: ['file:read'], source: 'test' }]);
      const model = new AbacModel({ stores: [store] });
      await model.init(fakeModelInitContext({ permissions: registry, config: { cache: { policiesCheckSeconds: 0.05 } } }));
      const now = new Date();
      const ctx = fakeEvaluationContext({ now, permissions: registry, conditions: new DefaultConditionCompiler() });
      const req = { principal: userPrincipal('alice'), permission: 'file:read', resource: { type: 'file', id: 'f1' }, env: { now } };
      const before = (await model.evaluate(req, ctx)).permitWhen === TRUE;
      store.delete('open');
      await new Promise((resolve) => setTimeout(resolve, 500));
      const after = (await model.evaluate(req, ctx)).permitWhen === TRUE;
      console.log(JSON.stringify({ before, after }));
    `;

    const loader = ['--experimental-specifier-resolution=node', '--loader=ts-node/esm'];
    const run = spawnSync(process.execPath, [...loader, '--input-type=module', '-e', script], { cwd: PACKAGE_DIR, encoding: 'utf8', timeout: 50_000, env: { ...process.env, TS_NODE_PROJECT: 'tsconfig.json' } });

    expect(run.error, 'the process did not exit on its own').to.equal(undefined);
    expect(run.status, run.stderr).to.equal(0);
    expect(run.stdout.trim().split('\n').at(-1)).to.equal('{"before":true,"after":false}');
  });
});
