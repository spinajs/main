import { useTestApp } from '@spinajs/testing';
import { DI } from '@spinajs/di';
import type { Class } from '@spinajs/di';
import { expect } from 'chai';
import 'mocha';
import '@spinajs/log';
import '../src/bootstrap.js';
import { ConnectionRouter, DefaultConnectionRouter } from '../src/connection-router.js';
import { ORM_CONNECTION } from '../src/tokens.js';
import type { OrmDriver } from '../src/driver.js';
import { OrmConnectionMissing } from '../src/exceptions.js';
import type { ModelBase } from '../src/model.js';
import { Orm } from '../src/orm.js';
import { Model1 } from './mocks/models/Model1.js';
import { ormApp } from './misc.js';

class Redirect extends ConnectionRouter {
  public seen: Array<[string | undefined, string]> = [];

  public route(model: Class<ModelBase> | undefined, base: string): string {
    this.seen.push([model?.name, base]);
    // `sqlite` and `SampleConnection1` share one fake driver object in the test app; `main_connection` is another class
    if (base === 'sqlite') return 'main_connection';
    return base === 'SampleConnection1' ? 'nowhere' : base;
  }
}

function orm(): Orm {
  const found = DI.get(Orm);
  if (!found) throw new Error('the Orm is not resolved');
  return found;
}

function connection(name: string): OrmDriver {
  const driver = orm().Connections.get(name);
  if (!driver) throw new Error(`no connection ${name}`);
  return driver;
}

describe('ConnectionRouter', () => {
  describe('without a router of the application', () => {
    useTestApp(() => ormApp({ resolve: [Orm] }));

    it('uses the default router', () => {
      expect(orm().Router).to.be.instanceOf(DefaultConnectionRouter);
    });

    it('answers every name, alias and default with its own driver', () => {
      expect(orm().Connections.size).to.be.greaterThan(0);
      for (const [name, driver] of orm().Connections) {
        expect(DI.resolve(ORM_CONNECTION, [name]), name).to.equal(driver);
        expect(DI.resolve(ORM_CONNECTION, [name, Model1]), name).to.equal(driver);
        expect(DI.resolve<OrmDriver | null>('OrmConnection', [name]), name).to.equal(driver);
      }
    });

    it('answers null for a name no connection has, and for no name', () => {
      expect(DI.resolve(ORM_CONNECTION, ['missing'])).to.equal(null);
      expect(DI.resolve(ORM_CONNECTION, [null, Model1])).to.equal(null);
    });

    it('says that every model has its table on its own connection', () => {
      expect(orm().Router.hasOwnTable(Model1)).to.equal(true);
    });
  });

  describe('with a router', () => {
    useTestApp(() => ormApp({ register: (c) => c.register(Redirect).as(ConnectionRouter), resolve: [Orm] }));

    function router(): Redirect {
      const found = orm().Router;
      if (!(found instanceof Redirect)) throw new Error('the Orm did not take the registered router');
      return found;
    }

    it('sends a lookup to the connection the router names, with the model it is for', () => {
      expect(DI.resolve(ORM_CONNECTION, ['sqlite', Model1])).to.equal(connection('main_connection'));
      expect(DI.resolve<OrmDriver | null>('OrmConnection', ['sqlite'])).to.equal(connection('main_connection'));
      expect(router().seen).to.deep.include(['Model1', 'sqlite']);
      expect(router().seen).to.deep.include([undefined, 'sqlite']);
    });

    it('leaves Orm.Connections as configured', () => {
      expect(connection('sqlite')).to.not.equal(connection('main_connection'));
    });

    it('refuses a name the router made up instead of answering the base', () => {
      expect(() => DI.resolve(ORM_CONNECTION, ['SampleConnection1'])).to.throw(OrmConnectionMissing, 'the connection router sent "SampleConnection1" to "nowhere"');
    });
  });
});
