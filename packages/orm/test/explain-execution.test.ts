import { useTestApp } from '@spinajs/testing';
import { Configuration } from '@spinajs/configuration-common';
import { DI } from '@spinajs/di';
import { expect } from 'chai';
import 'mocha';
import type { Builder } from '../src/builders.js';
import { setStatementRecording, statementRecording } from '../src/explain/execution.js';
import { Orm } from '../src/orm.js';
import { FakeSqliteDriver, ormApp, slowQueryMiddleware } from './misc.js';
import '../src/bootstrap.js';
import '@spinajs/log';

/** One statement per row, each recorded on the builder the driver is handed. */
class ChunkingDriver extends FakeSqliteDriver {
  public readonly MaxInsertRows = 1;
  private runs = 0;

  public execute(builder: Builder<unknown>): Promise<unknown> {
    if (statementRecording()) {
      (builder.Executed ??= []).push({ sql: `INSERT ${++this.runs}`, bindings: [], rawSql: false, durationMs: 1, driver: this });
    }
    return Promise.resolve({ RowsAffected: 1, LastInsertId: 1 });
  }
}

describe('executed statements of a builder', () => {
  useTestApp(() => ormApp({ register: (c) => c.register(ChunkingDriver).as('sqlite'), resolve: [Orm] }));

  afterEach(() => setStatementRecording(false));

  function connection(): ChunkingDriver {
    const driver = DI.get(Orm)?.Connections.get('sqlite');
    if (!(driver instanceof ChunkingDriver)) throw new Error('the sqlite connection is not the test driver');
    return driver;
  }

  it('gives a chunked insert the statements of every chunk, in order', async () => {
    // a query through the pipeline sets the switch from db.Explain.Enabled
    DI.get(Configuration)?.set('db.Explain', { Enabled: true });
    slowQueryMiddleware().reload();
    const insert = connection().insert().into('users').values([{ Name: 'ann' }, { Name: 'bob' }, { Name: 'cy' }]);
    await insert;
    expect(insert.Executed?.map((s) => s.sql)).to.deep.equal(['INSERT 1', 'INSERT 2', 'INSERT 3']);
  });

  it('a clone starts without the statements of its original', () => {
    const query = connection().select().from('users');
    query.Executed = [{ sql: 'SELECT 1', bindings: [], rawSql: false, durationMs: 1, driver: connection() }];
    expect(query.clone().Executed).to.equal(undefined);
  });
});
