import 'mocha';
import { expect } from 'chai';
import { Container, Injectable, DI } from '../src/index.js';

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
