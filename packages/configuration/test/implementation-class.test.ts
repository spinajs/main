import 'mocha';
import { expect } from 'chai';
import { Class, DI, IContainer, NewInstance } from '@spinajs/di';

import { implementationClassOf } from '../src/index.js';

// Unusual names: DI keys by name, and the other suites register a Base of their own in the root container.
@NewInstance()
class LookupBase {}
class LookupSub extends LookupBase {}
class LookupSubSub extends LookupSub {}

const sameName = () => {
  const Named = class LookupBase extends LookupSub {};
  return Named;
};

describe('implementationClassOf()', () => {
  let parent: IContainer;
  let child: IContainer;

  beforeEach(() => {
    parent = DI.child();
    child = parent.child();
  });

  afterEach(() => parent.dispose());

  // The function repeats a rule of the container, so every case compares it with what the container builds.
  function agrees(container: IContainer, type: Class<unknown>, expected: Class<unknown>): void {
    expect(implementationClassOf(container, type), 'the function').to.equal(expected);
    expect((container.resolve(type) as object).constructor, 'the container').to.equal(expected);
    expect(implementationClassOf(container, type), 'the function after a resolve').to.equal(expected);
  }

  it('gives a class registered nowhere, or as itself, back', () => {
    agrees(parent, LookupBase, LookupBase);
    parent.register(LookupSub).asSelf();
    agrees(parent, LookupSub, LookupSub);
  });

  it('follows a chain of replacements to its end', () => {
    parent.register(LookupSub).as(LookupBase);
    parent.register(LookupSubSub).as(LookupSub);
    agrees(parent, LookupBase, LookupSubSub);
    agrees(child, LookupBase, LookupSubSub);
  });

  it('takes the last of several replacements', () => {
    parent.register(LookupSubSub).as(LookupBase);
    parent.register(LookupSub).as(LookupBase);
    agrees(parent, LookupBase, LookupSub);
  });

  it('ends on a cycle where the container does', () => {
    parent.register(LookupSub).as(LookupBase);
    parent.register(LookupBase).as(LookupSub);
    agrees(parent, LookupBase, LookupBase);
    agrees(parent, LookupSub, LookupSub);
  });

  it('sees a replacement a child registers in the child only', () => {
    parent.register(LookupBase).asSelf();
    child.register(LookupSub).as(LookupBase);
    agrees(child, LookupBase, LookupSub);
    agrees(parent, LookupBase, LookupBase);
  });

  it('starts at the container that owns the registration, as the container does', () => {
    parent.register(LookupSub).as(LookupBase);
    child.register(LookupSubSub).as(LookupSub);
    agrees(child, LookupBase, LookupSub);
    agrees(child, LookupSub, LookupSubSub);
  });

  it('tells a class of a child from the ancestor class of the same name', () => {
    const Named = sameName();
    parent.register(LookupBase).asSelf();
    child.register(Named).as(LookupSub);
    agrees(child, LookupSub, Named);
    child.register(Named).as(LookupBase);
    agrees(child, LookupBase, Named);
    agrees(parent, LookupBase, LookupBase);
  });

  it('gives the class registered under the name when another class of that name asks', () => {
    const Named = sameName();
    parent.register(Named).asSelf();
    agrees(child, LookupBase, Named);
  });

  it('gives the class a factory stands in for', () => {
    parent.register(LookupSub).as(LookupBase);
    parent.register(() => new LookupSubSub()).as(LookupSub);
    expect(implementationClassOf(parent, LookupSub)).to.equal(LookupSub);
    expect(implementationClassOf(parent, LookupBase)).to.equal(LookupSub);
    expect(parent.resolve(LookupBase)).to.be.instanceOf(LookupSubSub);
  });

  it('takes a registered name, and gives undefined for an unknown one or a factory', () => {
    parent.register(LookupSub).as('store');
    parent.register(LookupSubSub).as(LookupSub);
    parent.register(() => new LookupSub()).as('made');
    expect(implementationClassOf(child, 'store')).to.equal(LookupSubSub);
    expect(implementationClassOf(child, 'made')).to.equal(undefined);
    expect(implementationClassOf(child, 'missing')).to.equal(undefined);
  });
});
