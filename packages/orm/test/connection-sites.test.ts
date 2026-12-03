import { useTestApp } from '@spinajs/testing';
import { DI } from '@spinajs/di';
import type { Class } from '@spinajs/di';
import { expect } from 'chai';
import 'mocha';
import '@spinajs/log';
import '../src/bootstrap.js';
import { SelectQueryBuilder, createQuery } from '../src/builders.js';
import { ConnectionRouter } from '../src/connection-router.js';
import { BelongsTo, Connection, HasMany, Model, Primary } from '../src/decorators.js';
import { extractModelDescriptor } from '../src/descriptor.js';
import type { OrmDriver } from '../src/driver.js';
import { MODEL_STATIC_MIXINS, ModelBase } from '../src/model.js';
import { modelDriver, ormConnection } from '../src/model-driver.js';
import { Orm } from '../src/orm.js';
// value imports: the relation properties' decorator metadata names these classes, and setDefaults() resolves them
import { OneToManyRelationList, Relation, SingleRelation } from '../src/relation-objects.js';
import { UnitOfWork } from '../src/unit-of-work.js';
import { ormApp, registerRelationHydrators } from './misc.js';

@Connection('sqlite')
@Model('site_owner')
class SiteOwner extends ModelBase<SiteOwner> {
  @Primary()
  public Id: number;
}

@Connection('sqlite')
@Model('site_child')
class SiteChild extends ModelBase<SiteChild> {
  @Primary()
  public Id: number;

  public parent_id: number;
}

@Connection('sqlite')
@Model('site_parent')
class SiteParent extends ModelBase<SiteParent> {
  @Primary()
  public Id: number;

  public owner_id: number;

  @BelongsTo(SiteOwner, 'owner_id', 'Id')
  public Owner: SingleRelation<SiteOwner>;

  @HasMany(SiteChild, { foreignKey: 'parent_id', primaryKey: 'Id' })
  public Children: Relation<SiteChild, SiteParent>;
}

class Mirror extends ConnectionRouter {
  public seen: Array<[string | undefined, string]> = [];

  public route(model: Class<ModelBase> | undefined, base: string): string {
    this.seen.push([model?.name, base]);
    // `main_connection` is the one connection of the test app with a driver object of its own
    return base === 'sqlite' ? 'main_connection' : base;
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

/** The driver each lookup of `SiteParent` answers. */
async function lookups(): Promise<Record<string, OrmDriver | null>> {
  const instance = new SiteParent();
  return {
    createQuery: createQuery(SiteParent, SelectQueryBuilder).query.Driver,
    modelDriver: modelDriver(SiteParent),
    ormConnection: ormConnection('sqlite'),
    // the static driver() exists only as a mixin the Orm binds to each model
    staticDriver: MODEL_STATIC_MIXINS.driver.call(SiteParent),
    instanceDriver: instance.driver(),
    transaction: await SiteParent.transaction((driver) => Promise.resolve(driver)),
  };
}

describe('connection lookups of a model', () => {
  describe('without a router of the application', () => {
    useTestApp(() => ormApp({ register: registerRelationHydrators, resolve: [Orm] }));

    it('answer the model connection, as before', async () => {
      const own = connection('sqlite');
      for (const [site, driver] of Object.entries(await lookups())) {
        expect(driver, site).to.equal(own);
      }
      expect(new SiteParent().Container).to.equal(own.Container);
      expect(UnitOfWork.sharesTransaction(own, 'sqlite')).to.equal(true);
      expect(UnitOfWork.sharesTransaction(own, 'main_connection')).to.equal(false);
    });
  });

  describe('with a router', () => {
    useTestApp(() =>
      ormApp({
        register: (c) => {
          registerRelationHydrators(c);
          c.register(Mirror).as(ConnectionRouter);
        },
        resolve: [Orm],
      }),
    );

    function seen(): Array<[string | undefined, string]> {
      const router = orm().Router;
      if (!(router instanceof Mirror)) throw new Error('the Orm did not take the registered router');
      return router.seen;
    }

    it('answer the routed connection at every site', async () => {
      const routed = connection('main_connection');
      for (const [site, driver] of Object.entries(await lookups())) {
        expect(driver, site).to.equal(routed);
      }
      expect(new SiteParent().Container).to.equal(routed.Container);
    });

    it('hand the router the model the lookup is for', async () => {
      // one site at a time: a site that drops the model must not hide behind another that passes it
      const sites: Record<string, () => unknown> = {
        createQuery: () => createQuery(SiteParent, SelectQueryBuilder),
        modelDriver: () => modelDriver(SiteParent),
        staticDriver: () => MODEL_STATIC_MIXINS.driver.call(SiteParent),
        instanceDriver: () => new SiteParent().driver(),
        transaction: () => SiteParent.transaction((driver) => Promise.resolve(driver)),
      };
      for (const [site, run] of Object.entries(sites)) {
        seen().length = 0;
        await run();
        expect(seen(), site).to.deep.include(['SiteParent', 'sqlite']);
        expect(seen(), site).to.not.deep.include([undefined, 'sqlite']);
      }

      seen().length = 0;
      ormConnection('sqlite');
      expect(seen()).to.deep.equal([[undefined, 'sqlite']]);
    });

    it('gives a relation list the routed connection of its target model', () => {
      const relation = extractModelDescriptor(SiteParent)?.Relations.get('Children');
      if (!relation) throw new Error('SiteParent has no relation Children');
      seen().length = 0;
      const list = new OneToManyRelationList<SiteChild, SiteParent>(new SiteParent(), relation);
      expect(list.length).to.equal(0);
      expect(seen()).to.deep.include(['SiteChild', 'sqlite']);
    });

    it('builds a to-one populate on the routed connection of the target model', () => {
      seen().length = 0;
      SiteParent.query().populate('Owner');
      expect(seen()).to.deep.include(['SiteOwner', 'sqlite']);
    });

    it('lets a unit of work treat the routed driver as the connection of its members', () => {
      const routed = connection('main_connection');
      expect(UnitOfWork.sharesTransaction(routed, 'sqlite')).to.equal(true);
      expect(UnitOfWork.sharesTransaction(routed, 'SampleConnection1')).to.equal(false);
    });
  });
});
