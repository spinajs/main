import 'mocha';
import { expect } from 'chai';

import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { InvalidOperation } from '@spinajs/exceptions';
import { CloneTableQueryBuilder, Orm, QueryContext, RawQuery, SelectQueryExtension, defineQueryExtension } from '@spinajs/orm';
import type { EventQueryBuilder, SelectQueryBuilder } from '@spinajs/orm';

import { SqliteOrmDriver } from '../src/index.js';
import { ConnectionConf } from './common.js';

const folded: string[] = [];
let refused: string | undefined;

const FoldRecorder = defineQueryExtension({
  name: 'test.schema-select-fold',
  target: 'select',
  methods: {},
  onMerge(source, target) {
    if (source.Table === refused) throw new InvalidOperation('select refused');
    folded.push(`${source.Table} -> ${target.constructor.name}`);
  },
});

describe('a select compiled into a schema statement', function () {
  this.timeout(25000);

  let connection: SqliteOrmDriver;

  before(() => {
    DI.register(FoldRecorder).as(SelectQueryExtension);
  });

  after(() => {
    DI.unregister(FoldRecorder);
  });

  beforeEach(async () => {
    folded.length = 0;
    refused = undefined;
    DI.register(ConnectionConf).as(Configuration);
    DI.register(SqliteOrmDriver).as('orm-driver-sqlite');

    await DI.resolve(Configuration);
    const orm = await DI.resolve(Orm);
    const driver = orm.Connections.get('sqlite');
    if (!(driver instanceof SqliteOrmDriver)) throw new Error('no sqlite connection');
    connection = driver;

    await connection.executeOnDb(`CREATE TABLE IF NOT EXISTS fold_users (Id INTEGER PRIMARY KEY AUTOINCREMENT, Login TEXT, Role TEXT)`, [], QueryContext.Schema);
  });

  afterEach(() => {
    DI.clearCache();
  });

  const admins = () => connection.select().from('fold_users').where('Role', 'admin');
  const ids = (table: string) => connection.select().select('Id').from(table);

  const view = (body: SelectQueryBuilder | RawQuery) =>
    connection.schema().createView('fold_admins', (v) => {
      v.as(body);
    });

  const event = (actions: Parameters<EventQueryBuilder['do']>[0]) =>
    connection.schema().createEvent('fold_purge', (e) => {
      e.do(actions);
    });

  /** A dialect may not have the statement at all; the fold comes first. */
  function compile(builder: { toDB(): unknown }): void {
    try {
      builder.toDB();
    } catch (err) {
      if (err instanceof InvalidOperation) throw err;
    }
  }

  // deepClone() resolves to the builder, which is awaitable, so awaiting it executes the clone; sqlite has no clone
  // compiler, so the execution fails after the fold.
  async function deepClone(filter: (query: SelectQueryBuilder) => void): Promise<void> {
    const clone = connection.Container.resolve(CloneTableQueryBuilder, [connection]);
    try {
      await clone.deepClone('fold_users', 'fold_users_copy', filter);
    } catch (err) {
      if (err instanceof InvalidOperation) throw err;
    }
  }

  it('a view body is folded into the view statement', () => {
    compile(view(admins()));

    expect(folded).to.deep.equal(['fold_users -> CreateViewQueryBuilder']);
  });

  it('a refusal fails the view', () => {
    refused = 'fold_users';

    expect(() => view(admins()).toDB()).to.throw(InvalidOperation, 'select refused');
  });

  it('a raw view body is not folded', () => {
    compile(view(new RawQuery('SELECT Login FROM fold_users')));

    expect(folded).to.deep.equal([]);
  });

  it('an event action is folded into the event statement', () => {
    compile(event(admins()));

    expect(folded).to.deep.equal(['fold_users -> EventQueryBuilder']);
  });

  it('every event action that is a builder goes through the merge hooks, a raw one does not', () => {
    compile(event([new RawQuery('SELECT 1'), connection.del().from('fold_teams').where('Id', 1), admins()]));

    expect(folded).to.deep.equal(['fold_teams -> EventQueryBuilder', 'fold_users -> EventQueryBuilder']);
  });

  it('the filter of a table clone is folded into the clone statement', async () => {
    await deepClone((query) => {
      query.where('Role', 'admin');
    });

    expect(folded).to.deep.equal(['fold_users -> CloneTableQueryBuilder']);
  });

  it('a select embedded in a view body is folded too', () => {
    compile(view(admins().whereIn('Id', ids('fold_owners'))));

    expect(folded).to.deep.equal(['fold_users -> CreateViewQueryBuilder', 'fold_owners -> CreateViewQueryBuilder']);
  });

  it('the selects embedded in a view body are folded depth first, groups included', () => {
    const body = admins()
      .whereIn('Id', ids('fold_owners').whereIn('Id', ids('fold_roles')))
      .where(function () {
        this.whereExist(ids('fold_teams'));
      });

    compile(view(body));

    expect(folded).to.deep.equal(['fold_users', 'fold_owners', 'fold_roles', 'fold_teams'].map((table) => `${table} -> CreateViewQueryBuilder`));
  });

  it('a select embedded in a condition column of a view body is folded too', () => {
    compile(
      view(
        admins().selectCondition('owned', function () {
          this.whereExist(ids('fold_owners'));
        }),
      ),
    );

    expect(folded).to.deep.equal(['fold_users -> CreateViewQueryBuilder', 'fold_owners -> CreateViewQueryBuilder']);
  });

  it('a refusal of an embedded select fails the view', () => {
    refused = 'fold_owners';

    expect(() => view(admins().whereIn('Id', ids('fold_owners'))).toDB()).to.throw(InvalidOperation, 'select refused');
  });

  it('a select embedded in an event action is folded too', () => {
    compile(event(admins().whereIn('Id', ids('fold_owners'))));

    expect(folded).to.deep.equal(['fold_users -> EventQueryBuilder', 'fold_owners -> EventQueryBuilder']);
  });

  it('a select embedded in the filter of a table clone is folded too', async () => {
    await deepClone((query) => {
      query.whereIn('Id', ids('fold_owners'));
    });

    expect(folded).to.deep.equal(['fold_users -> CloneTableQueryBuilder', 'fold_owners -> CloneTableQueryBuilder']);
  });
});
