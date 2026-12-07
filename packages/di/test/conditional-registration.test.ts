import 'mocha';
import { expect } from 'chai';
import { InvalidArgument } from '@spinajs/exceptions';
import { AsyncService, ChainArray, Container, DI, Injectable, PerChildInstance } from '../src/index.js';

abstract class Plugin {}
class Always extends Plugin {}
class OnlyA extends Plugin {}

interface Target {
  name: string;
}
const isA = (t: Target) => t.name === 'a';

describe('conditional registration: the registry', () => {
  it('keeps the condition given to as()', () => {
    const c = new Container();
    c.register(OnlyA).as(Plugin, { when: isA });
    expect(c.Registry.conditionOf('Plugin', OnlyA)).to.equal(isA);
  });

  it('has no condition for a registration without when', () => {
    const c = new Container();
    c.register(Always).as(Plugin);
    expect(c.Registry.conditionOf('Plugin', Always)).to.equal(undefined);
  });

  it('takes the condition of the latest registration of the same class', () => {
    const c = new Container();
    c.register(OnlyA).as(Plugin, { when: isA });
    c.register(OnlyA).as(Plugin);
    expect(c.Registry.conditionOf('Plugin', OnlyA)).to.equal(undefined);
  });

  it('takes the new condition when replace moves the registration', () => {
    const c = new Container();
    const isB = (t: Target) => t.name === 'b';
    c.register(OnlyA).as(Plugin, { when: isA });
    c.register(Always).as(Plugin);
    c.register(OnlyA).as(Plugin, { replace: true, when: isB });
    expect(c.Registry.conditionOf('Plugin', OnlyA)).to.equal(isB);
  });

  it('keeps one condition per factory registration', () => {
    const c = new Container();
    const first = () => ({});
    const second = () => ({});
    c.register(first).as('Things', { when: isA });
    c.register(second).as('Things');
    expect(c.Registry.conditionOf('Things', first)).to.equal(isA);
    expect(c.Registry.conditionOf('Things', second)).to.equal(undefined);
  });

  it('drops the condition on unregister and clear, restores it with restoreState', () => {
    const c = new Container();
    c.register(OnlyA).as(Plugin, { when: isA });
    const state = c.Registry.snapshotState();
    c.Registry.unregister(Plugin, OnlyA);
    expect(c.Registry.conditionOf('Plugin', OnlyA)).to.equal(undefined);
    c.Registry.restoreState(state.registry, state.values, state.maps, state.conditions);
    expect(c.Registry.conditionOf('Plugin', OnlyA)).to.equal(isA);
    c.Registry.clear();
    expect(c.Registry.conditionOf('Plugin', OnlyA)).to.equal(undefined);
  });

  it('drops the condition when unregister removes the class from every key', () => {
    const c = new Container();
    c.register(OnlyA).as(Plugin, { when: isA });
    c.Registry.unregister(OnlyA);
    expect(c.Registry.conditionOf('Plugin', OnlyA)).to.equal(undefined);
  });

  it('unregistering one copy of a factory registered twice keeps the condition of the other', () => {
    const c = new Container();
    const factory = () => ({});
    c.register(factory).as('Things', { when: isA });
    c.register(factory).as('Things', { when: isA });
    c.Registry.unregister('Things', factory);
    expect(c.Registry.conditionOf('Things', factory)).to.equal(isA);
  });

  it('a container restore brings the condition back', async () => {
    const c = new Container();
    c.register(OnlyA).as(Plugin, { when: isA });
    const snapshot = c.snapshot();
    c.clearRegistry();
    await c.restore(snapshot);
    expect(c.Registry.conditionOf('Plugin', OnlyA)).to.equal(isA);
  });

  it('@Injectable(as, { when }) registers with the condition', () => {
    const when = (t: Target) => t.name === 'b';
    @Injectable(Plugin, { when })
    class OnlyB extends Plugin {}
    expect(DI.RootContainer.Registry.conditionOf('Plugin', OnlyB)).to.equal(when);
    DI.RootContainer.Registry.unregister(Plugin, OnlyB);
  });
});

describe('conditional registration: resolving for a context', () => {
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

  const setup = () => {
    built = [];
    const c = new Container();
    c.register(Global).as(Mw);
    c.register(ForA).as(Mw, { when: (t: Target) => t.name === 'a' });
    c.register(ForB).as(Mw, { when: (t: Target) => t.name === 'b' });
    return c;
  };

  it('holds unconditional and matching registrations, in registration order', () => {
    const list = setup().resolve(Array.ofType(Mw).for<Target>({ name: 'a' }));
    expect(list.map((m) => m.constructor)).to.deep.equal([Global, ForA]);
  });

  it('never constructs a registration whose condition is false', () => {
    setup().resolve(Array.ofType(Mw).for<Target>({ name: 'a' }));
    expect(built).to.not.include('b');
  });

  it('shares singletons with the plain list and leaves the plain list whole', () => {
    const c = setup();
    const forA = c.resolve(Array.ofType(Mw).for<Target>({ name: 'a' }));
    const all = c.resolve(Array.ofType(Mw));
    expect(all.map((m) => m.constructor)).to.deep.equal([Global, ForA, ForB]);
    expect(all[1]).to.equal(forA[1]);
  });

  it('a plain list resolved first does not leak into a contextual one', () => {
    const c = setup();
    c.resolve(Array.ofType(Mw));
    const forB = c.resolve(Array.ofType(Mw).for<Target>({ name: 'b' }));
    expect(forB.map((m) => m.constructor)).to.deep.equal([Global, ForB]);
  });

  it('keeps the condition when the list is resolved again', () => {
    const c = setup();
    c.resolve(Array.ofType(Mw).for<Target>({ name: 'a' }));
    const again = c.resolve(Array.ofType(Mw).for<Target>({ name: 'b' }));
    expect(again.map((m) => m.constructor)).to.deep.equal([Global, ForB]);
  });

  it('filters registrations inherited from a parent container', () => {
    const child = setup().child();
    const list = child.resolve(Array.ofType(Mw).for<Target>({ name: 'b' }));
    expect(list.map((m) => m.constructor)).to.deep.equal([Global, ForB]);
  });

  it('filters an inherited list that holds a @PerChildInstance element', () => {
    @PerChildInstance()
    class ScopedForA extends Mw {}

    const parent = setup();
    parent.register(ScopedForA).as(Mw, { when: (t: Target) => t.name === 'a' });
    const child = parent.child();

    expect(child.resolve(Array.ofType(Mw).for<Target>({ name: 'b' })).map((m) => m.constructor)).to.deep.equal([Global, ForB]);
    expect(child.resolve(Array.ofType(Mw).for<Target>({ name: 'a' })).map((m) => m.constructor)).to.deep.equal([Global, ForA, ScopedForA]);
  });

  it('filters a chain by the condition of the container that registered each entry', () => {
    const parent = setup();
    const child = parent.child();
    class ChildOnlyA extends Mw {}
    child.register(ChildOnlyA).as(Mw, { when: (t: Target) => t.name === 'a' });
    const list = child.resolve(Array.chainOf(Mw).for<Target>({ name: 'b' })) as Mw[];
    expect(list.map((m) => m.constructor)).to.deep.equal([Global, ForB]);
  });

  it('for() keeps the kind of list', () => {
    expect(Array.chainOf(Mw).for({})).to.be.instanceOf(ChainArray);
    expect(Array.ofType(Mw).for({}).Type).to.equal(Mw);
  });

  it('applies the condition to a factory registration', () => {
    const c = new Container();
    const factory = () => ({ made: true });
    c.register(factory).as('Things', { when: (t: Target) => t.name === 'a' });
    expect(c.resolve(Array.ofType<{ made: boolean }>('Things').for<Target>({ name: 'b' }))).to.deep.equal([]);
    expect(c.resolve(Array.ofType<{ made: boolean }>('Things').for<Target>({ name: 'a' }))).to.have.length(1);
  });

  it('resolves async elements to a promise of the matching ones', async () => {
    class Store extends AsyncService {}
    class UsersStore extends Store {}
    class OrdersStore extends Store {}

    const c = new Container();
    c.register(UsersStore).as(Store, { when: (t: Target) => t.name === 'users' });
    c.register(OrdersStore).as(Store, { when: (t: Target) => t.name === 'orders' });

    const list = await c.resolve(Array.ofType(Store).for<Target>({ name: 'orders' }));
    expect(list.map((s) => s.constructor)).to.deep.equal([OrdersStore]);
  });

  it('propagates an error thrown by a condition', () => {
    const c = new Container();
    c.register(ForA).as(Mw, {
      when: () => {
        throw new Error('bad condition');
      },
    });
    expect(() => c.resolve(Array.ofType(Mw).for({}))).to.throw('bad condition');
  });

  it('refuses get(), isResolved() and uncache() of a contextual list', () => {
    const c = setup();
    const ctx = Array.ofType(Mw).for<Target>({ name: 'a' });
    expect(() => c.get(ctx)).to.throw(InvalidArgument);
    expect(() => c.isResolved(ctx)).to.throw(InvalidArgument);
    expect(() => c.uncache(ctx)).to.throw(InvalidArgument);
  });

  it('plain Array.ofType still returns conditioned registrations', () => {
    expect(setup().resolve(Array.ofType(Mw))).to.have.length(3);
  });

  it('a class that overrides a conditioned registration keeps its condition', () => {
    class ForAOverride extends ForA {}
    const c = setup();
    c.register(ForAOverride).as(ForA);
    expect(c.resolve(Array.ofType(Mw).for<Target>({ name: 'a' })).map((m) => m.constructor.name)).to.deep.equal(['Global', 'ForAOverride']);
    expect(c.resolve(Array.ofType(Mw).for<Target>({ name: 'b' })).map((m) => m.constructor.name)).to.deep.equal(['Global', 'ForB']);
  });

  it('an overriding class resolved through the plain list first keeps the condition too', () => {
    class ForAOverride extends ForA {}
    const c = setup();
    c.register(ForAOverride).as(ForA);
    c.resolve(Array.ofType(Mw));
    expect(c.resolve(Array.ofType(Mw).for<Target>({ name: 'b' })).map((m) => m.constructor.name)).to.deep.equal(['Global', 'ForB']);
  });

  it('an overriding class listed on its own keeps its own condition', () => {
    class ForAOverride extends ForA {}
    const c = setup();
    c.register(ForAOverride).as(ForA);
    c.register(ForAOverride).as(Mw);
    c.resolve(Array.ofType(Mw));
    expect(c.resolve(Array.ofType(Mw).for<Target>({ name: 'b' })).map((m) => m.constructor.name)).to.deep.equal(['Global', 'ForB', 'ForAOverride']);
  });

  it('evaluates each condition once per resolve of an inherited list', () => {
    let calls = 0;
    const c = new Container();
    c.register(ForA).as(Mw, {
      when: (t: Target) => {
        calls++;
        return t.name === 'a';
      },
    });
    c.child().resolve(Array.ofType(Mw).for<Target>({ name: 'a' }));
    expect(calls).to.equal(1);
  });
});
