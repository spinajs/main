import { createTestApp, disposeTestApps } from '@spinajs/testing';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import '@spinajs/log';
import '../src/bootstrap.js';
import { Orm } from '../src/orm.js';
import { LazyDriver } from './lazyDriver.js';
import { registerFakes } from './misc.js';

const expect = chai.expect;
chai.use(chaiAsPromised);

const resolved: LazyDriver[] = [];

class SecondReplicaFails extends LazyDriver {
  public resolve(): void {
    if (this.Options.Name === 'main:replica:1') throw new Error('cannot resolve the second replica');
    super.resolve();
    resolved.push(this);
  }
}

describe('a boot that fails while it creates the read replicas', () => {
  afterEach(() => disposeTestApps());

  it('closes the replicas it already opened', async () => {
    const app = await createTestApp({
      config: { db: { Connections: [{ Driver: 'second-replica-fails', Name: 'main', Replicas: [{}, {}] }] } },
      register: (c) => {
        registerFakes(c);
        c.register(SecondReplicaFails).as('second-replica-fails');
      },
    });

    await expect(Promise.resolve(app.resolve(Orm))).to.be.rejectedWith('cannot resolve the second replica');

    expect(resolved.map((d) => [d.Options.Name, ...d.events])).to.deep.equal([
      ['main', 'connect', 'disconnect'],
      ['main:replica:0', 'connect', 'disconnect'],
    ]);
  });
});
