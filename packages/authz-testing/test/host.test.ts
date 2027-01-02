import { expect } from 'chai';
import 'mocha';

import { AuthzService } from '@spinajs/authz';
import { AsyncService, DI } from '@spinajs/di';

import { testHost } from '../src/index.js';

class HeldService extends AsyncService {
  disposed = 0;

  async dispose() {
    this.disposed++;
  }
}

class Late {}
class Early {}

describe('testHost', () => {
  afterEach(() => testHost.uninstallHost());

  it('uninstallHost() takes back what root got since installHost(), and disposes its services', async () => {
    await testHost.installHost();
    DI.register(Late).asSelf();
    const held = await DI.resolve(HeldService);
    await DI.resolve(AuthzService);

    await testHost.uninstallHost();

    expect(held.disposed).to.equal(1);
    expect(DI.has(HeldService)).to.equal(false);
    expect(DI.has(AuthzService)).to.equal(false);
    expect(DI.check(Late)).to.equal(false);
  });

  it('uninstallHost() leaves a service root had before installHost()', async () => {
    const held = await DI.resolve(HeldService);
    try {
      await testHost.installHost();
      await testHost.uninstallHost();

      expect(held.disposed).to.equal(0);
      expect(DI.get(HeldService)).to.equal(held);
    } finally {
      DI.uncache(HeldService);
    }
  });

  it('uninstallHost() removes a registerInRoot() made before installHost()', async () => {
    testHost.registerInRoot(Early, Early);
    await testHost.installHost();
    await testHost.uninstallHost();

    expect(DI.check(Early)).to.equal(false);
  });

  it('setConfig() returns the undo: the value before it, without the parents it created', async () => {
    const config = await testHost.installHost();
    config.set('fixture.name', 'before');

    const undoName = testHost.setConfig('fixture.name', 'after');
    const undoDeep = testHost.setConfig(['fixture', 'a.b', 'c'], 1);
    expect(config.get('fixture')).to.deep.equal({ name: 'after', 'a.b': { c: 1 } });

    undoDeep();
    undoName();
    expect(config.get('fixture')).to.deep.equal({ name: 'before' });
  });
});
