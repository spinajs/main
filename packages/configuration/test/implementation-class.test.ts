import 'mocha';
import { expect } from 'chai';
import { Class, DI, IContainer, NewInstance } from '@spinajs/di';

import { implementationClassOf } from '../src/index.js';

@NewInstance()
class Base {}
class Sub extends Base {}
class SubSub extends Sub {}

const sameName = () => {
  const Named = class Base extends Sub {};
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
    agrees(parent, Base, Base);
    parent.register(Sub).asSelf();
    agrees(parent, Sub, Sub);
  });

  it('follows a chain of replacements to its end', () => {
    parent.register(Sub).as(Base);
    parent.register(SubSub).as(Sub);
    agrees(parent, Base, SubSub);
    agrees(child, Base, SubSub);
  });

  it('takes the last of several replacements', () => {
    parent.register(SubSub).as(Base);
    parent.register(Sub).as(Base);
    agrees(parent, Base, Sub);
  });

  it('ends on a cycle where the container does', () => {
    parent.register(Sub).as(Base);
    parent.register(Base).as(Sub);
    agrees(parent, Base, Base);
    agrees(parent, Sub, Sub);
  });

  it('sees a replacement a child registers in the child only', () => {
    parent.register(Base).asSelf();
    child.register(Sub).as(Base);
    agrees(child, Base, Sub);
    agrees(parent, Base, Base);
  });

  it('starts at the container that owns the registration, as the container does', () => {
    parent.register(Sub).as(Base);
    child.register(SubSub).as(Sub);
    agrees(child, Base, Sub);
    agrees(child, Sub, SubSub);
  });

  it('tells a class of a child from the ancestor class of the same name', () => {
    const Named = sameName();
    parent.register(Base).asSelf();
    child.register(Named).as(Sub);
    agrees(child, Sub, Named);
    child.register(Named).as(Base);
    agrees(child, Base, Named);
    agrees(parent, Base, Base);
  });

  it('gives the class a factory stands in for', () => {
    parent.register(Sub).as(Base);
    parent.register(() => new SubSub()).as(Sub);
    expect(implementationClassOf(parent, Sub)).to.equal(Sub);
    expect(implementationClassOf(parent, Base)).to.equal(Sub);
    expect(parent.resolve(Base)).to.be.instanceOf(SubSub);
  });

  it('takes a registered name, and gives undefined for an unknown one or a factory', () => {
    parent.register(Sub).as('store');
    parent.register(SubSub).as(Sub);
    parent.register(() => new Sub()).as('made');
    expect(implementationClassOf(child, 'store')).to.equal(SubSub);
    expect(implementationClassOf(child, 'made')).to.equal(undefined);
    expect(implementationClassOf(child, 'missing')).to.equal(undefined);
  });
});
