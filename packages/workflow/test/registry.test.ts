import 'mocha';
import { expect } from 'chai';
import { fileURLToPath } from 'node:url';
import { BindException, ClassInfo, DI, type ContainerSnapshot } from '@spinajs/di';
import { ListFromFiles, SCAN_GLOB } from '@spinajs/reflection';
import { InvalidArgument } from '@spinajs/exceptions';
import { DuplicateWorkflowDefinition, Workflow, WorkflowDefinition, WorkflowNotRegistered, WorkflowRegistry, type WorkflowOptions } from '../src/index.js';
import { bootTestEnv, disposeTestEnv } from './support/env.js';
import { rejects } from './support/rows.js';

@Workflow('reg-order')
class RegOrderV1 extends WorkflowDefinition {
  public run(): Promise<string> {
    return Promise.resolve('v1');
  }
}

@Workflow('reg-order', { version: 3, timeout: '2h' })
class RegOrderV3 extends WorkflowDefinition {
  public run(): Promise<string> {
    return Promise.resolve('v3');
  }
}

class Plain extends WorkflowDefinition {
  public run(): Promise<void> {
    return Promise.resolve();
  }
}

async function registry(): Promise<WorkflowRegistry> {
  await bootTestEnv();
  return DI.resolve(WorkflowRegistry);
}

describe('WorkflowRegistry', () => {
  let clean: ContainerSnapshot;

  before(() => {
    clean = DI.snapshot();
  });

  // takes back what a test declares: a declaration is a registration in the container
  afterEach(async () => {
    await disposeTestEnv();
    await DI.restore(clean);
  });

  it('registers @Workflow classes by name and version', async () => {
    const r = await registry();
    expect(r.find('reg-order', 1)?.target).to.equal(RegOrderV1);
    const v3 = r.find('reg-order', 3)!;
    expect([v3.name, v3.version, v3.target, v3.timeoutMs]).to.deep.equal(['reg-order', 3, RegOrderV3, 7_200_000]);
    expect(r.find('reg-order', 2)).to.equal(undefined);
    expect(r.all().filter((w) => w.name === 'reg-order').map((w) => w.version)).to.have.members([1, 3]);
  });

  it('starts new instances on the highest version unless one is named', async () => {
    const r = await registry();
    expect(r.latest('reg-order')?.version).to.equal(3);
    expect(r.resolveForStart('reg-order').version).to.equal(3);
    expect(r.resolveForStart('reg-order', 1).target).to.equal(RegOrderV1);
    expect(r.resolveForStart(RegOrderV1).version).to.equal(1);
    expect(() => r.resolveForStart('reg-order', 2)).to.throw(WorkflowNotRegistered, "workflow 'reg-order' version 2 is not registered");
    expect(() => r.resolveForStart('reg-missing')).to.throw(WorkflowNotRegistered, "workflow 'reg-missing' is not registered");
    expect(() => r.resolveForStart(Plain)).to.throw(WorkflowNotRegistered, "workflow 'Plain' is not registered");
  });

  it('refuses two classes with the same name and version', async () => {
    const [One, Two] = [class ClashOne extends Plain {}, class ClashTwo extends Plain {}];
    Workflow('reg-clash')(One);
    Workflow('reg-clash', { version: 1 })(Two);
    const err = await rejects(registry());
    expect(err).to.be.instanceOf(DuplicateWorkflowDefinition);
    expect(err.message).to.equal("workflow 'reg-clash' version 1 is declared by ClashOne and ClashTwo");
  });

  it('refuses two workflow classes of one name when the second is declared', () => {
    const declare = () => {
      class SameOrder extends Plain {}
      return SameOrder;
    };
    Workflow('reg-same-class')(declare());
    expect(() => Workflow('reg-same-class', { version: 2 })(declare())).to.throw(InvalidArgument, "workflow 'reg-same-class': another workflow class is named SameOrder too");
    class Other extends WorkflowDefinition {
      public run(): Promise<string> {
        return Promise.resolve('other');
      }
    }
    const SameOrder = { SameOrder: class extends Other {} }.SameOrder;
    expect(() => Workflow('reg-other')(SameOrder)).to.throw(BindException, 'Two different classes named SameOrder');
  });

  it('accepts one class under several names and versions, and classes without a name', async () => {
    class Shared extends Plain {}
    const anonymous = () => class extends Plain {};
    const [first, second] = [anonymous(), anonymous()];
    Workflow('reg-shared')(Shared);
    Workflow('reg-shared', { version: 2 })(Shared);
    Workflow('reg-anonymous')(first);
    Workflow('reg-anonymous', { version: 2 })(second);
    const r = await registry();
    expect([1, 2].map((v) => r.find('reg-shared', v)?.target)).to.deep.equal([Shared, Shared]);
    expect([1, 2].map((v) => r.find('reg-anonymous', v)?.target)).to.deep.equal([first, second]);
  });

  it('does not take the declaration of a base class for its subclass', async () => {
    class Child extends RegOrderV1 {}
    Workflow('reg-child')(Child);
    const r = await registry();
    expect(r.all().filter((w) => w.target === Child).map((w) => w.name)).to.deep.equal(['reg-child']);
  });

  it('finds the workflows of its directories again after the container was restored', async () => {
    // a listing of its own: @ListFromFiles keeps the first one of a process, which another test made
    class Listing extends WorkflowRegistry {
      @ListFromFiles(SCAN_GLOB, 'system.dirs.workflows')
      protected WorkflowFiles: Promise<ClassInfo<unknown>[]>;
    }
    const listed = async (): Promise<number | undefined> => {
      await bootTestEnv({ extra: { system: { dirs: { workflows: [fileURLToPath(new URL('./fixtures/workflows', import.meta.url))] } } } });
      return (await DI.resolve(Listing)).latest('reg-file')?.version;
    };
    expect(await listed()).to.equal(2);
    await disposeTestEnv();
    await DI.restore(clean);
    expect(await listed()).to.equal(2);
  });

  const invalid: [string, string, WorkflowOptions, string][] = [
    ['an invalid retry policy', 'reg-retry', { retry: { attempts: 0 } }, "workflow 'reg-retry': retry.attempts must be an integer >= 1"],
    ['an unknown backoff', 'reg-backoff', { retry: { attempts: 2, backoff: 'linear' as never } }, "workflow 'reg-backoff': retry.backoff must be fixed or exponential"],
    ['a version that is not a positive integer', 'reg-bad', { version: 0 }, "workflow 'reg-bad': version must be an integer >= 1, got 0"],
  ];
  for (const [what, name, options, message] of invalid) {
    it(`refuses ${what} when the registry resolves`, async () => {
      Workflow(name, options)(class Invalid extends Plain {});
      const err = await rejects(registry());
      expect([err.constructor, err.message]).to.deep.equal([InvalidArgument, message]);
    });
  }

  for (const name of ['', ' reg', 'reg ', 'reg\n', 'r\u0000g', 'r\u007Fg', 'r\uD800g', 'x'.repeat(129)]) {
    it(`refuses the name ${JSON.stringify(name).slice(0, 20)}`, async () => {
      Workflow(name)(class Invalid extends Plain {});
      const err = await rejects(registry());
      expect(err).to.be.instanceOf(InvalidArgument);
      expect(err.message).to.match(/^workflow name must /);
    });
  }
});
