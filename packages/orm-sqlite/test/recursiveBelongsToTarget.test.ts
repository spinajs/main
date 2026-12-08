import { DI } from '@spinajs/di';
import { BelongsTo, Connection, Model, ModelBase, OrmException, Primary, QueryContext, Recursive, SingleRelation } from '@spinajs/orm';
import * as chai from 'chai';
import 'mocha';
import { SqliteOrmDriver } from '../src/index.js';
import { db } from './common.js';
import { bootUow, captureStatements, registerUowConnection } from './uowFixture.js';
import type { ICapturedStatement } from './uowFixture.js';

const expect = chai.expect;

@Connection('sqlite')
@Model('zz_guard_node')
class GuardNode extends ModelBase {
  @Primary()
  public Id: number;

  public Name: string;

  public parent_id: number;

  @Recursive()
  @BelongsTo('GuardNode', 'parent_id', 'Id')
  public Parent: SingleRelation<GuardNode>;
}

function sqlite(): SqliteOrmDriver {
  const connection = db().Connections.get('sqlite');
  if (!(connection instanceof SqliteOrmDriver)) {
    throw new Error('the sqlite connection is not booted');
  }
  return connection;
}

async function run(sql: string): Promise<void> {
  await sqlite().executeOnDb(sql, [], QueryContext.Schema);
}

async function rowsOf(table: string): Promise<Array<Record<string, unknown>>> {
  const rows: unknown = await sqlite().executeOnDb(`SELECT * FROM ${table} ORDER BY Id`, [], QueryContext.Select);
  return Array.isArray(rows) ? rows.filter((r: unknown): r is Record<string, unknown> => typeof r === 'object' && r !== null) : [];
}

const writes = (statements: ICapturedStatement[]) => statements.filter((s) => s.context !== QueryContext.Select).map((s) => [s.expression, s.bindings]);

async function attempt(fn: () => PromiseLike<unknown>) {
  const capture = captureStatements();
  try {
    await fn();
    return { error: undefined, writes: writes(capture.statements) };
  } catch (error) {
    return { error, writes: writes(capture.statements) };
  } finally {
    capture.restore();
  }
}

function loaded<T extends ModelBase>(model: T): T {
  model.takeSnapshot();
  return model;
}

const nodes = async () => (await rowsOf('zz_guard_node')).map((r) => [r.Name, r.parent_id]);
const unsaved = () => new GuardNode({ Name: 'unsaved' });
const message = (write: string) => `${write} of relation Parent of GuardNode needs the owner's key value (parent_id)`;

describe('sqlite: a @Recursive() belongs-to is checked for its target key only when its raw column holds no value', function () {
  this.timeout(30000);

  before(async () => {
    registerUowConnection();
    await bootUow();
    await run('CREATE TABLE IF NOT EXISTS zz_guard_node (Id INTEGER PRIMARY KEY AUTOINCREMENT, Name TEXT, parent_id INTEGER)');
    await db().reloadTableInfo();
  });

  beforeEach(async () => {
    await run('DELETE FROM zz_guard_node');
    await run("INSERT INTO zz_guard_node (Id, Name, parent_id) VALUES (1, 'root', NULL), (2, 'child', 1)");
  });

  after(() => {
    DI.clearCache();
  });

  describe('the raw column holds a value: it is what is written', () => {
    it('a @Recursive() belongs-to writes its raw column, whatever its relation holds', async () => {
      const leaf = new GuardNode({ Name: 'leaf', parent_id: 1 });
      leaf.Parent.Value = unsaved();

      const out = await attempt(() => leaf.insert());

      expect(out.error).to.eq(undefined);
      expect(out.writes).to.deep.eq([['INSERT INTO `zz_guard_node` (`Name`,`parent_id`) VALUES (?,?)  RETURNING `Id`', ['leaf', 1]]]);
      expect(await nodes()).to.deep.eq([
        ['root', null],
        ['child', 1],
        ['leaf', 1],
      ]);
    });

    it('update()', async () => {
      const child = loaded(new GuardNode({ Id: 2, Name: 'child', parent_id: 1 }));
      child.Parent.Value = unsaved();
      child.Name = 'renamed';

      const out = await attempt(() => child.update());

      expect(out.error).to.eq(undefined);
      // parent_id did not change, and the @Recursive relation's target does not count as a change of it
      expect(out.writes).to.deep.eq([['UPDATE `zz_guard_node` SET `Name` = ? WHERE `Id` = ?', ['renamed', 2]]]);
      expect(await nodes()).to.deep.eq([
        ['root', null],
        ['renamed', 1],
      ]);
    });

    it('the static insert()', async () => {
      const leaf = new GuardNode({ Name: 'leaf', parent_id: 1 });
      leaf.Parent.Value = unsaved();

      const out = await attempt(() => GuardNode.insert(leaf));

      expect(out.error).to.eq(undefined);
      expect(out.writes).to.deep.eq([['INSERT INTO `zz_guard_node` (`Name`,`parent_id`) VALUES (?,?)  RETURNING `Id`', ['leaf', 1]]]);
      expect((await nodes()).at(-1)).to.deep.eq(['leaf', 1]);
    });
  });

  describe('the raw column holds no value: a target without its key is refused', () => {
    it('insert()', async () => {
      const leaf = new GuardNode({ Name: 'leaf' });
      leaf.Parent.Value = unsaved();

      const out = await attempt(() => leaf.insert());

      expect(out.error).to.be.instanceOf(OrmException).and.have.property('message', message('insert'));
      expect(out.writes).to.deep.eq([]);
      expect(await nodes()).to.have.length(2);
    });

    it('update()', async () => {
      const root = new GuardNode({ Id: 1, Name: 'root' });
      Reflect.set(root, 'parent_id', null);
      loaded(root);
      root.Parent.Value = unsaved();
      root.Name = 'renamed';

      const out = await attempt(() => root.update());

      expect(out.error).to.be.instanceOf(OrmException).and.have.property('message', message('update'));
      expect(out.writes).to.deep.eq([]);
      expect((await nodes())[0]).to.deep.eq(['root', null]);
    });

    it('the static insert()', async () => {
      const leaf = new GuardNode({ Name: 'leaf' });
      leaf.Parent.Value = unsaved();

      const out = await attempt(() => GuardNode.insert(leaf));

      expect(out.error).to.be.instanceOf(OrmException).and.have.property('message', message('insert'));
      expect(out.writes).to.deep.eq([]);
      expect(await nodes()).to.have.length(2);
    });
  });

  it('save() of a new child whose @Recursive() relation holds a new parent inserts the parent first', async () => {
    const parent = new GuardNode({ Name: 'parent' });
    const child = new GuardNode({ Name: 'leaf' });
    child.Parent.Value = parent;

    const out = await attempt(() => child.save());

    expect(out.error).to.eq(undefined);
    const rows = await rowsOf('zz_guard_node');
    expect(rows.map((r) => [r.Name, r.parent_id])).to.deep.eq([
      ['root', null],
      ['child', 1],
      ['parent', null],
      ['leaf', rows.find((r) => r.Name === 'parent')?.Id],
    ]);
    expect(child.parent_id).to.eq(parent.Id);
  });
});
