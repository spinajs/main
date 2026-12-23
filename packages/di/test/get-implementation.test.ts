import 'mocha';
import { expect } from 'chai';

import { DI, NewInstance } from '../src/index.js';
import type { Class, IContainer } from '../src/index.js';

@NewInstance()
class Store {}
class FtpStore extends Store {}
class PartnerStore extends FtpStore {}

describe('getImplementation()', () => {
  let parent: IContainer;

  beforeEach(() => {
    DI.clear();
    parent = DI.child();
  });

  function builds(container: IContainer, type: Class<unknown>, expected: Class<unknown>): void {
    expect(container.getImplementation(type)).to.equal(expected);
    expect((container.resolve(type) as object).constructor).to.equal(expected);
  }

  it('gives a class registered nowhere back and registers nothing', () => {
    expect(parent.getImplementation(Store)).to.equal(Store);
    expect(parent.hasRegistered(Store)).to.equal(false);
  });

  it('follows classes registered over others, from the container that owns the registration', () => {
    parent.register(FtpStore).as(Store);
    builds(parent, Store, FtpStore);

    const child = parent.child();
    child.register(PartnerStore).as(FtpStore);
    builds(child, FtpStore, PartnerStore);
    builds(child, Store, FtpStore);

    parent.register(PartnerStore).as(FtpStore);
    builds(parent, Store, PartnerStore);
  });

  it('starts at a child that isolates singletons, as resolve() does', () => {
    parent.register(FtpStore).as(Store);
    const isolated = parent.child({ isolateSingletons: true });
    isolated.register(PartnerStore).as(FtpStore);
    builds(isolated, Store, PartnerStore);
  });

  it('takes a registered name, and gives undefined for an unknown one or a factory', () => {
    parent.register(FtpStore).as('store');
    parent.register(() => new FtpStore()).as('made');
    parent.register(() => new FtpStore()).as(Store);
    expect(parent.getImplementation('store')).to.equal(FtpStore);
    expect(parent.getImplementation('made')).to.equal(undefined);
    expect(parent.getImplementation('missing')).to.equal(undefined);
    expect(parent.getImplementation(Store)).to.equal(undefined);
  });
});
