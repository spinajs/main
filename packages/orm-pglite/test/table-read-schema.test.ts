import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import type { IConfigLike } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import type { Class } from '@spinajs/di';
import '@spinajs/log';
import { Connection, ConnectionRouter, Model, ModelBase, Orm, OrmException, Primary, QueryContext, extractModelDescriptor } from '@spinajs/orm';
import { pgEscapeIdentifier } from '@spinajs/orm-postgres';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import { PgliteOrmDriver } from '../src/index.js';

const expect = chai.expect;
chai.use(chaiAsPromised);

// a quote, a semicolon and a comment: one schema name, never SQL
const HOSTILE = 'trs_a"; DROP SCHEMA public; --';
const QUOTED = "trs_b'; DROP SCHEMA public; --";

class TableReadSchemaConf extends FrameworkConfiguration {
  protected onLoad(): IConfigLike {
    return {
      logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'error', target: 'Empty' }] },
      db: { StrictTableCheck: true, Connections: [{ Driver: 'orm-driver-pglite', Name: 'pglite-trs', Filename: ':memory:' }] },
    };
  }
}

@Connection('pglite-trs')
@Model('trs_items')
class TrsItem extends ModelBase {
  @Primary()
  public Id: number;
}

class KeepsItemsElsewhere extends ConnectionRouter {
  public route(_model: Class<ModelBase> | undefined, base: string): string {
    return base;
  }

  public hasOwnTable(model: Class<ModelBase>): boolean {
    return model !== TrsItem;
  }
}

describe('reading a table from a named schema on PGlite', function () {
  this.timeout(60000);

  let orm: Orm | undefined;
  let driver: PgliteOrmDriver;

  const schemas = async (): Promise<string[]> => ((await driver.executeOnDb('SELECT nspname FROM pg_namespace ORDER BY nspname', [], QueryContext.Select)) as Array<{ nspname: string }>).map((r) => r.nspname);
  const columns = (): string[] => (extractModelDescriptor(TrsItem)?.Columns ?? []).map((c) => c.Name);

  before(async () => {
    DI.clearCache();
    DI.register(TableReadSchemaConf).as(Configuration);
    DI.register(PgliteOrmDriver).as('orm-driver-pglite');
    DI.register(KeepsItemsElsewhere).as(ConnectionRouter);
    // with db.StrictTableCheck on, this boot fails unless the router keeps trs_items out of the table read
    orm = await DI.resolve(Orm);
    driver = orm.Connections.get('pglite-trs') as PgliteOrmDriver;
    const schema = pgEscapeIdentifier(HOSTILE);
    await driver.executeOnDb(`CREATE SCHEMA ${schema}`, [], QueryContext.Schema);
    await driver.executeOnDb(`CREATE TABLE ${schema}.trs_items ("Id" int PRIMARY KEY, "Total" int)`, [], QueryContext.Schema);
  });

  after(async () => {
    await orm?.dispose();
    DI.unregister(TableReadSchemaConf);
    DI.unregister(KeepsItemsElsewhere);
    DI.clearCache();
  });

  it('boots although no schema of the connection has the table', () => {
    expect(columns()).to.not.include('Total');
    expect(extractModelDescriptor(TrsItem)?.TableMissing).to.equal(undefined);
  });

  it('reads the columns from a schema whose name holds a quote, a semicolon and a comment', async () => {
    await orm!.reloadTableInfo({ models: [TrsItem], schema: HOSTILE, strict: true });
    expect(columns()).to.include('Total');
    expect(await schemas()).to.include.members(['public', HOSTILE]);
  });

  it('finds no table in a schema named with a single quote, and runs nothing of the name', async () => {
    await expect(orm!.reloadTableInfo({ models: [TrsItem], schema: QUOTED, strict: true })).to.be.rejectedWith(OrmException, 'model TrsItem: table trs_items');
    expect(await schemas()).to.include.members(['public', HOSTILE]);
  });
});
