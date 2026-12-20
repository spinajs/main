import { useTestApp } from '@spinajs/testing';
import { DI } from '@spinajs/di';
import type { Class } from '@spinajs/di';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import * as sinon from 'sinon';
import '@spinajs/log';
import '../src/bootstrap.js';
import { ConnectionRouter } from '../src/connection-router.js';
import { Connection, Model, Primary } from '../src/decorators.js';
import { extractModelDescriptor } from '../src/descriptor.js';
import { OrmException } from '../src/exceptions.js';
import type { IColumnDescriptor } from '../src/interfaces.js';
import { ModelBase, updateModelDescriptor } from '../src/model.js';
import { Orm } from '../src/orm.js';
import { FakeSqliteDriver, ormApp } from './misc.js';

const expect = chai.expect;
chai.use(chaiAsPromised);

@Connection('sqlite')
@Model('placed_elsewhere')
class Elsewhere extends ModelBase<Elsewhere> {
  @Primary()
  public Id: number;
}

@Connection('sqlite')
@Model('shared_beside')
class SharedBeside extends ModelBase<SharedBeside> {
  @Primary()
  public Id: number;
}

class KeepsElsewhere extends ConnectionRouter {
  public route(_model: Class<ModelBase> | undefined, base: string): string {
    return base;
  }

  public hasOwnTable(model: Class<ModelBase>): boolean {
    return model !== Elsewhere;
  }
}

function orm(): Orm {
  const found = DI.get(Orm);
  if (!found) throw new Error('the Orm is not resolved');
  return found;
}

function sqlite(): FakeSqliteDriver {
  const driver = orm().Connections.get('sqlite');
  if (!(driver instanceof FakeSqliteDriver)) throw new Error('no connection sqlite');
  return driver;
}

const COLUMN = { Name: 'Total', Type: 'int', NativeType: 'int' } as IColumnDescriptor;

/** `tableInfo` of the sqlite fake: the table exists only in schema `t_acme`. */
function onlyInTenantSchema(): sinon.SinonStub {
  return sinon.stub(sqlite(), 'tableInfo').callsFake((_table: string, schema?: string) => Promise.resolve(schema === 't_acme' ? [COLUMN] : (null as unknown as IColumnDescriptor[])));
}

const column = (name: string) => ({ Name: name, Type: 'int', NativeType: 'int' }) as IColumnDescriptor;

/** `tables[table][schema]`: the columns `tableInfo` answers (`own` for the connection's own schema); a schema not listed holds no such table. */
function tableInfoFrom(tables: Record<string, Record<string, string[]>>): sinon.SinonStub {
  const driver = sqlite();
  const original = driver.tableInfo.bind(driver);
  return sinon.stub(driver, 'tableInfo').callsFake((table: string, schema?: string) => {
    const found = tables[table];
    if (!found) return original(table, schema);
    const names = found[schema === 't_acme' ? 't_acme' : 'own'];
    return Promise.resolve(names ? names.map(column) : (null as unknown as IColumnDescriptor[]));
  });
}

describe('table read and the connection router', () => {
  afterEach(() => sinon.restore());

  describe('without a router of the application', () => {
    useTestApp(() => ormApp({ resolve: [Orm] }));

    it('reports a table the connection does not have', async () => {
      onlyInTenantSchema();
      await expect(orm().reloadTableInfo({ models: [Elsewhere], strict: true })).to.be.rejectedWith(OrmException, 'model Elsewhere: table placed_elsewhere');
      expect(extractModelDescriptor(Elsewhere)?.TableMissing).to.equal(true);
    });
  });

  describe('with a router that keeps the table elsewhere', () => {
    useTestApp(() => ormApp({ register: (c) => c.register(KeepsElsewhere).as(ConnectionRouter), resolve: [Orm] }));

    // the descriptor outlives the test app: undo the first suite's missing-table mark, as a fresh boot would have none
    before(() => updateModelDescriptor(Elsewhere, (d) => (d.TableMissing = undefined)));

    it('skips the model: no read, no missing table', async () => {
      const tableInfo = onlyInTenantSchema();
      await orm().reloadTableInfo({ models: [Elsewhere], strict: true });
      expect(tableInfo.called).to.equal(false);
      // @Primary() declares no column, so the declared columns are none
      expect(extractModelDescriptor(Elsewhere)?.Columns.map((c) => c.Name)).to.not.include('Total');
      expect(extractModelDescriptor(Elsewhere)?.TableMissing).to.not.equal(true);
    });

    it('reads it from the schema the caller names', async () => {
      const tableInfo = onlyInTenantSchema();
      await orm().reloadTableInfo({ models: [Elsewhere], schema: 't_acme', strict: true });
      expect(tableInfo.calledOnceWithExactly('placed_elsewhere', 't_acme')).to.equal(true);
      expect(extractModelDescriptor(Elsewhere)?.Columns.map((c) => c.Name)).to.include('Total');
      expect(extractModelDescriptor(Elsewhere)?.Driver).to.equal(sqlite());
      expect(extractModelDescriptor(Elsewhere)?.TableMissing).to.equal(false);

      // a later read that names no schema keeps what the schema read found
      await orm().reloadTableInfo({ models: [Elsewhere] });
      expect(extractModelDescriptor(Elsewhere)?.Columns.map((c) => c.Name)).to.include('Total');
    });
  });

  describe('a strict schema read and the models an earlier read found missing', () => {
    useTestApp(() => ormApp({ register: (c) => c.register(KeepsElsewhere).as(ConnectionRouter), resolve: [Orm] }));

    it('re-reads an ordinary model from its own connection, not from the named schema', async () => {
      tableInfoFrom({ shared_beside: {} });
      await orm().reloadTableInfo({ models: [SharedBeside] });
      expect(extractModelDescriptor(SharedBeside)?.TableMissing).to.equal(true);
      sinon.restore();

      // created since on its own connection; the tenant schema has a table of the same name with other columns
      const tableInfo = tableInfoFrom({ shared_beside: { own: ['Shared'], t_acme: ['TenantOnly'] }, placed_elsewhere: { t_acme: ['Amount'] } });
      await orm().reloadTableInfo({ models: [Elsewhere], schema: 't_acme', strict: true });

      expect(tableInfo.calledWith('shared_beside', 't_acme')).to.equal(false);
      const names = extractModelDescriptor(SharedBeside)?.Columns.map((c) => c.Name);
      expect(names).to.include('Shared');
      expect(names).to.not.include('TenantOnly');
    });

    it('still fails the strict read when the ordinary table is missing on its own connection, even if the named schema has one', async () => {
      tableInfoFrom({ shared_beside: {} });
      await orm().reloadTableInfo({ models: [SharedBeside] });
      sinon.restore();

      tableInfoFrom({ shared_beside: { t_acme: ['TenantOnly'] }, placed_elsewhere: { t_acme: ['Amount'] } });
      await expect(orm().reloadTableInfo({ models: [Elsewhere], schema: 't_acme', strict: true })).to.be.rejectedWith(OrmException, 'shared_beside');
      expect(extractModelDescriptor(SharedBeside)?.TableMissing).to.equal(true);
    });
  });
});
