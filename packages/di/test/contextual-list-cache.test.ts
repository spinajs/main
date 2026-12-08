import 'mocha';
import { expect } from 'chai';
import { AsyncService, Container, NewInstance, PerChildInstance, PerInstance, PerInstanceCheck } from '../src/index.js';

interface Target {
  name: string;
}

let built: string[];
abstract class Mw {}
class Global extends Mw {
  constructor() {
    super();
    built.push('global');
  }
}
class ForA extends Mw {
  constructor() {
    super();
    built.push('a');
  }
}
class ForB extends Mw {
  constructor() {
    super();
    built.push('b');
  }
}

const forA = Array.ofType(Mw).for<Target>({ name: 'a' });
const forB = Array.ofType(Mw).for<Target>({ name: 'b' });

const setup = () => {
  built = [];
  const c = new Container();
  c.register(Global).as(Mw);
  c.register(ForA).as(Mw, { when: (t: Target) => t.name === 'a' });
  c.register(ForB).as(Mw, { when: (t: Target) => t.name === 'b' });
  return c;
};

/** Counts the elements a container resolves one by one: each goes through extractDescriptor(). */
const countDescriptors = (c: Container) => {
  const counter = { calls: 0 };
  const extract = c.extractDescriptor.bind(c);
  c.extractDescriptor = (type, options) => {
    counter.calls++;
    return extract(type, options);
  };
  return counter;
};

const sameNameWarnings = async (run: () => void): Promise<Error[]> => {
  const seen: Error[] = [];
  const listener = (warning: Error & { code?: string }) => {
    if (warning.code === 'SPINAJS_DI_SAME_NAME') seen.push(warning);
  };
  process.on('warning', listener);
  try {
    run();
    // process.emitWarning delivers on a later tick
    await new Promise((resolve) => setImmediate(resolve));
  } finally {
    process.off('warning', listener);
  }
  return seen;
};

const names = (list: unknown[]) => list.map((i) => (i as object).constructor.name);

describe('contextual list: instances of the cached plain list', () => {
  it('takes the singletons of the cached plain list without resolving them again', () => {
    const c = setup();
    const all = c.resolve(Array.ofType(Mw));
    const counter = countDescriptors(c);

    const list = c.resolve(forA);

    expect(counter.calls).to.equal(0);
    expect(list[0]).to.equal(all[0]);
    expect(list[1]).to.equal(all[1]);
  });

  it('returns the same instances in the same order as a contextual resolve that builds them', () => {
    const cold = setup().resolve(forA);
    expect(built).to.deep.equal(['global', 'a']);

    const c = setup();
    const all = c.resolve(Array.ofType(Mw));
    const warm = c.resolve(forA);
    expect(names(warm)).to.deep.equal(names(cold));
    expect(warm).to.have.ordered.members([all[0], all[1]]);
    expect(built).to.deep.equal(['global', 'a', 'b']);
  });

  it('evaluates each condition once per resolve and builds nothing that does not match', () => {
    let calls = 0;
    built = [];
    const c = new Container();
    c.register(Global).as(Mw);
    c.register(ForA).as(Mw, {
      when: (t: Target) => {
        calls++;
        return t.name === 'a';
      },
    });
    c.resolve(forA);
    c.resolve(forA);
    c.resolve(forB);

    expect(calls).to.equal(3);
    expect(built).to.deep.equal(['global', 'a']);
  });

  it('still builds @NewInstance and factory elements on every resolve', () => {
    @NewInstance()
    class Fresh extends Mw {}

    const c = setup();
    c.register(Fresh).as(Mw);
    c.register(() => ({ made: true })).as(Mw);
    c.resolve(Array.ofType(Mw));

    const first = c.resolve(forA) as unknown[];
    const second = c.resolve(forA) as unknown[];

    expect(names(first)).to.deep.equal(['Global', 'ForA', 'Fresh', 'Object']);
    expect(first[0]).to.equal(second[0]);
    expect(first[1]).to.equal(second[1]);
    expect(first[2]).to.not.equal(second[2]);
    expect(first[3]).to.not.equal(second[3]);
  });

  it('checks a @PerInstanceCheck element against the options of each resolve', () => {
    @PerInstanceCheck()
    class Checked extends Mw {
      constructor(public readonly Name: string) {
        super();
      }

      public __checkInstance__(options: unknown[]) {
        return options?.[0] === this.Name;
      }
    }

    const c = setup();
    c.register(Checked).as(Mw);
    c.resolve(Array.ofType(Mw), ['x']);

    const x = c.resolve(forA, ['x']).find((i) => i instanceof Checked);
    const y = c.resolve(forA, ['y']).find((i) => i instanceof Checked);

    expect(x).to.be.instanceOf(Checked);
    expect((y as Checked).Name).to.equal('y');
    expect(x).to.not.equal(y);
  });

  it('includes a matching class registered after the plain list was cached', () => {
    class LateA extends Mw {}
    class LateB extends Mw {}

    const c = setup();
    const all = c.resolve(Array.ofType(Mw));
    c.register(LateA).as(Mw, { when: (t: Target) => t.name === 'a' });
    c.register(LateB).as(Mw, { when: (t: Target) => t.name === 'b' });

    const list = c.resolve(forA);

    expect(names(list)).to.deep.equal(['Global', 'ForA', 'LateA']);
    expect(list[0]).to.equal(all[0]);
    expect(c.isResolved(LateB)).to.equal(false);
  });

  it('leaves out a class unregistered after the plain list was cached', () => {
    const c = setup();
    c.resolve(Array.ofType(Mw));
    c.unregister(Mw, ForA);

    expect(names(c.resolve(forA))).to.deep.equal(['Global']);
  });

  it('resolves an override registered after the plain list was cached', () => {
    class ForAOverride extends ForA {}

    const c = setup();
    const all = c.resolve(Array.ofType(Mw));
    c.register(ForAOverride).as(ForA);

    const list = c.resolve(forA);

    expect(names(list)).to.deep.equal(['Global', 'ForAOverride']);
    expect(list[0]).to.equal(all[0]);
    expect(c.resolve(forA)[1]).to.equal(list[1]);
  });

  it('keeps a subclass registered beside its base class apart from it', () => {
    class SubA extends ForA {}

    const c = setup();
    c.register(SubA).as(Mw, { when: (t: Target) => t.name === 'a' });
    const all = c.resolve(Array.ofType(Mw));

    const list = c.resolve(forA);

    expect(names(list)).to.deep.equal(['Global', 'ForA', 'SubA']);
    expect(list).to.have.ordered.members([all[0], all[1], all[3]]);
  });

  it('shares a class registered under two keys between both lists', () => {
    abstract class Other {}

    const c = setup();
    c.register(ForA).as(Other);
    const other = c.resolve(Array.ofType(Other));
    c.resolve(Array.ofType(Mw));

    expect(c.resolve(forA)[1]).to.equal(other[0]);
  });

  it('keeps the plain list in registration order when unregistering moved the slots of cached elements', () => {
    class First extends Mw {}
    class Second extends Mw {}
    class Late extends Mw {}

    const c = new Container();
    c.register(First).as(Mw);
    c.register(Second).as(Mw);
    c.register(ForA).as(Mw);
    c.register(ForB).as(Mw);
    built = [];
    c.resolve(Array.ofType(Mw));
    c.unregister(Mw, First);
    c.unregister(Mw, Second);
    c.register(Late).as(Mw);

    expect(names(c.resolve(forA))).to.deep.equal(['ForA', 'ForB', 'Late']);
    expect(names(c.resolve(Array.ofType(Mw))).slice(2)).to.deep.equal(['ForA', 'ForB', 'Late']);
  });

  it('builds a new instance of a class uncached after the plain list was cached', () => {
    const c = setup();
    const all = c.resolve(Array.ofType(Mw));
    c.uncache(ForA);

    const list = c.resolve(forA);

    expect(list[0]).to.equal(all[0]);
    expect(list[1]).to.be.instanceOf(ForA);
    expect(list[1]).to.not.equal(all[1]);
  });

  it('builds every element again after clearCache()', () => {
    const c = setup();
    const before = c.resolve(forA);
    c.clearCache();

    const after = c.resolve(forA);

    expect(names(after)).to.deep.equal(['Global', 'ForA']);
    expect(after[0]).to.not.equal(before[0]);
    expect(after[1]).to.not.equal(before[1]);
  });

  it('keeps the plain list whole and in order', () => {
    const c = setup();
    const all = c.resolve(Array.ofType(Mw));
    c.resolve(forA);
    c.resolve(forB);

    expect(c.resolve(Array.ofType(Mw))).to.equal(all);
    expect(names(all)).to.deep.equal(['Global', 'ForA', 'ForB']);
  });

  it('returns the instances of the parent list in a child container', () => {
    const parent = setup();
    const all = parent.resolve(Array.ofType(Mw));

    const list = parent.child().resolve(forB);

    expect(list).to.have.ordered.members([all[0], all[2]]);
  });

  it('keeps the instances of an isolating child apart from the parent', () => {
    const parent = setup();
    const all = parent.resolve(Array.ofType(Mw));
    const child = parent.child({ isolateSingletons: true });
    const own = child.resolve(Array.ofType(Mw));

    const list = child.resolve(forB);

    expect(list).to.have.ordered.members([own[0], own[2]]);
    expect(list[0]).to.not.equal(all[0]);
  });

  it('takes cached @PerChildInstance and @PerInstance elements when the owner resolves its own list', () => {
    @PerChildInstance()
    class Scoped extends Mw {}
    @PerInstance()
    class Each extends Mw {}

    const c = setup();
    c.register(Scoped).as(Mw, { when: (t: Target) => t.name === 'a' });
    c.register(Each).as(Mw, { when: (t: Target) => t.name === 'a' });
    const all = c.resolve(Array.ofType(Mw));
    const counter = countDescriptors(c);

    const first = c.resolve(forA);
    const second = c.resolve(forA);

    expect(counter.calls).to.equal(0);
    expect(names(first)).to.deep.equal(['Global', 'ForA', 'Scoped', 'Each']);
    expect(first).to.have.ordered.members([all[0], all[1], all[3], all[4]]);
    expect(second).to.have.ordered.members(first);
  });

  it('warns at the same resolve as before when a cached class is replaced by another class of its name', async () => {
    const dupClass = () =>
      class Dup extends Mw {
        public readonly made = Symbol('instance');
      };
    const Dup1 = dupClass();
    const Dup2 = dupClass();

    const c = setup();
    c.register(Dup1).as(Mw, { when: (t: Target) => t.name === 'a' });
    const all = c.resolve(Array.ofType(Mw));
    const onRegister = await sameNameWarnings(() => c.register(Dup2).as(Mw, { replace: true, when: (t: Target) => t.name === 'a' }));

    let list: Mw[] = [];
    const onResolve = await sameNameWarnings(() => (list = c.resolve(forA)));

    expect(onRegister).to.have.length(0);
    expect(onResolve).to.have.length(1);
    expect(list[list.length - 1]).to.equal(all[3]);
    expect(list[list.length - 1]).to.be.instanceOf(Dup1);
  });

  it('keeps a @PerChildInstance element per child when a child resolves the list of its parent', () => {
    @PerChildInstance()
    class Scoped extends Mw {}

    const parent = setup();
    parent.register(Scoped).as(Mw, { when: (t: Target) => t.name === 'a' });
    const first = parent.child();
    const second = parent.child();
    first.resolve(Array.ofType(Mw));

    const one = first.resolve(forA);
    const again = first.resolve(forA);
    const other = second.resolve(forA);

    expect(names(one)).to.deep.equal(['Global', 'ForA', 'Scoped']);
    expect(again[2]).to.equal(one[2]);
    expect(other[2]).to.not.equal(one[2]);
    expect(other[0]).to.equal(one[0]);
  });

  it('returns the settled async elements of the plain list as an array, not a promise', async () => {
    class Store extends AsyncService {}
    class UsersStore extends Store {}
    class OrdersStore extends Store {}

    const c = new Container();
    c.register(UsersStore).as(Store, { when: (t: Target) => t.name === 'users' });
    c.register(OrdersStore).as(Store, { when: (t: Target) => t.name === 'orders' });
    const all = await c.resolve(Array.ofType(Store));

    const list: unknown = c.resolve(Array.ofType(Store).for<Target>({ name: 'orders' }));

    expect(list).to.be.an('array').with.ordered.members([all[1]]);
  });
});
